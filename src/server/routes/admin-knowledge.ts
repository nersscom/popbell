import { Hono } from 'hono';
import type {
  AdminDocument,
  AdminDocumentDetail,
  CrawlStart,
  OkResponse,
  Page,
  TryAnswer,
} from '../../shared/api.ts';
import { LANGUAGES, languageOfTag } from '../../shared/languages.ts';
import { HttpError, type Services, type Site } from '../contracts.ts';
import { SlidingWindow } from '../security/limiter.ts';
import {
  type AdminEnv,
  badRequest,
  listField,
  notFound,
  numberQuery,
  readJson,
  searchPattern,
  siteParam,
  textField,
} from './admin-input.ts';
import { cleanUrl, text } from './widget-input.ts';

export const MAX_FILE_BYTES = 10 * 2 ** 20;
/** What the knowledge base keeps, see documents.ts. Longer texts are refused, so that nobody believes all of it was added. */
const MAX_TITLE = 200;
const MAX_CONTENT = 500_000;
/** For each person, and for each API key. */
const TRIALS_PER_MINUTE = 30;

interface DocumentRow extends Omit<AdminDocumentDetail, 'suggestions' | 'answers' | 'answered' | 'cited'> {
  siteId: string;
  suggestions: string;
  headings: string;
}

const COLUMNS = `id, kind, state, problem, progress, read_by AS readBy, title, url, length(content) AS chars, suggestions, updated_at AS updatedAt,
  (SELECT count(*) FROM chunks WHERE doc_id = documents.id) AS chunks`;
const CITED_DAYS = 30;

export function knowledgeRoutes(services: Services): Hono<AdminEnv> {
  const { chat, db, knowledge, sites } = services;
  const app = new Hono<AdminEnv>();
  const trials = new SlidingWindow(60_000, 1_000);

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

  /** A page that a typed or uploaded document links to. */
  const linkedPage = (site: Site, value: unknown): string => {
    const url = typeof value === 'string' && value.length <= 2000 ? cleanUrl(value.trim()) : null;
    if (!url || !isOwnPage(site, url)) {
      throw badRequest(
        'url must be the http or https address of a page of this website or of an allowed origin',
      );
    }
    return url.href;
  };
  const isOwnPage = (site: Site, url: URL) =>
    url.origin === new URL(site.baseUrl).origin || sites.isOriginAllowed(site, url.origin);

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
    const url = body.url ? linkedPage(site, body.url) : null;
    const { id } = await knowledge.upsert(site.id, {
      kind: 'text',
      title: textField(body, 'title', MAX_TITLE),
      content: textField(body, 'content', MAX_CONTENT),
    });
    if (url) knowledge.setUrl(site.id, id, url);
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
    const url = form?.url ? linkedPage(site, form.url) : null;
    const { id } = await knowledge.ingestFile(site.id, file.name, new Uint8Array(await file.arrayBuffer()));
    if (url) knowledge.setUrl(site.id, id, url);
    return c.json(detail(id), 201);
  });

  app.get('/documents/:id', (c) => c.json(detail(c.req.param('id'))));

  app.patch('/documents/:id', async (c) => {
    const row = find(c.req.param('id'));
    const body = await readJson(c);
    const title = body.title === undefined ? row.title : textField(body, 'title', MAX_TITLE);
    const content = body.content === undefined ? row.content : textField(body, 'content', MAX_CONTENT);
    const suggestions = body.suggestions === undefined ? null : listField(body, 'suggestions', 10, 200);
    // null or "" takes the link away again.
    let url: string | null | undefined;
    if (body.url !== undefined) {
      if (row.kind === 'page') throw badRequest('The address of a page cannot be changed');
      url = body.url === null || body.url === '' ? null : linkedPage(sites.get(row.siteId)!, body.url);
    }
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
    if (url !== undefined) knowledge.setUrl(row.siteId, row.id, url);
    return c.json(detail(row.id));
  });

  app.delete('/documents/:id', (c) => {
    const row = find(c.req.param('id'));
    knowledge.remove(row.siteId, row.id);
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/sites/:id/try', async (c) => {
    const site = siteParam(c, services);
    const body = await readJson(c);
    // The same limit and the same cleaning as for visitors.
    const { maxQuestionChars } = site.settings.limits;
    const question = text(body.question, 32 * 1024);
    if (!question) throw badRequest('question is required');
    if ([...question].length > maxQuestionChars) {
      throw new HttpError(413, 'too_long', `A question can have at most ${maxQuestionChars} characters`);
    }
    const lang = body.lang === undefined ? 'en' : languageOfTag(body.lang)?.code;
    if (!lang) throw badRequest(`lang must be one of ${LANGUAGES.map(({ code }) => code).join(', ')}`);
    const page = body.pageUrl === undefined ? null : cleanUrl(textField(body, 'pageUrl', 2000));
    if (body.pageUrl !== undefined && !(page && isOwnPage(site, page))) {
      throw badRequest('pageUrl must be the address of a page of this website');
    }
    const who = c.get('key')?.id ?? c.get('user').id;
    const retryAfter = trials.retryAfter(who, TRIALS_PER_MINUTE);
    if (retryAfter > 0) {
      throw new HttpError(429, 'rate_limited', 'Too many questions in a short time', { retryAfter });
    }
    trials.hit(who);
    const input = { question, lang, pageUrl: page?.href ?? '' };
    return c.json<TryAnswer>(await chat.tryOut(site, input, c.req.raw.signal));
  });

  /**
   * `include`, `exclude` and `urls` of a crawl request. They replace the stored choice as a whole; null when none of
   * them was sent.
   */
  function chosenPages(
    site: Site,
    body: Record<string, unknown>,
  ): Site['settings']['behavior']['reading'] | null {
    const { include, exclude, urls } = body;
    if (include === undefined && exclude === undefined && urls === undefined) return null;
    const list = (name: string, max: number) => {
      const value = body[name] ?? [];
      if (!Array.isArray(value) || value.length > max || !value.every((item) => typeof item === 'string')) {
        throw badRequest(`${name} must be a list of at most ${max} texts`);
      }
      return value.map((item: string) => item.trim()).filter(Boolean);
    };
    const paths = (name: string) =>
      list(name, 50).map((path) => {
        if (!path.startsWith('/') || path.length > 300) {
          throw badRequest(
            `${name} takes paths that start with "/", such as "/zh-cn/": ${path.slice(0, 100)}`,
          );
        }
        return path;
      });
    const reading = { include: paths('include'), exclude: paths('exclude'), urls: list('urls', 200) };
    for (const address of reading.urls) {
      const url = address.length <= 2000 ? cleanUrl(address) : null;
      if (!url || !isOwnPage(site, url)) {
        throw badRequest(`urls takes pages of this website, not ${address.slice(0, 200)}`);
      }
    }
    if (reading.urls.length > 0 && reading.include.length + reading.exclude.length > 0) {
      throw badRequest('Send either urls or include and exclude');
    }
    return reading;
  }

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
    const reading = chosenPages(site, body);
    const jobs = knowledge.jobs(site.id);
    // A crawl that is already running would go on with the earlier choice.
    if (reading && jobs.some(({ status }) => status === 'running')) {
      throw new HttpError(
        409,
        'conflict',
        'A crawl is running. Wait for its end or cancel it, then send the choice',
      );
    }
    const known = new Set(jobs.map(({ id }) => id));
    const chosen = reading
      ? { ...site, settings: { ...site.settings, behavior: { ...site.settings.behavior, reading } } }
      : site;
    const job = knowledge.startCrawl(chosen, { startUrl, maxPages: maxPages as number | undefined });
    // Stored once the crawl has started, so that a refused request changes nothing.
    if (reading) sites.update(site.id, { settings: { behavior: { reading } } });
    return c.json<CrawlStart>({ ...job, alreadyRunning: known.has(job.id) }, 201);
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
