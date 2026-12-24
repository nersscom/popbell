/**
 * The console that everybody may look at, at /try/ on the website of the project. Everyone signs in with the same
 * public name and password.
 *
 * It has a database of its own, in memory, which holds nothing but examples. So there is no conversation, address or
 * key of a real visitor or owner that a forgotten check could show. It has no model and no key either, and its
 * services are stopped as soon as the examples are in, so nothing here starts a request to anywhere.
 */
import { randomBytes } from 'node:crypto';
import { type Context, Hono } from 'hono';
import type { AdminLlm } from '../../shared/api.ts';
import { answerErrors } from '../app.ts';
import { type Config, HttpError, type Logger, type Services } from '../contracts.ts';
import { type Db, openDb } from '../db/index.ts';
import { adminRoutes } from '../routes/admin.ts';
import { networkOf } from '../security/address.ts';
import { type AdminAuth, createAdminAuth } from '../security/admin-auth.ts';
import { clientIp } from '../security/client-ip.ts';
import { SlidingWindow } from '../security/limiter.ts';
import { createServices } from '../services.ts';
import { addGuest, seedExamples } from './seed.ts';

const PATH = '/try';
/** Not a secret: the website shows both. */
export const GUEST = { id: 'usr_guest', login: 'guest', password: 'popbell-guest' };

/** The examples carry dates such as "2 hours ago", so they are made anew from time to time. */
const FRESH_MS = 6 * 3_600_000;
const MINUTE_MS = 60_000;
const LOGINS = { perAddress: 10, perNetwork: 30, all: 300 };
const REQUESTS = { perAddress: 300, perNetwork: 900 };
const MAX_SESSIONS = 50_000;

/** Large answers, connections that stay open, what leaves a line in the activity record, and facts about the server. */
const NOT_SHOWN =
  /^\/(backup|live\/stream|system\/(deployment|stream-test)|sites\/[^/]+\/(identity|([\w-]+\/)*export))$/;

/** What the page about the model shows. Nothing is ever sent there. */
const SHOWN_MODEL: AdminLlm = {
  provider: 'openai',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  hasApiKey: true,
  failure: null,
  backups: [
    {
      provider: 'openai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-3.5-flash-lite',
      hasApiKey: true,
      failure: null,
    },
  ],
  embedding: { enabled: false, baseUrl: '', model: '', hasApiKey: false },
  prep: {
    separate: true,
    provider: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen4:35b-a3b',
    hasApiKey: false,
    images: true,
  },
  source: 'db',
};

const noModel = (): never => {
  throw new Error('The trial console has no model');
};
const SHOWN = { describe: () => SHOWN_MODEL, configure: noModel, test: noModel };

export interface Trial {
  fetch(c: Context): Response | Promise<Response>;
  close(): Promise<void>;
}

interface Copy {
  app: Hono;
  services: Services;
  madeAt: number;
}

export async function createTrial(config: Config, log: Logger): Promise<Trial> {
  const own: Config = {
    ...config,
    adminPassword: null,
    secret: randomBytes(32),
    allowPrivateNetwork: false,
    llm: { provider: 'none', baseUrl: '', model: '', apiKey: '' },
    backupLlms: [],
    prepLlm: { provider: 'none', baseUrl: '', model: '', apiKey: '' },
    embedding: { baseUrl: '', model: '', apiKey: '' },
    chromePath: '',
  };
  const requests = new SlidingWindow(MINUTE_MS);
  const logins = new SlidingWindow(MINUTE_MS);

  /** Lets through what only looks. */
  function guard(c: Context, services: Services): void {
    const path = c.req.path.slice(`${PATH}/api`.length);
    const ip = clientIp(c, config);
    const network = networkOf(ip);
    limit([
      [requests, ip, REQUESTS.perAddress],
      ...(network ? [[requests, network, REQUESTS.perNetwork] satisfies Counter] : []),
    ]);
    if (c.req.method === 'POST' && path === '/login') {
      limit([
        [logins, ip, LOGINS.perAddress],
        ...(network ? [[logins, network, LOGINS.perNetwork] satisfies Counter] : []),
        [logins, 'all', LOGINS.all],
      ]);
      services.db
        .prepare(
          `DELETE FROM admin_sessions WHERE rowid IN
           (SELECT rowid FROM admin_sessions ORDER BY rowid DESC LIMIT -1 OFFSET ?)`,
        )
        .run(MAX_SESSIONS);
    } else if (c.req.method === 'POST' && path === '/logout') return;
    else if (c.req.method !== 'GET' || NOT_SHOWN.test(path)) {
      throw new HttpError(
        403,
        'read_only',
        'This is a trial console: you can look at everything, but change nothing',
      );
    }
  }

  async function make(before?: Copy): Promise<Copy> {
    const db = openDb(':memory:');
    addGuest(db, GUEST);
    const llm = { ready: false, stream: noModel, embed: async () => null, ...SHOWN };
    const services = createServices(own, log, db, llm);
    // First of all: from here on no service does anything by itself.
    await Promise.all([services.chat.close(), services.live.close(), services.prep.close()]);
    await seedExamples(services);
    await services.knowledge.close();
    llm.ready = true;
    // Whoever is looking around stays signed in.
    const sessions = before?.services.db.prepare('SELECT * FROM admin_sessions').all() ?? [];
    const keep = db.prepare(
      'INSERT INTO admin_sessions (id_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (const s of sessions as Record<string, string | number>[]) {
      keep.run(s.id_hash!, s.user_id!, s.csrf!, s.created_at!, s.expires_at!);
    }

    const auth: AdminAuth = createAdminAuth(db, own);
    const app = new Hono();
    answerErrors(app, log);
    app.use(async (c, next) => {
      c.header('Cache-Control', 'no-store');
      guard(c, services);
      if (c.req.path.includes('/live')) keepRecent(db);
      await next();
      // The names of the examples only, not when somebody else has looked around.
      if (c.req.path.endsWith('/login')) db.exec("DELETE FROM audit WHERE action LIKE 'login%'");
    });
    app.route(`${PATH}/api`, adminRoutes(services, auth, { path: PATH, ...GUEST }));
    return { app, services, madeAt: Date.now() };
  }

  let current = await make();
  let making: Promise<void> | null = null;

  return {
    fetch(c) {
      if (Date.now() - current.madeAt > FRESH_MS) {
        making ??= make(current)
          .then((next) => {
            const old = current;
            current = next;
            // Requests that have begun may still read from it.
            setTimeout(() => old.services.db.close(), MINUTE_MS).unref();
          })
          .catch((err) => log.error('The trial console could not be renewed', { error: String(err) }))
          .finally(() => {
            making = null;
          });
      }
      return current.app.fetch(c.req.raw, c.env);
    },
    async close() {
      await making;
      current.services.db.close();
    },
  };
}

/** Moves the conversations with a person to this minute. Otherwise somebody would have waited for hours. */
function keepRecent(db: Db): void {
  const { late } = db
    .prepare("SELECT ? - max(human_since) AS late FROM sessions WHERE human = 'waiting'")
    .get(Date.now() - 40_000) as { late: number | null };
  if (!late || late < 20_000) return;
  db.prepare(
    'UPDATE messages SET created_at = created_at + ? WHERE session_id IN (SELECT id FROM sessions WHERE human IS NOT NULL)',
  ).run(late);
  db.prepare(
    `UPDATE sessions SET created_at = created_at + ?1, last_active_at = last_active_at + ?1, human_since = human_since + ?1
     WHERE human IS NOT NULL`,
  ).run(late);
}

type Counter = [window: SlidingWindow, key: string, limit: number];

function limit(counters: Counter[]): void {
  const wait = Math.max(...counters.map(([window, key, max]) => window.retryAfter(key, max)));
  if (wait > 0) {
    throw new HttpError(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter: wait });
  }
  for (const [window, key] of counters) window.hit(key);
}
