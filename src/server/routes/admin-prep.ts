import { Hono } from 'hono';
import type { Lang, PrepDecision, PrepMap } from '../../shared/api.ts';
import type { Services } from '../contracts.ts';
import {
  type AdminEnv,
  choice,
  flagField,
  numberQuery,
  readJson,
  siteParam,
  textField,
} from './admin-input.ts';

const MAX_ON_MAP = 3000;
const STATUSES = ['open', 'answered', 'conflict', 'missing', 'unsure', 'ignored'] as const;
const LANGS = ['zh', 'en'] as const;

/** Preparing the knowledge base, and what is left for a person to decide. */
export function prepRoutes(services: Services): Hono<AdminEnv> {
  const { db, prep } = services;
  const app = new Hono<AdminEnv>();

  app.get('/sites/:id/prep', (c) => c.json(prep.status(siteParam(c, services))));
  app.post('/sites/:id/prep', async (c) => {
    const site = siteParam(c, services);
    const body = await readJson(c);
    const everything = body.everything !== undefined && flagField(body, 'everything');
    // The language of the console, for the sentences that explain a decision to the owner.
    const lang: Lang | undefined = LANGS.find((known) => known === body.lang);
    const how = { trigger: 'owner' as const, everything, lang };
    prep.start(site, how);
    return c.json(prep.status(site));
  });
  app.post('/sites/:id/prep/stop', (c) => {
    const site = siteParam(c, services);
    prep.stop(site.id);
    return c.json(prep.status(site));
  });

  app.get('/sites/:id/prep/items', (c) => {
    const status = choice(c.req.query('status') ?? 'open', 'status', STATUSES);
    const offset = numberQuery(c, 'offset', 0, 0, 1_000_000);
    const limit = numberQuery(c, 'limit', 50, 1, 200);
    return c.json(prep.items(siteParam(c, services).id, { status, offset, limit }));
  });
  app.get('/sites/:id/prep/map', (c) => {
    const rows = db
      .prepare(
        `SELECT i.id, i.topic, coalesce(f.question, i.question) AS question, i.status = 'answered' AS answered,
           i.faq_id AS faqId, coalesce(f.hits, 0) AS hits
         FROM prep_items i LEFT JOIN faqs f ON f.id = i.faq_id
         WHERE i.site_id = ? AND i.status NOT IN ('new', 'ignored')
         ORDER BY answered, hits DESC, i.importance DESC, i.id LIMIT ?`,
      )
      .all(siteParam(c, services).id, MAX_ON_MAP) as unknown as (Omit<
      PrepMap['topics'][number]['questions'][number],
      'answered'
    > & { topic: string; answered: number })[];
    const topics = new Map<string, PrepMap['topics'][number]['questions']>();
    for (const { topic, answered, ...question } of rows) {
      const known = topics.get(topic);
      const entry = { ...question, answered: answered === 1 };
      if (known) known.push(entry);
      else topics.set(topic, [entry]);
    }
    return c.json<PrepMap>({
      topics: [...topics]
        .map(([topic, questions]) => ({ topic, questions }))
        .sort((a, b) => b.questions.length - a.questions.length),
    });
  });
  app.post('/prep/items/:id/settle', async (c) => {
    const body = await readJson(c);
    const decision: PrepDecision = {};
    if (body.option !== undefined)
      decision.option = Number.isInteger(body.option) ? (body.option as number) : -1;
    if (body.answer !== undefined) decision.answer = textField(body, 'answer', 5_000);
    return c.json(await prep.settle(c.req.param('id'), decision));
  });
  app.post('/prep/items/:id/ignore', async (c) =>
    c.json(prep.setIgnored(c.req.param('id'), flagField(await readJson(c), 'ignored'))),
  );

  app.post('/sites/:id/prep/sources', async (c) => {
    const site = siteParam(c, services);
    const body = await readJson(c);
    const origin = textField(body, 'origin', 300);
    return c.json(prep.decideSource(site, { origin, accept: flagField(body, 'accept') }));
  });
  return app;
}
