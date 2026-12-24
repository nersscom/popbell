import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { type FileHandle, open, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { type Context, Hono } from 'hono';
import type { AdminContact, BackupCheck, Channel, Source } from '../../shared/api.ts';
import { HttpError, type Services, type Site } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { askPeople, peopleOf, translationsOf } from '../extension/people.ts';
import { CONTACT_KINDS, CONVERSATION_FILTERS, CONVERSATIONS_WITH } from './admin-conversations.ts';
import { csvLine, FAQ_CSV_HEADER, faqCsvLine } from './admin-csv.ts';
import { type AdminContext, type AdminEnv, choice, daysQuery, siteParam } from './admin-input.ts';

const BATCH = 200;
const CHUNK_CHARS = 64 * 1024;
/** Longest stretch of reading before other requests get their turn. */
const SLICE_MS = 10;
const BOM = '\uFEFF';
const TYPES = { csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8' };
type Format = keyof typeof TYPES;

export function exportRoutes(services: Services): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/sites/:id/conversations/export', (c) => {
    const site = siteParam(c, services);
    const format = formatQuery(c);
    const filter = choice(c.req.query('filter') || 'all', 'filter', CONVERSATION_FILTERS);
    const { since: from, until } = daysQuery(c);
    const range = { from, until, filter };
    const chunks =
      format === 'csv' ? conversationsCsv(services, site, range) : conversationsJson(services, site, range);
    return send(c, services, site, 'conversations', format, chunks);
  });

  app.get('/sites/:id/contacts/export', (c) => {
    const site = siteParam(c, services);
    const format = formatQuery(c);
    const kind = choice(c.req.query('kind') || 'all', 'kind', CONTACT_KINDS);
    const chunks = format === 'csv' ? contactsCsv(services, site, kind) : contactsJson(services, site, kind);
    return send(c, services, site, kind === 'leads' ? kind : 'messages', format, chunks);
  });

  app.get('/sites/:id/faqs/export', (c) => {
    const site = siteParam(c, services);
    return send(c, services, site, 'faqs', 'csv', faqsCsv(services.db, site));
  });

  backupRoute(app, services);
  return app;
}

// ------------------------------------------------------------- query and response

function formatQuery(c: Context): Format {
  return choice(c.req.query('format') || 'csv', 'format', ['csv', 'json']);
}

function attachment(filename: string, fallback = filename): string {
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function send(
  c: AdminContext,
  { log }: Services,
  site: Site,
  kind: string,
  format: Format,
  chunks: Generator<string>,
): Response {
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const name = site.name
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '');
  const ascii = /^[\w-]+$/.test(name) ? name : site.id;
  const failed = (error: string) => log.error('Export failed', { kind, error });
  return c.body(
    download(c, textOf(chunks), () => void chunks.return(undefined), failed),
    200,
    {
      'Content-Type': TYPES[format],
      'Content-Disposition': attachment(
        `${kind}-${name || site.id}-${day}.${format}`,
        `${kind}-${ascii}-${day}.${format}`,
      ),
    },
  );
}

/** A download that has stopped moving must not hold a connection, or block the next backup, for good. */
const STALL_MS = 10 * 60_000;

/**
 * Sends piece by piece, only as fast as the other side takes it, so the reader decides how long it lasts. It ends when
 * the reader leaves, stops reading, or may not see this any more. `next` returns null at the end.
 */
function download(
  c: AdminContext,
  next: () => Promise<Uint8Array | null>,
  closed: () => void | Promise<void>,
  failed: (error: string) => void,
): ReadableStream<Uint8Array> {
  const stillAllowed = c.get('stillAllowed');
  let stall: NodeJS.Timeout;
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    clearTimeout(stall);
    await closed();
  };
  return new ReadableStream({
    start(out) {
      stall = setTimeout(() => {
        out.error(new Error('The download stalled'));
        void close();
      }, STALL_MS);
      stall.unref();
    },
    async pull(out) {
      stall.refresh();
      try {
        if (!stillAllowed()) throw new Error('This person may not download it any more');
        const chunk = await next();
        if (!open) return;
        if (chunk) return out.enqueue(chunk);
        out.close();
      } catch (err) {
        if (!open) return;
        failed(String(err));
        // Breaks the download off, so that half a file is not taken for the whole.
        out.error(err);
      }
      await close();
    },
    cancel: close,
  });
}

/**
 * Joins short texts, and lets other requests run in between: a generator step is one small query, and a fast reader
 * would otherwise keep the event loop to itself until the end.
 */
function textOf(chunks: Generator<string>): () => Promise<Uint8Array | null> {
  const encoder = new TextEncoder();
  return async () => {
    let text = '';
    let done = false;
    while (!text && !done) {
      await nextTurn();
      const start = performance.now();
      while (!done && text.length < CHUNK_CHARS && performance.now() - start < SLICE_MS) {
        const step = chunks.next();
        if (step.done) done = true;
        else text += step.value;
      }
    }
    return text ? encoder.encode(text) : null;
  };
}

/** Where a table ends now. What is added during an export is left for the next one. */
function lastRow(db: Db, table: 'sessions' | 'messages' | 'contacts' | 'faqs'): number {
  return (db.prepare(`SELECT coalesce(max(rowid), 0) AS last FROM ${table}`).get() as { last: number }).last;
}

// ------------------------------------------------------------- conversations

interface Range {
  from: number;
  until: number;
  filter: (typeof CONVERSATION_FILTERS)[number];
}

interface SessionRow {
  rowid: number;
  id: string;
  lang: string;
  startedAt: number;
  lastActiveAt: number;
  firstPageUrl: string | null;
  blocked: number;
  channel: Channel;
  userId: string | null;
  userName: string | null;
  wanted: number;
}

interface MessageRow {
  rowid: number;
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode: string | null;
  author: string | null;
  answered: number | null;
  rating: number | null;
  ratingReason: string | null;
  sources: string | null;
  pageUrl: string | null;
  pageTitle: string | null;
  at: number;
}

/**
 * The site's conversations that have a matching message in the range, oldest first; each is exported in full. The
 * cursor walks all sessions by rowid, so that one step stays short however few of them match.
 */
function* conversations(db: Db, site: Site, range: Range, lastMessage: number): Generator<SessionRow | null> {
  const page = db.prepare(
    `SELECT s.rowid AS rowid, s.id, s.lang, s.created_at AS startedAt, s.last_active_at AS lastActiveAt,
       s.first_page_url AS firstPageUrl, s.blocked, s.channel, s.user_id AS userId, s.user_name AS userName,
       (s.site_id = ?1 AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id
          AND m.created_at >= ?2 AND m.created_at < ?3 AND m.rowid <= ?6 AND ${CONVERSATIONS_WITH[range.filter]})) AS wanted
     FROM sessions s WHERE s.rowid > ?4 AND s.rowid <= ?5 ORDER BY s.rowid LIMIT ${BATCH}`,
  );
  const last = lastRow(db, 'sessions');
  let after = 0;
  for (;;) {
    const rows = page.all(
      site.id,
      range.from,
      range.until,
      after,
      last,
      lastMessage,
    ) as unknown as SessionRow[];
    if (!rows.length) return;
    after = rows.at(-1)!.rowid;
    for (const row of rows) if (row.wanted) yield row;
    yield null;
  }
}

function* messagesOf(db: Db, sessionId: string, last: number): Generator<MessageRow[]> {
  const page = db.prepare(
    `SELECT rowid, id, role, text, mode, author, answered, rating, rating_reason AS ratingReason, sources,
       page_url AS pageUrl, page_title AS pageTitle, created_at AS at
     FROM messages WHERE session_id = ? AND (created_at, rowid) > (?, ?) AND rowid <= ?
     ORDER BY created_at, rowid LIMIT ${BATCH}`,
  );
  let at = -1;
  let rowid = 0;
  for (;;) {
    const rows = page.all(sessionId, at, rowid, last) as unknown as MessageRow[];
    if (rows.length) yield rows;
    if (rows.length < BATCH) return;
    ({ at, rowid } = rows.at(-1)!);
  }
}

function exported(row: MessageRow) {
  const sources = row.sources ? (JSON.parse(row.sources) as Source[]) : [];
  return {
    id: row.id,
    time: iso(row.at),
    role:
      row.role === 'user'
        ? 'visitor'
        : row.mode === 'human'
          ? 'staff'
          : row.mode === 'notice'
            ? 'notice'
            : 'assistant',
    staff: row.author,
    text: row.text,
    pageUrl: row.pageUrl,
    pageTitle: row.pageTitle,
    mode: row.mode,
    answered: row.answered === null ? null : row.answered === 1,
    rating: row.rating,
    ratingReason: row.ratingReason,
    // Documents without an address are named by their title.
    sources: [...new Set(sources.map((source) => source.url ?? source.title))],
  };
}

/** Both texts of each message, for sites with an add-on that is active. Null without one: then the file is as always. */
function translator(services: Services): ((ids: string[]) => ReturnType<typeof translationsOf>) | null {
  return peopleOf(services)?.messages ? (ids) => translationsOf(services, ids) : null;
}

function* conversationsCsv(services: Services, site: Site, range: Range): Generator<string> {
  const { db } = services;
  const translate = translator(services);
  const clock = clockOf(site);
  const last = lastRow(db, 'messages');
  yield BOM +
    csvLine([
      'conversation_id',
      'time',
      'role',
      'staff',
      'text',
      'page_url',
      'page_title',
      'mode',
      'answered',
      'rating',
      'rating_reason',
      'sources',
      'channel',
      'user_id',
      'user_name',
      ...(translate ? ['lang', 'translation'] : []),
    ]);
  for (const session of conversations(db, site, range, last)) {
    if (!session) {
      yield '';
      continue;
    }
    for (const rows of messagesOf(db, session.id, last)) {
      const translated = translate?.(rows.map(({ id }) => id));
      yield rows
        .map((row) => {
          const m = exported(row);
          const { lang = null, translation } = translated?.get(row.id) ?? {};
          return csvLine([
            session.id,
            clock(row.at),
            m.role,
            m.staff,
            m.text,
            m.pageUrl,
            m.pageTitle,
            m.mode,
            m.answered === null ? null : m.answered ? 'yes' : 'no',
            m.rating,
            m.ratingReason,
            m.sources.join('\n'),
            session.channel,
            session.userId,
            session.userName,
            ...(translate ? [lang, translation?.text || null] : []),
          ]);
        })
        .join('');
    }
  }
}

function* conversationsJson(services: Services, site: Site, range: Range): Generator<string> {
  const { db } = services;
  const translate = translator(services);
  const last = lastRow(db, 'messages');
  yield `${jsonStart(site)},"conversations":[`;
  let between = '';
  for (const session of conversations(db, site, range, last)) {
    if (!session) {
      yield '';
      continue;
    }
    const head = JSON.stringify({
      id: session.id,
      startedAt: iso(session.startedAt),
      lastActiveAt: iso(session.lastActiveAt),
      lang: session.lang,
      firstPageUrl: session.firstPageUrl,
      blocked: session.blocked === 1,
      channel: session.channel,
      user: session.userId === null ? null : { id: session.userId, name: session.userName ?? '' },
    });
    yield `${between}\n${head.slice(0, -1)},"messages":[`;
    between = ',';
    let separator = '';
    for (const rows of messagesOf(db, session.id, last)) {
      const translated = translate?.(rows.map(({ id }) => id));
      yield separator +
        rows.map((row) => JSON.stringify({ ...exported(row), ...translated?.get(row.id) })).join(',');
      separator = ',';
    }
    yield ']}';
  }
  yield ']}\n';
}

// ------------------------------------------------------------- contact messages and FAQ

interface ContactRow {
  rowid: number;
  id: string;
  name: string;
  contact: string;
  message: string;
  pageUrl: string | null;
  conversationId: string | null;
  lead: number;
  read: number;
  at: number;
}

type ContactKind = (typeof CONTACT_KINDS)[number];

function* contacts(db: Db, siteId: string, kind: ContactKind): Generator<ContactRow[]> {
  const page = db.prepare(
    `SELECT rowid, id, name, contact, message, page_url AS pageUrl, session_id AS conversationId, lead, read,
       created_at AS at
     FROM contacts WHERE site_id = ? ${{ all: '', leads: 'AND lead = 1', messages: 'AND lead = 0' }[kind]} AND (created_at, rowid) > (?, ?) AND rowid <= ?
     ORDER BY created_at, rowid LIMIT ${BATCH}`,
  );
  const last = lastRow(db, 'contacts');
  let at = -1;
  let rowid = 0;
  for (;;) {
    const rows = page.all(siteId, at, rowid, last) as unknown as ContactRow[];
    if (!rows.length) return;
    ({ at, rowid } = rows.at(-1)!);
    yield rows;
  }
}

/** The same for contacts. */
function contactTranslator(services: Services, site: Site) {
  if (!peopleOf(services)?.contacts) return null;
  return (rows: ContactRow[]): Map<string, Pick<AdminContact, 'lang' | 'translation'>> => {
    const contacts = rows.map(
      ({ rowid: _, at, lead, read, ...row }): AdminContact => ({
        ...row,
        lead: lead === 1,
        read: read === 1,
        createdAt: at,
      }),
    );
    const found = askPeople(services, (people) => people.contacts?.(site, contacts), contacts);
    return new Map(
      found.map(({ id, lang, translation }) => [
        id,
        { ...(lang && { lang }), ...(translation && { translation }) },
      ]),
    );
  };
}

function* contactsCsv(services: Services, site: Site, kind: ContactKind): Generator<string> {
  const clock = clockOf(site);
  const translate = contactTranslator(services, site);
  const head = ['time', 'name', 'contact', 'message', 'page_url', 'conversation_id', 'lead', 'read'];
  yield BOM + csvLine([...head, ...(translate ? ['lang', 'translation'] : [])]);
  for (const rows of contacts(services.db, site.id, kind)) {
    const translated = translate?.(rows);
    yield rows
      .map((r) => {
        const { lang = null, translation } = translated?.get(r.id) ?? {};
        return csvLine([
          clock(r.at),
          r.name,
          r.contact,
          r.message,
          r.pageUrl,
          r.conversationId,
          r.lead ? 'yes' : 'no',
          r.read ? 'yes' : 'no',
          ...(translate ? [lang, translation?.text || null] : []),
        ]);
      })
      .join('');
  }
}

function* contactsJson(services: Services, site: Site, kind: ContactKind): Generator<string> {
  const translate = contactTranslator(services, site);
  yield `${jsonStart(site)},"messages":[`;
  let separator = '';
  for (const rows of contacts(services.db, site.id, kind)) {
    const translated = translate?.(rows);
    yield separator +
      rows
        .map(({ rowid: _, id, at, lead, read, ...row }) =>
          JSON.stringify({
            time: iso(at),
            ...row,
            lead: lead === 1,
            read: read === 1,
            ...translated?.get(id),
          }),
        )
        .join(',');
    separator = ',';
  }
  yield ']}\n';
}

function* faqsCsv(db: Db, site: Site): Generator<string> {
  yield BOM + FAQ_CSV_HEADER;
  const page = db.prepare(
    `SELECT rowid, question, answer, variants, enabled FROM faqs WHERE site_id = ? AND rowid > ? AND rowid <= ?
     ORDER BY rowid LIMIT ${BATCH}`,
  );
  const last = lastRow(db, 'faqs');
  let after = 0;
  for (;;) {
    const rows = page.all(site.id, after, last) as unknown as {
      rowid: number;
      question: string;
      answer: string;
      variants: string;
      enabled: number;
    }[];
    if (!rows.length) return;
    after = rows.at(-1)!.rowid;
    yield rows
      .map((r) => faqCsvLine({ ...r, variants: JSON.parse(r.variants), enabled: r.enabled === 1 }))
      .join('');
  }
}

/**
 * "2026-12-23 20:59:45" on the clocks of the website's owner. A spreadsheet takes that for a time, and an ISO time with
 * its "T" and "Z" for text.
 */
function clockOf(site: Site): (at: number) => string {
  const format = new Intl.DateTimeFormat('sv-SE', {
    // Without one it is that of the server process, as for the answers.
    timeZone: site.settings.behavior.timeZone || undefined,
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  return (at) => format.format(at);
}

const iso = (at: number) => new Date(at).toISOString();

const jsonStart = (site: Site) =>
  JSON.stringify({
    exportedAt: iso(Date.now()),
    site: { id: site.id, name: site.name, baseUrl: site.baseUrl },
  }).slice(0, -1);

// ------------------------------------------------------------- backup

const LEFTOVER = /^\.backup-[0-9a-f]{16}\.tmp(-journal|-wal|-shm)?$/;
/** Kept free beyond the size of the copy, for what visitors write meanwhile. */
const SPARE_BYTES = 100 * 1024 * 1024;

/** VACUUM INTO takes seconds for a large database, so it runs on its own connection in its own thread. */
const COPY = `
const { workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.source, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');
db.prepare('VACUUM INTO ?').run(workerData.target);
db.close();
`;

function copyDatabase(source: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(COPY, { eval: true, workerData: { source, target } });
    worker.on('error', reject);
    // After an error this comes too late to matter.
    worker.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('The copy was stopped'))));
  });
}

function backupRoute(app: Hono<AdminEnv>, { config, db, log }: Services): void {
  let busy = false;

  const problem = async (): Promise<BackupCheck['problem']> => {
    if (busy) return 'busy';
    const { bytes } = db
      .prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()')
      .get() as { bytes: number };
    const disk = await statfs(config.dataDir);
    return disk.bavail * disk.bsize < bytes + SPARE_BYTES ? 'disk' : null;
  };

  app.get('/backup', async (c) => {
    const found = await problem();
    if (c.req.query('check')) return c.json<BackupCheck>({ problem: found });
    if (found === 'disk') {
      throw new HttpError(503, 'internal', 'There is not enough free disk space for a backup');
    }
    // Looked at again: another request may have started while the disk was asked.
    if (found === 'busy' || busy) throw new HttpError(409, 'conflict', 'A backup is already being made');
    busy = true;
    const file = join(config.dataDir, `.backup-${randomBytes(8).toString('hex')}.tmp`);
    const remove = () => rmSync(file, { force: true });
    // The server may be stopped while the copy is written.
    process.once('exit', remove);
    let handle: FileHandle | undefined;
    try {
      // VACUUM INTO accepts an empty file, which keeps the permissions it was made with.
      await (await open(file, 'wx', 0o600)).close();
      const { file: source } = db.prepare('PRAGMA database_list').get() as { file: string };
      await copyDatabase(source, file);
      handle = await open(file, 'r');
      const { size } = await stat(file);
      // The open handle still reads it; nothing stays behind however the download ends.
      remove();
      const stamp = new Date().toISOString().replace(/\.\d+|[-:]/g, '');
      const copy = handle;
      const read = async () => {
        const { bytesRead, buffer } = await copy.read(Buffer.allocUnsafe(256 * 1024));
        return bytesRead ? buffer.subarray(0, bytesRead) : null;
      };
      const closed = async () => {
        busy = false;
        await copy.close();
      };
      const failed = (error: string) => log.error('Sending a backup failed', { error });
      return c.body(download(c, read, closed, failed), 200, {
        'Content-Type': 'application/vnd.sqlite3',
        'Content-Length': String(size),
        'Content-Disposition': attachment(`popbell-backup-${stamp}.db`),
      });
    } catch (err) {
      busy = false;
      await handle?.close();
      log.error('Backup failed', { error: String(err) });
      throw new HttpError(500, 'internal', 'The backup could not be made');
    } finally {
      remove();
      process.off('exit', remove);
    }
  });
}

/** Copies that a server left behind when it was killed. Only at the start: later one may be being written. */
export function removeBackupLeftovers(dataDir: string): void {
  let names: string[];
  try {
    names = readdirSync(dataDir);
  } catch {
    return;
  }
  for (const name of names) if (LEFTOVER.test(name)) rmSync(join(dataDir, name), { force: true });
}
