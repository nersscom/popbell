import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Chat, Config, Knowledge, Llm, Logger, Services } from '../../../src/server/contracts.ts';
import { HttpError } from '../../../src/server/contracts.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import { createLive } from '../../../src/server/live/index.ts';
import { createPrep } from '../../../src/server/prep/index.ts';
import { newId } from '../../../src/server/security/crypto.ts';
import { createGuard } from '../../../src/server/security/guard.ts';
import { createSites } from '../../../src/server/sites.ts';
import { createUsage } from '../../../src/server/usage.ts';
import type { AdminLlm, CrawlJob, PowChallenge, PowSolution } from '../../../src/shared/api.ts';

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    host: '127.0.0.1',
    port: 0,
    dataDir: join(tmpdir(), 'popbell-core-tests'),
    publicUrl: '',
    adminPassword: null,
    secret: new Uint8Array(32).fill(7),
    trustProxy: 0,
    allowPrivateNetwork: false,
    demo: false,
    website: false,
    publicDir: '/nonexistent',
    version: 'test',
    llm: { provider: 'none', baseUrl: '', model: '', apiKey: '' },
    embedding: { baseUrl: '', model: '', apiKey: '' },
    backupLlms: [],
    prepLlm: { provider: 'none', baseUrl: '', model: '', apiKey: '' },
    chromePath: '',
    chromeSandbox: true,
    ...over,
  };
}

/** Brute force, as the widget does it. */
export function solve({ c, bits }: PowChallenge): PowSolution {
  for (let n = 0; ; n++) {
    const hash = createHash('sha256').update(`${c}.${n}`).digest();
    if (hash.readUInt32BE(0) >>> (32 - bits) === 0) return { c, n };
  }
}

export function httpError(fn: () => unknown): HttpError {
  try {
    fn();
  } catch (err) {
    if (err instanceof HttpError) return err;
    throw err;
  }
  throw new Error('Expected an HttpError');
}

/** Writes rows like the real one, but without chunks. Records which sites were bumped. */
function fakeKnowledge(db: Db) {
  const bumped: string[] = [];
  const jobs = new Map<string, CrawlJob[]>();
  const knowledge: Pick<
    Knowledge,
    | 'upsert'
    | 'ingestFile'
    | 'remove'
    | 'bumpVersion'
    | 'startCrawl'
    | 'cancelCrawl'
    | 'jobs'
    | 'reembed'
    | 'outsideLinks'
  > = {
    async upsert(siteId, input, opts) {
      const id = opts?.id ?? newId('doc');
      if (opts?.id) {
        db.prepare('UPDATE documents SET title = ?, content = ? WHERE id = ? AND site_id = ?').run(
          input.title,
          input.content,
          id,
          siteId,
        );
      } else {
        db.prepare(
          `INSERT INTO documents (id, site_id, kind, url, title, content, content_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`,
        ).run(id, siteId, input.kind, input.url ?? null, input.title, input.content, Date.now(), Date.now());
      }
      knowledge.bumpVersion(siteId);
      return { id, changed: true };
    },
    ingestFile: (siteId, title, data) =>
      knowledge.upsert(siteId, { kind: 'file', title, content: new TextDecoder().decode(data) }),
    remove(siteId, docId) {
      db.prepare('DELETE FROM documents WHERE id = ? AND site_id = ?').run(docId, siteId);
      knowledge.bumpVersion(siteId);
    },
    bumpVersion(siteId) {
      bumped.push(siteId);
      db.prepare('UPDATE sites SET kb_version = kb_version + 1 WHERE id = ?').run(siteId);
    },
    startCrawl(site, opts) {
      const running = jobs.get(site.id)?.find(({ status }) => status === 'running');
      if (running) return running;
      const job: CrawlJob = {
        id: newId('crawl'),
        status: 'running',
        startUrl: opts?.startUrl ?? site.baseUrl,
        found: 0,
        fetched: 0,
        indexed: 0,
        unchanged: 0,
        failed: 0,
        needBrowser: 0,
        left: 0,
        kept: 0,
        errors: [],
        startedAt: Date.now(),
        finishedAt: null,
      };
      jobs.set(site.id, [job, ...(jobs.get(site.id) ?? [])]);
      db.prepare('INSERT INTO crawl_jobs (id, site_id, data, started_at) VALUES (?, ?, ?, ?)').run(
        job.id,
        site.id,
        JSON.stringify(job),
        job.startedAt,
      );
      return job;
    },
    cancelCrawl(jobId) {
      for (const job of [...jobs.values()].flat()) if (job.id === jobId) job.status = 'cancelled';
    },
    jobs: (siteId) => jobs.get(siteId) ?? [],
    outsideLinks: () => [],
    reembed: async () => {},
  };
  return { ...(knowledge as Knowledge), bumped, allJobs: jobs };
}

export function testServices(over: Partial<Config> = {}) {
  const config = testConfig(over);
  const db = openDb(':memory:');
  const logged: string[] = [];
  const log: Logger = {
    info: () => {},
    warn: () => {},
    error: (msg, fields) => logged.push(`${msg} ${JSON.stringify(fields)}`),
  };
  const sites = createSites(db, config);
  const usage = createUsage(db);
  const guard = createGuard({ config, usage });
  const knowledge = fakeKnowledge(db);
  const model: AdminLlm = {
    provider: 'none',
    baseUrl: '',
    model: '',
    hasApiKey: false,
    failure: null,
    backups: [],
    embedding: { enabled: false, baseUrl: '', model: '', hasApiKey: false },
    prep: { separate: false, provider: 'none', baseUrl: '', model: '', hasApiKey: false, images: null },
    source: 'none',
  };
  const llm = {
    ready: false,
    describe: () => model,
    configure: (input) => Object.assign(model, { provider: input.provider, hasApiKey: !!input.apiKey }),
    test: async () => ({ ok: true, sample: 'OK' }),
  } as Partial<Llm> as Llm;
  const chat = {} as Chat;
  const prep = createPrep({ db, log, sites, guard, usage, knowledge, llm });
  const services: Services = {
    extension: null,
    config,
    log,
    db,
    sites,
    usage,
    guard,
    knowledge,
    llm,
    chat,
    live: createLive({ db, log, config, sites, usage, chat, prep }),
    prep,
  };
  return { ...services, knowledge, services, logged };
}
