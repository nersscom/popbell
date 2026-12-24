import { Hono } from 'hono';
import type { AdminFaq, OkResponse } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { newId } from '../security/crypto.ts';
import { type FaqRow, parseFaqCsv } from './admin-csv.ts';
import {
  type AdminEnv,
  flagField,
  listField,
  notFound,
  readJson,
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
    const rows = db
      .prepare(`SELECT ${COLUMNS} FROM faqs WHERE site_id = ? ORDER BY updated_at DESC, id`)
      .all(siteParam(c, services).id) as unknown as StoredFaq[];
    return c.json(rows.map(toFaq));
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
    const same = db.prepare('SELECT id FROM faqs WHERE site_id = ? AND question = ?');
    const update = db.prepare(
      `UPDATE faqs SET answer = ?1, variants = ?2, enabled = coalesce(?3, enabled), updated_at = ?4,
         origin = CASE WHEN answer = ?1 AND variants = ?2 THEN origin ELSE 'person' END,
         evidence = CASE WHEN answer = ?1 AND variants = ?2 THEN evidence ELSE '[]' END
       WHERE id = ?5`,
    );
    tx(db, () => {
      for (const row of rows) {
        const existing = same.get(site.id, row.question) as { id: string } | undefined;
        if (existing) {
          const enabled = row.enabled === undefined ? null : Number(row.enabled);
          update.run(row.answer, JSON.stringify(row.variants), enabled, Date.now(), existing.id);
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
    // Whoever changes the words answers for them: from then on the entry is no longer tied to its source.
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
      isEdited ? '[]' : row.evidence,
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
