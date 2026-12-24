import { Hono } from 'hono';
import type { AdminFaq, OkResponse, Page } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { stillSaid } from '../prep/check.ts';
import { newId } from '../security/crypto.ts';
import { type FaqRow, parseFaqCsv } from './admin-csv.ts';
import {
  type AdminEnv,
  badRequest,
  choice,
  flagField,
  listField,
  notFound,
  pageQuery,
  readJson,
  searchPattern,
  siteParam,
  textField,
} from './admin-input.ts';

const MAX_IMPORT_ROWS = 5000;

type StoredFaq = Omit<AdminFaq, 'variants' | 'enabled' | 'evidence'> & {
  variants: string;
  evidence: string;
  enabled: number;
  siteId: string;
};

const COLUMNS =
  'id, site_id AS siteId, question, variants, answer, enabled, hits, origin, evidence, updated_at AS updatedAt';

function toFaq({ siteId: _, ...row }: StoredFaq): AdminFaq {
  return {
    ...row,
    variants: JSON.parse(row.variants),
    evidence: JSON.parse(row.evidence),
    enabled: row.enabled === 1,
  };
}

function find(db: Db, id: string): StoredFaq {
  const row = db.prepare(`SELECT ${COLUMNS} FROM faqs WHERE id = ?`).get(id) as StoredFaq | undefined;
  if (!row) throw notFound('FAQ');
  return row;
}

const sourcesOf = (
  { answer: before, evidence }: Pick<StoredFaq, 'answer' | 'evidence'>,
  question: string,
  answer: string,
): string => JSON.stringify(stillSaid({ question, answer, before, evidence: JSON.parse(evidence) }));

/** The caller must bump the knowledge version. */
export function insertFaq(db: Db, siteId: string, faq: FaqRow, enabled = true): AdminFaq {
  const id = newId('faq');
  db.prepare(
    'INSERT INTO faqs (id, site_id, question, variants, answer, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, siteId, faq.question, JSON.stringify(faq.variants), faq.answer, enabled ? 1 : 0, Date.now());
  return toFaq(find(db, id));
}

/** The caller must bump the knowledge version. */
export function deleteFaq(db: Db, id: string): void {
  // Whoever deletes an answer does not want it back after the next preparation.
  db.prepare(
    "UPDATE prep_items SET status = 'ignored', step = NULL, updated_at = ? WHERE faq_id = ? AND status = 'answered'",
  ).run(Date.now(), id);
  db.prepare('DELETE FROM faqs WHERE id = ?').run(id);
}

export function faqRoutes(services: Services): Hono<AdminEnv> {
  const { db, knowledge } = services;
  const app = new Hono<AdminEnv>();

  app.get('/sites/:id/faqs', (c) => {
    const where = ['site_id = ?'];
    const args: (string | number)[] = [siteParam(c, services).id];
    const pattern = searchPattern(c);
    if (pattern) {
      where.push(
        "(question LIKE ? ESCAPE '\\' OR answer LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(variants) WHERE value LIKE ? ESCAPE '\\'))",
      );
      args.push(pattern, pattern, pattern);
    }
    const { origin, enabled, updatedAfter } = c.req.query();
    if (origin !== undefined) {
      where.push('origin = ?');
      args.push(choice(origin, 'origin', ['person', 'ai']));
    }
    if (enabled !== undefined) {
      where.push('enabled = ?');
      args.push(choice(enabled, 'enabled', ['true', 'false']) === 'true' ? 1 : 0);
    }
    if (updatedAfter !== undefined) {
      if (!/^\d{1,15}$/.test(updatedAfter)) throw badRequest('updatedAfter must be a time in milliseconds');
      where.push('updated_at > ?');
      args.push(Number(updatedAfter));
    }
    const page = pageQuery(c);
    const filter = where.join(' AND ');
    const rows = db
      .prepare(
        `SELECT ${COLUMNS} FROM faqs WHERE ${filter} ORDER BY updated_at DESC, id ${page ? 'LIMIT ? OFFSET ?' : ''}`,
      )
      .all(...args, ...(page ? [page.limit, page.offset] : [])) as unknown as StoredFaq[];
    // Without any parameter the plain list, which the console reads.
    if (!page && where.length === 1 && c.req.query('q') === undefined) return c.json(rows.map(toFaq));
    const { total } = db.prepare(`SELECT count(*) AS total FROM faqs WHERE ${filter}`).get(...args) as {
      total: number;
    };
    return c.json<Page<AdminFaq>>({ items: rows.map(toFaq), total });
  });

  app.post('/sites/:id/faqs', async (c) => {
    const site = siteParam(c, services);
    const body = await readJson(c);
    const faq = insertFaq(
      db,
      site.id,
      {
        question: textField(body, 'question', 500),
        answer: textField(body, 'answer', 10_000),
        variants: body.variants === undefined ? [] : listField(body, 'variants', 50, 500),
      },
      body.enabled === undefined || flagField(body, 'enabled'),
    );
    knowledge.bumpVersion(site.id);
    return c.json(faq, 201);
  });

  app.post('/sites/:id/faqs/import', async (c) => {
    const site = siteParam(c, services);
    const { rows, skipped } = parseFaqCsv(textField(await readJson(c), 'csv', 4_000_000));
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new HttpError(400, 'bad_request', `Import at most ${MAX_IMPORT_ROWS} questions at once`);
    }
    // Importing a corrected file again updates the same questions instead of doubling them.
    const same = db.prepare('SELECT id, answer, evidence FROM faqs WHERE site_id = ? AND question = ?');
    const update = db.prepare(
      `UPDATE faqs SET answer = ?1, variants = ?2, enabled = coalesce(?3, enabled), updated_at = ?4,
         origin = CASE WHEN answer = ?1 AND variants = ?2 THEN origin ELSE 'person' END, evidence = ?5
       WHERE id = ?6`,
    );
    tx(db, () => {
      for (const row of rows) {
        const existing = same.get(site.id, row.question) as
          | Pick<StoredFaq, 'id' | 'answer' | 'evidence'>
          | undefined;
        if (existing) {
          const enabled = row.enabled === undefined ? null : Number(row.enabled);
          const sources = sourcesOf(existing, row.question, row.answer);
          update.run(row.answer, JSON.stringify(row.variants), enabled, Date.now(), sources, existing.id);
        } else insertFaq(db, site.id, row, row.enabled);
      }
    });
    if (rows.length > 0) knowledge.bumpVersion(site.id);
    return c.json({ imported: rows.length, skipped });
  });

  app.patch('/faqs/:id', async (c) => {
    const row = find(db, c.req.param('id'));
    const body = await readJson(c);
    const question = body.question === undefined ? row.question : textField(body, 'question', 500);
    const answer = body.answer === undefined ? row.answer : textField(body, 'answer', 10_000);
    const variants =
      body.variants === undefined ? row.variants : JSON.stringify(listField(body, 'variants', 50, 500));
    const enabled = body.enabled === undefined ? row.enabled : flagField(body, 'enabled') ? 1 : 0;
    // Whoever changes the words answers for them: from then on no change of the source takes the entry back.
    const isEdited = question !== row.question || answer !== row.answer || variants !== row.variants;
    db.prepare(
      `UPDATE faqs SET question = ?, answer = ?, variants = ?, enabled = ?, updated_at = ?, origin = ?,
         evidence = ? WHERE id = ?`,
    ).run(
      question,
      answer,
      variants,
      enabled,
      Date.now(),
      isEdited ? 'person' : row.origin,
      isEdited ? sourcesOf(row, question, answer) : row.evidence,
      row.id,
    );
    knowledge.bumpVersion(row.siteId);
    return c.json(toFaq(find(db, row.id)));
  });

  app.delete('/faqs/:id', (c) => {
    const row = find(db, c.req.param('id'));
    tx(db, () => deleteFaq(db, row.id));
    knowledge.bumpVersion(row.siteId);
    return c.json<OkResponse>({ ok: true });
  });
  return app;
}
