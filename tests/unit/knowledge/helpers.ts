import type { Guard, Llm, Logger, Site } from '../../../src/server/contracts.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import type { Browser } from '../../../src/server/knowledge/browser/index.ts';
import type { Fetch } from '../../../src/server/knowledge/fetcher.ts';
import { createKnowledge } from '../../../src/server/knowledge/index.ts';
import { createSites } from '../../../src/server/sites.ts';
import type { SiteInput } from '../../../src/shared/api.ts';

export const silent: Logger = { info() {}, warn() {}, error() {} };

/** No model unless a test fills in the parts it needs. */
export function fakeLlm(parts: Partial<Llm> = {}): Llm {
  return {
    ready: false,
    async *stream() {},
    embed: async () => null,
    describe: () => ({
      provider: 'none',
      baseUrl: '',
      model: '',
      hasApiKey: false,
      failure: null,
      backups: [],
      embedding: { enabled: false, baseUrl: '', model: '', hasApiKey: false },
      prep: { separate: false, provider: 'none', baseUrl: '', model: '', hasApiKey: false, images: null },
      source: 'none',
    }),
    configure: () => {
      throw new Error('not used');
    },
    test: async () => ({ ok: true }),
    ...parts,
  };
}

interface Options {
  llm?: Llm;
  fetch?: Fetch;
  site?: Partial<SiteInput>;
  db?: Db;
  timeoutMs?: number;
  browser?: Browser;
  chromePath?: string;
  reserveTokens?: Guard['reserveTokens'];
}

export function setup(options: Options = {}) {
  const db = options.db ?? openDb(':memory:');
  const sites = createSites(db, { publicUrl: '' });
  const site: Site =
    sites.list()[0] ??
    sites.create({ name: 'Yunzhou', baseUrl: 'https://www.yunzhou.example', ...options.site });
  const knowledge = createKnowledge({
    db,
    config: {
      allowPrivateNetwork: true,
      version: 'test',
      chromePath: options.chromePath ?? '',
      chromeSandbox: true,
    },
    browser: options.browser,
    log: silent,
    llm: options.llm ?? fakeLlm(),
    sites,
    guard: { reserveTokens: options.reserveTokens ?? (() => () => {}) },
    delayMs: 0,
    retryMs: 0,
    retryWriteMs: 10,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
  });
  return { db, sites, site, knowledge };
}

export function addFaq(db: Db, siteId: string, question: string, variants: string[] = [], answer = 'answer') {
  const id = `faq_${Math.random().toString(36).slice(2)}`;
  db.prepare(
    'INSERT INTO faqs (id, site_id, question, variants, answer, updated_at) VALUES (?, ?, ?, ?, ?, 0)',
  ).run(id, siteId, question, JSON.stringify(variants), answer);
  return id;
}

export async function until(condition: () => boolean, what: string, limit = 15_000): Promise<void> {
  const end = Date.now() + limit;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
