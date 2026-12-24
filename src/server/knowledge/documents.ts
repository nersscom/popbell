import type { DocReader, DocState } from '../../shared/api.ts';
import type { FileProblem } from '../../shared/files.ts';
import { type DocumentInput, HttpError, type KnownPage } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { noteEvent } from '../events.ts';
import { newId, sha256Hex } from '../security/crypto.ts';
import { pause, workApart } from './apart.ts';
import { type Chunk, chunkMarkdown } from './chunk.ts';
import { headingsOf } from './extract.ts';
import { suggestFromHeadings } from './questions.ts';
import { tokenize } from './tokenize.ts';
import { normalizeUrl } from './url.ts';

/** Part of the content hash: raising it makes the next crawl rebuild every document, edited pages included. */
const PIPELINE = 2;
const MAX_CONTENT = 500_000;
/** Longer texts are split and tokenised in a thread: 500,000 characters take up to two seconds. */
const LONG = 20_000;
/** How long one turn may write to the index. A long document has 2000 passages, which take half a second together. */
const TURN_MS = 8;

export interface Saved {
  id: string;
  changed: boolean;
  /** Chunks that this save replaced. */
  removedChunks: number[];
}

interface Row {
  id: string;
  kind: DocumentInput['kind'];
  url: string | null;
  url_key: string | null;
  content_hash: string;
  state: DocState;
  problem: FileProblem | null;
  read_by: DocReader;
}

/** Tokens as one FTS5 word each. The index splits at punctuation, so inner marks become a letter that no text uses. */
export function ftsWords(tokens: string[]): string {
  return tokens.map(ftsWord).join(' ');
}
export function ftsWord(token: string): string {
  return token.replace(/[^\p{L}\p{N}]/gu, 'ː');
}
/** First word of the title column. Lets a search stay inside one site without touching the chunks of others. */
export function siteWord(siteId: string): string {
  return `site${sha256Hex(siteId).slice(0, 16)}`;
}

interface Prepared {
  kind: DocumentInput['kind'];
  title: string;
  url: string | null;
  urlKey: string;
  content: string;
  headings: string[];
  hash: string;
  fileName: string | null;
}

function prepare(input: DocumentInput): Prepared {
  const content = input.content.replaceAll('\0', '').trim().slice(0, MAX_CONTENT);
  if (!content) throw new HttpError(400, 'bad_request', 'The document has no text');
  const title =
    input.title.replace(/\s+/g, ' ').trim().slice(0, 200) ||
    input.url ||
    content.split('\n')[0]!.slice(0, 40);
  return {
    kind: input.kind,
    title,
    url: input.url ?? null,
    urlKey: input.url ? normalizeUrl(input.url) : '',
    content,
    headings: (input.headings ?? headingsOf(content)).slice(0, 60),
    hash: sha256Hex(`${PIPELINE}\n${title}\n${content}`),
    fileName: input.fileName ?? null,
  };
}

export interface LongText {
  content: string;
  title: string;
}
interface Passage extends Chunk {
  headingWords: string;
  textWords: string;
}

/** The passages of a text with their search words. */
export async function indexWords({ content, title }: LongText): Promise<Passage[]> {
  const out: Passage[] = [];
  for (const chunk of chunkMarkdown(content, title)) {
    if (out.length % 10 === 9) await pause();
    out.push({
      ...chunk,
      headingWords: ftsWords(tokenize(chunk.heading ?? '')),
      textWords: ftsWords(tokenize(chunk.text)),
    });
  }
  return out;
}

export function createDocuments(db: Db) {
  const select = 'SELECT id, kind, url, url_key, content_hash, state, problem, read_by FROM documents';
  const byId = db.prepare(`${select} WHERE id = ? AND site_id = ?`);
  const byUrl = db.prepare(`${select} WHERE site_id = ? AND url_key = ?`);
  // Files from before their names were kept are known by their title.
  const byName = db.prepare(
    `${select} WHERE site_id = ?1 AND kind = 'file' AND (file_name = ?2 OR (file_name IS NULL AND title = ?3))
     ORDER BY file_name IS NULL LIMIT 1`,
  );
  const byHash = db.prepare(`${select} WHERE site_id = ? AND kind = ? AND content_hash = ?`);
  const text = db.prepare('SELECT title, content FROM documents WHERE id = ?');
  const page = db.prepare(
    'SELECT id AS docId, title, url, headings, suggestions, content FROM documents WHERE site_id = ? AND url_key = ?',
  );
  const insert = db.prepare(`
    INSERT INTO documents (title, url, url_key, content, headings, suggestions, content_hash, updated_at, created_at,
      problem, read_by, file_name, id, site_id, kind)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`);
  const update = db.prepare(`
    UPDATE documents SET title = ?1, url = ?2, url_key = ?3, content = ?4, headings = ?5,
      suggestions = CASE own_suggestions WHEN 1 THEN suggestions ELSE ?6 END,
      content_hash = ?7, updated_at = ?8, state = 'ready', progress = NULL, problem = ?9, read_by = ?10,
      file_name = coalesce(?11, file_name) WHERE id = ?12`);
  const describe = db.prepare('UPDATE documents SET problem = ?, read_by = ? WHERE id = ?');
  const startReading = db.prepare(`
    INSERT INTO documents (id, site_id, kind, title, file_name, content, content_hash, state, read_by, updated_at, created_at)
    VALUES (?1, ?2, 'file', ?3, ?4, '', '', 'reading', 'vision', ?5, ?5)
    ON CONFLICT (id) DO UPDATE SET title = excluded.title, file_name = excluded.file_name, content = '', headings = '[]',
      suggestions = CASE own_suggestions WHEN 1 THEN suggestions ELSE '[]' END, content_hash = '', state = 'reading', problem = NULL, progress = NULL, read_by = 'vision',
      updated_at = excluded.updated_at`);
  const setProgress = db.prepare("UPDATE documents SET progress = ? WHERE id = ? AND state = 'reading'");
  const setFailed = db.prepare(
    "UPDATE documents SET state = 'failed', problem = ?, progress = NULL, updated_at = ? WHERE id = ? AND state = 'reading' RETURNING site_id AS siteId",
  );
  const setUrl = db.prepare(
    "UPDATE documents SET url = ?1 WHERE id = ?2 AND site_id = ?3 AND kind <> 'page' AND url IS NOT ?1",
  );
  const relinkFaqs = db.prepare(`
    UPDATE faqs SET evidence = (
      SELECT json_group_array(json(CASE value ->> 'docId' WHEN ?2 THEN json_set(value, '$.url', ?1) ELSE value END))
      FROM (SELECT value FROM json_each(faqs.evidence) ORDER BY key))
    WHERE site_id = ?3 AND EXISTS (SELECT 1 FROM json_each(faqs.evidence) WHERE value ->> 'docId' = ?2)`);
  const chunkIds = db.prepare('SELECT id FROM chunks WHERE doc_id = ?');
  const deleteWords = db.prepare('DELETE FROM chunks_fts WHERE rowid = ?');
  const deleteChunks = db.prepare('DELETE FROM chunks WHERE doc_id = ?');
  const insertChunk = db.prepare(
    'INSERT INTO chunks (id, doc_id, site_id, ord, heading, text) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertWords = db.prepare('INSERT INTO chunks_fts (title, heading, body) VALUES (?, ?, ?)');
  const bump = db.prepare('UPDATE sites SET kb_version = kb_version + 1 WHERE id = ?');
  const forgetPage = db.prepare('INSERT OR IGNORE INTO forgotten_pages (site_id, url_key) VALUES (?, ?)');
  const welcomePage = db.prepare('DELETE FROM forgotten_pages WHERE site_id = ? AND url_key = ?');
  const siteExists = db.prepare('SELECT 1 FROM sites WHERE id = ?');

  // Pictures wait in memory, so what still says "reading" was cut off by a restart.
  tx(db, () => {
    const interrupted = db
      .prepare(
        `UPDATE documents SET state = 'failed', problem = 'interrupted', progress = NULL WHERE state = 'reading'
         RETURNING id, site_id AS siteId`,
      )
      .all() as { id: string; siteId: string }[];
    for (const { id, siteId } of interrupted) {
      noteEvent(db, 'document.failed', { siteId, ref: id, error: 'interrupted' });
    }
  });

  // Words whose passage a crash or a full disk has kept from being stored, or from being deleted completely.
  db.exec('DELETE FROM chunks_fts WHERE rowid NOT IN (SELECT id FROM chunks)');

  /** Their words are still in the index afterwards. No search finds those, and `dropWords` removes them. */
  function dropChunks(docId: string): number[] {
    const ids = (chunkIds.all(docId) as { id: number }[]).map((row) => row.id);
    deleteChunks.run(docId);
    return ids;
  }

  /**
   * Calls `step` for each item, in short transactions between which others get their turn. `done` receives what has
   * been stored so far.
   */
  async function inTurns<T, R>(items: T[], step: (item: T) => R, done: R[] = []): Promise<void> {
    while (done.length < items.length) {
      if (done.length > 0) await pause();
      const start = performance.now();
      const turn: R[] = [];
      tx(db, () => {
        for (const item of items.slice(done.length)) {
          turn.push(step(item));
          if (performance.now() - start > TURN_MS) break;
        }
      });
      done.push(...turn);
    }
  }

  /** Never rejects: what stays is out of sight, and goes with the next start. */
  const dropWords = (ids: number[]) => inTurns(ids, (id) => deleteWords.run(id)).catch(() => {});

  /**
   * The words come first, and nobody finds them until their passages exist. So the long part can be spread over many
   * turns, and a document still changes all at once. Returns the ids for the passages.
   */
  async function addWords(siteId: string, title: string, passages: Passage[]): Promise<number[]> {
    const titleWords = `${siteWord(siteId)} ${ftsWords(tokenize(title))}`;
    const ids: number[] = [];
    try {
      const add = ({ headingWords, textWords }: Passage) =>
        Number(insertWords.run(titleWords, headingWords, textWords).lastInsertRowid);
      await inTurns(passages, add, ids);
      return ids;
    } catch (err) {
      await dropWords(ids);
      throw err;
    }
  }

  function findExisting(siteId: string, doc: Prepared, id?: string): Row | undefined {
    if (id !== undefined) {
      const row = byId.get(id, siteId) as Row | undefined;
      if (!row) throw new HttpError(404, 'not_found', 'This document does not exist');
      return row;
    }
    // A page is its address, a file is its name. Two texts may share a title, so only a true copy is the same one.
    const row =
      doc.kind === 'page'
        ? byUrl.get(siteId, doc.urlKey)
        : doc.kind === 'file'
          ? byName.get(siteId, doc.fileName, doc.title)
          : byHash.get(siteId, 'text', doc.hash);
    return row as Row | undefined;
  }

  /** `isEdit`: the owner changes a stored document. Its text may differ from what the website sent. */
  function isUnchanged(existing: Row | undefined, doc: Prepared, isEdit: boolean): existing is Row {
    if (existing?.state !== 'ready') return false;
    if (isEdit) {
      const { title, content } = text.get(existing.id) as { title: string; content: string };
      if (title !== doc.title || content !== doc.content) return false;
    } else if (existing.content_hash !== doc.hash) return false;
    return existing.kind !== 'page' || !doc.urlKey || doc.urlKey === existing.url_key;
  }

  return {
    /** With an id, that document is replaced and keeps its id and kind. */
    async save(siteId: string, input: DocumentInput, id?: string): Promise<Saved> {
      const doc = prepare(input);
      /** An edit changes the words, not where they came from. */
      const origin = (existing: Row | undefined): [FileProblem | null, DocReader] => {
        const kept = id !== undefined && existing?.state === 'ready' ? existing : undefined;
        // Whoever edits a blurred picture puts in the numbers that are missing.
        const problem = kept?.problem === 'blurry' ? null : (kept?.problem ?? null);
        return [
          input.problem !== undefined ? input.problem : problem,
          input.readBy ?? kept?.read_by ?? 'text',
        ];
      };
      if (!siteExists.get(siteId)) throw new HttpError(404, 'unknown_site', 'This site does not exist');
      if (doc.kind === 'page' && id === undefined && !doc.urlKey) {
        throw new HttpError(400, 'bad_request', 'A page needs an http or https address');
      }
      const before = findExisting(siteId, doc, id);
      if (isUnchanged(before, doc, id !== undefined)) {
        describe.run(...origin(before), before.id);
        return { id: before.id, changed: false, removedChunks: [] };
      }
      const { content, title } = doc;
      const isLong = content.length > LONG;
      const passages = await (isLong
        ? workApart({ content, title }, () => indexWords(doc))
        : indexWords(doc));
      const ids = await addWords(siteId, title, passages);
      await pause();

      const store = () => {
        // Looked up again: another request may have saved or deleted it in the meantime.
        const existing = findExisting(siteId, doc, id);
        const isPage = (existing?.kind ?? doc.kind) === 'page';
        const urlKey = isPage ? doc.urlKey || existing?.url_key || null : null;
        if (existing && urlKey && urlKey !== existing.url_key && byUrl.get(siteId, urlKey)) {
          throw new HttpError(409, 'conflict', 'Another document already has this address');
        }
        const docId = existing?.id ?? newId('doc');
        const values = [
          doc.title,
          doc.url ?? existing?.url ?? null,
          urlKey,
          doc.content,
          JSON.stringify(doc.headings),
          JSON.stringify(suggestFromHeadings(doc.headings, doc.title)),
          // An edited page keeps the hash of what the website sent: the edit stays until the website changes the page.
          id !== undefined && existing && isPage ? existing.content_hash : doc.hash,
          Date.now(),
          ...origin(existing),
          doc.fileName,
          docId,
        ];
        if (existing) update.run(...values);
        else insert.run(...values, siteId, doc.kind);

        const removedChunks = dropChunks(docId);
        passages.forEach(({ heading, text }, ord) => {
          insertChunk.run(ids[ord]!, docId, siteId, ord, heading, text);
        });
        bump.run(siteId);
        return { id: docId, changed: true, removedChunks };
      };
      let saved: Saved;
      try {
        saved = tx(db, store);
      } catch (err) {
        await dropWords(ids);
        throw err;
      }
      await dropWords(saved.removedChunks);
      return saved;
    },

    /**
     * A document whose text a model still has to read. It takes the place of the file with this name at once: what the
     * owner has replaced must not be quoted any more.
     */
    startReading(siteId: string, file: { title: string; fileName: string }): Omit<Saved, 'changed'> {
      const started = tx(db, () => {
        if (!siteExists.get(siteId)) throw new HttpError(404, 'unknown_site', 'This site does not exist');
        const existing = byName.get(siteId, file.fileName, file.title) as Row | undefined;
        const docId = existing?.id ?? newId('doc');
        const removedChunks = dropChunks(docId);
        startReading.run(docId, siteId, file.title, file.fileName, Date.now());
        if (removedChunks.length > 0) bump.run(siteId);
        return { id: docId, removedChunks };
      });
      void dropWords(started.removedChunks);
      return started;
    },
    /** False when nobody waits for this text any more. */
    setProgress: (docId: string, progress: string) => setProgress.run(progress, docId).changes > 0,
    setFailed(docId: string, problem: FileProblem): void {
      tx(db, () => {
        const failed = setFailed.get(problem, Date.now(), docId) as { siteId: string } | undefined;
        if (failed) noteEvent(db, 'document.failed', { siteId: failed.siteId, ref: docId, error: problem });
      });
    },

    /**
     * Returns the ids of the deleted chunks, or null when there is no such document. With `forget`, a page does not
     * come back when a visitor opens it.
     */
    remove(siteId: string, docId: string, forget: boolean): number[] | null {
      const removed = tx(db, () => {
        const row = byId.get(docId, siteId) as Row | undefined;
        if (!row) return null;
        const ids = dropChunks(docId);
        if (forget && row.url_key) forgetPage.run(siteId, row.url_key);
        db.prepare('DELETE FROM documents WHERE id = ?').run(docId);
        bump.run(siteId);
        return ids;
      });
      if (removed) void dropWords(removed);
      return removed;
    },

    /** The owner wants this page again. */
    welcome: (siteId: string, url: string) => void welcomePage.run(siteId, normalizeUrl(url)),

    bump: (siteId: string) => void bump.run(siteId),

    /**
     * The page that a typed or uploaded document links to. Its words stay, so nothing is indexed or prepared again;
     * answers that quote it link to the new address as well. False when nothing changed.
     */
    setUrl(siteId: string, docId: string, url: string | null): boolean {
      return tx(db, () => {
        if (setUrl.run(url, docId, siteId).changes === 0) return false;
        relinkFaqs.run(url, docId, siteId);
        bump.run(siteId);
        return true;
      });
    },

    idByKey(siteId: string, urlKey: string): string | null {
      return (byUrl.get(siteId, urlKey) as Row | undefined)?.id ?? null;
    },

    page(siteId: string, urlKey: string): KnownPage | null {
      const row = page.get(siteId, urlKey) as Record<keyof KnownPage, string> | undefined;
      if (!row) return null;
      return { ...row, headings: JSON.parse(row.headings), suggestions: JSON.parse(row.suggestions) };
    },
  };
}

export type Documents = ReturnType<typeof createDocuments>;
