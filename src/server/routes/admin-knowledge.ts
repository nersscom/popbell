import { Hono } from 'hono';
import type { AdminDocument, AdminDocumentDetail, OkResponse, Page } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import {
  type AdminEnv,
  listField,
  notFound,
  numberQuery,
  readJson,
  searchPattern,
  siteParam,
  textField,
} from './admin-input.ts';

export const MAX_FILE_BYTES = 10 * 2 ** 20;
const MAX_TITLE = 300;
const MAX_CONTENT = 1_000_000;

interface DocumentRow extends Omit<AdminDocumentDetail, 'suggestions' | 'answers' | 'answered' | 'cited'> {
  siteId: string;
  suggestions: string;
  headings: string;
}

const COLUMNS = `id, kind, state, problem, progress, read_by AS readBy, title, url, length(content) AS chars, suggestions, updated_at AS updatedAt,
  (SELECT count(*) FROM chunks WHERE doc_id = documents.id) AS chunks`;
const CITED_DAYS = 30;

export function knowledgeRoutes(services: Services): Hono<AdminEnv> {
  const { db, knowledge } = services;
  const app = new Hono<AdminEnv>();

  const find = (id: string): DocumentRow => {
    const row = db
      .prepare(`SELECT ${COLUMNS}, site_id AS siteId, headings, content FROM documents WHERE id = ?`)
      .get(id) as DocumentRow | undefined;
    if (!row) throw notFound('document');
    return row;
  };
  const detail = (id: string): AdminDocumentDetail => {
    const { siteId, headings: _h, ...row } = find(id);
    const cited = (row.url && citations(siteId).get(row.url)) || 0;
    const answered = answeredFrom(siteId, id);
    return { ...row, suggestions: JSON.parse(row.suggestions), cited, answered, answers: answered.length };
  };

  /** How many recent answers cite each address. An answer that cites a page twice counts once. */
  function citations(siteId: string): Map<string, number> {
    const rows = db
      .prepare(
        `SELECT s.value ->> 'url' AS url, count(DISTINCT m.id) AS answers
         FROM messages m, json_each(m.sources) s
         WHERE m.site_id = ? AND m.created_at >= ? AND m.sources IS NOT NULL AND url IS NOT NULL
         GROUP BY url`,
      )
      .all(siteId, Date.now() - CITED_DAYS * 864e5) as { url: string; answers: number }[];
    return new Map(rows.map(({ url, answers }) => [url, answers]));
  }

  /** How many published answers rest on each document. */
  function answerCounts(siteId: string): Map<string, number> {
    const rows = db
      .prepare(
        `SELECT e.value ->> 'docId' AS id, count(DISTINCT f.id) AS answers
         FROM faqs f, json_each(f.evidence) e
         WHERE f.site_id = ? AND f.enabled = 1
         GROUP BY 1`,
      )
      .all(siteId) as { id: string; answers: number }[];
    return new Map(rows.map(({ id, answers }) => [id, answers]));
  }

  function answeredFrom(siteId: string, docId: string): AdminDocumentDetail['answered'] {
    const rows = db
      .prepare(
        `SELECT f.id AS faqId, f.question, f.origin, f.hits, e.value ->> 'quote' AS quote
         FROM faqs f, json_each(f.evidence) e
         WHERE f.site_id = ? AND f.enabled = 1 AND e.value ->> 'docId' = ?
         ORDER BY f.hits DESC, f.id, e.key`,
      )
      .all(siteId, docId) as unknown as (Omit<AdminDocumentDetail['answered'][number], 'quotes'> & {
      quote: string;
    })[];
    const answered = new Map<string, AdminDocumentDetail['answered'][number]>();
    for (const { quote, ...faq } of rows) {
      const known = answered.get(faq.faqId);
      if (known) known.quotes.push(quote);
      else answered.set(faq.faqId, { ...faq, quotes: [quote] });
    }
    return [...answered.values()];
  }

  app.get('/sites/:id/documents', (c) => {
    const { id } = siteParam(c, services);
    const pattern = searchPattern(c);
    const where = `site_id = ? ${pattern ? "AND (title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')" : ''}`;
    const args = pattern ? [id, pattern, pattern, pattern] : [id];
    const rows = db
      .prepare(
        `SELECT ${COLUMNS} FROM documents WHERE ${where} ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`,
      )
      .all(
        ...args,
        numberQuery(c, 'limit', 50, 1, 200),
        numberQuery(c, 'offset', 0, 0, 1e9),
      ) as unknown as DocumentRow[];
    const { total } = db.prepare(`SELECT count(*) AS total FROM documents WHERE ${where}`).get(...args) as {
      total: number;
    };
    const cited = citations(id);
    const answers = answerCounts(id);
    return c.json<Page<AdminDocument>>({
      items: rows.map((row) => ({
        ...row,
        suggestions: JSON.parse(row.suggestions),
        answers: answers.get(row.id) ?? 0,
        cited: (row.url && cited.get(row.url)) || 0,
      })),
      total,
    });
  });

  app.post('/sites/:id/documents', async (c) => {
    const site = siteParam(c, services);
    const body = await readJson(c);
    const { id } = await knowledge.upsert(site.id, {
      kind: 'text',
      title: textField(body, 'title', MAX_TITLE),
      content: textField(body, 'content', MAX_CONTENT),
    });
    return c.json(detail(id), 201);
  });

  app.post('/sites/:id/files', async (c) => {
    const site = siteParam(c, services);
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.file;
    if (!(file instanceof File)) {
      throw new HttpError(400, 'bad_request', 'Send the file as multipart/form-data in the field "file"');
    }
    if (file.size > MAX_FILE_BYTES) throw new HttpError(413, 'too_long', 'The file is larger than 10 MB');
    if (file.size === 0) throw new HttpError(400, 'bad_request', 'The file is empty');
    const { id } = await knowledge.ingestFile(site.id, file.name, new Uint8Array(await file.arrayBuffer()));
    return c.json(detail(id), 201);
  });

  app.get('/documents/:id', (c) => c.json(detail(c.req.param('id'))));

  app.patch('/documents/:id', async (c) => {
    const row = find(c.req.param('id'));
    const body = await readJson(c);
    const title = body.title === undefined ? row.title : textField(body, 'title', MAX_TITLE);
    const content = body.content === undefined ? row.content : textField(body, 'content', MAX_CONTENT);
    const suggestions = body.suggestions === undefined ? null : listField(body, 'suggestions', 10, 200);
    if (title !== row.title || content !== row.content) {
      const headings = content === row.content ? (JSON.parse(row.headings) as string[]) : undefined;
      await knowledge.upsert(
        row.siteId,
        { kind: row.kind, title, url: row.url, content, headings },
        { id: row.id },
      );
    }
    // Last, because new content brings new generated suggestions.
    if (suggestions) {
      const isOwn = JSON.stringify(suggestions) !== row.suggestions;
      db.prepare(
        'UPDATE documents SET suggestions = ?, own_suggestions = max(own_suggestions, ?) WHERE id = ?',
      ).run(JSON.stringify(suggestions), Number(isOwn), row.id);
      knowledge.bumpVersion(row.siteId);
    }
    return c.json(detail(row.id));
  });

  app.delete('/documents/:id', (c) => {
    const row = find(c.req.param('id'));
    knowledge.remove(row.siteId, row.id);
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/sites/:id/crawl', async (c) => {
    const site = siteParam(c, services);
    const body = await readJson(c);
    const startUrl = body.startUrl === undefined ? undefined : textField(body, 'startUrl', 2000);
    if (startUrl && !(URL.canParse(startUrl) && /^https?:$/.test(new URL(startUrl).protocol))) {
      throw new HttpError(400, 'bad_request', 'startUrl must be an http or https URL');
    }
    const maxPages = body.maxPages;
    if (maxPages !== undefined && !(Number.isInteger(maxPages) && Number(maxPages) > 0)) {
      throw new HttpError(400, 'bad_request', 'maxPages must be a positive whole number');
    }
    const job = knowledge.startCrawl(site, { startUrl, maxPages: maxPages as number | undefined });
    return c.json(job, 201);
  });
  app.get('/sites/:id/crawls', (c) => c.json(knowledge.jobs(siteParam(c, services).id)));
  app.post('/crawls/:id/cancel', (c) => {
    const id = c.req.param('id');
    if (!db.prepare('SELECT 1 FROM crawl_jobs WHERE id = ?').get(id)) throw notFound('crawl');
    knowledge.cancelCrawl(id);
    return c.json<OkResponse>({ ok: true });
  });
  return app;
}
