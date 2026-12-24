import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import type { Logger, Services } from '../../../src/server/contracts.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import type { AddedDuty, Extension } from '../../../src/server/extension/index.ts';
import { guarded } from '../../../src/server/extension/index.ts';
import { loadExtension } from '../../../src/server/extension/load.ts';
import type { StaffText } from '../../../src/server/extension/people.ts';
import { startMaintenance } from '../../../src/server/maintenance.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import { createServices } from '../../../src/server/services.ts';
import {
  type AdminMe,
  type AuditEntry,
  type BootResponse,
  DUTIES,
  type Invitation,
  type NewApiKey,
  type Page,
  type Role,
  type SessionResponse,
} from '../../../src/shared/api.ts';
import { FakeLlm } from '../chat/fakes.ts';
import { Client, status } from './client.ts';
import { solve, testConfig } from './helpers.ts';

const PASSWORD = 'correct horse battery';
const ORIGIN = 'https://gulu.example';

let dir: string;
let db: Db;
let services: Services;
let lines: { level: string; msg: string; fields?: Record<string, unknown> | undefined }[];
let log: Logger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'popbell-extension-'));
  mkdirSync(join(dir, 'public'));
  mkdirSync(join(dir, 'enterprise'));
  lines = [];
  const at = (level: string) => (msg: string, fields?: Record<string, unknown>) =>
    void lines.push({ level, msg, fields });
  log = { info: at('info'), warn: at('warn'), error: at('error') };
  db = openDb(':memory:');
  const config = testConfig({ adminPassword: PASSWORD, publicDir: join(dir, 'public'), version: '9.9.9' });
  const embedding = { enabled: false, baseUrl: '', model: '', hasApiKey: false };
  const llm = Object.assign(new FakeLlm(), { embed: async () => null, describe: () => ({ embedding }) });
  services = createServices(config, log, db, llm as never);
  services.sites.create({ name: 'Gulu Roast', baseUrl: ORIGIN });
});
afterEach(async () => {
  await Promise.all([services.chat.close(), services.live.close(), services.prep.close()]);
  await services.knowledge.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('loading an add-on', () => {
  /** Each file has a name of its own, because a module is loaded only once. */
  let count = 0;
  const load = (source: string, patienceMs = 2000) => {
    const file = join(dir, 'enterprise', `server-${count++}.mjs`);
    writeFileSync(file, source);
    return loadExtension(services, { file, patienceMs });
  };

  it('finds it beside the directory of public files', async () => {
    expect(await loadExtension(services)).toBeNull();
    expect(lines).toEqual([]);
    writeFileSync(join(dir, 'enterprise', 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(dir, 'enterprise', 'server.js'),
      `export const version = '9.9.9';
       export async function create(host) {
         if (!host.db || !host.chat || !host.HttpError || 'extension' in host) throw new Error('wrong host');
         return { name: 'Test', isActive: () => false };
       }`,
    );
    const extension = await loadExtension(services);
    expect(extension?.name).toBe('Test');
    expect(lines).toEqual([{ level: 'info', msg: 'Add-on loaded', fields: { name: 'Test', active: false } }]);
  });

  it.each([
    [
      'belongs to another version',
      `export const version = '9.9.8'; export const create = () => ({})`,
      'warn',
    ],
    ['has a mistake in it', 'export const version = ;', 'error'],
    ['throws', `export const version = '9.9.9'; export function create() { throw new Error('no') }`, 'error'],
    ['gives something else', `export const version = '9.9.9'; export const create = () => ({})`, 'error'],
    ['has nothing to create', `export const version = '9.9.9'`, 'error'],
    [
      'never gets ready',
      `export const version = '9.9.9'; export const create = () => new Promise(() => {})`,
      'error',
    ],
  ])('goes on without one that %s, and says so once', async (_, source, level) => {
    expect(await load(source, 200)).toBeNull();
    expect(lines).toMatchObject([{ level }]);
    // The console tells the team, who do not read the log.
    expect(services.extensionProblem).toBe(level === 'warn' ? 'version' : 'failed');
  });

  it('closes one that gets ready too late', async () => {
    const key = `closed${count}`;
    const late = `export const version = '9.9.9';
      export const create = () => new Promise((resolve) => setTimeout(() =>
        resolve({ name: 'Late', isActive: () => true, close: async () => { globalThis.${key} = true } }), 700));`;
    expect(await load(late, 500)).toBeNull();
    await vi.waitFor(() => expect((globalThis as Record<string, unknown>)[key]).toBe(true));
  });
});

describe('the hooks of an add-on', () => {
  const broken = () => {
    throw new Error('broken');
  };

  it('are there only while it is active, except for its routes and its script', () => {
    let isActive = true;
    const everything = {
      name: 'Test',
      isActive: () => isActive,
      answers: { hear: async () => null },
      people: {},
      boot: () => ({}),
      tidy() {},
      routes() {},
      console: { script: Buffer.from('1') },
    } satisfies Extension;
    const extension = guarded(everything, log);
    const present = () =>
      (['answers', 'people', 'boot', 'tidy', 'routes', 'console'] as const).filter((key) => extension[key]);
    expect(present()).toHaveLength(6);
    isActive = false;
    expect(present()).toEqual(['routes', 'console']);
    expect(guarded({ ...everything, isActive: broken }, log).isActive()).toBe(false);
  });

  it('count as absent when they throw', async () => {
    const site = services.sites.list()[0]!;
    const extension = guarded(
      {
        name: 'Test',
        isActive: () => true,
        boot: broken,
        tidy: broken,
        people: { messages: broken, visitorWrote: async () => broken(), teamLanguage: broken },
      },
      log,
    );
    const messages = [{ id: 'msg_1' }] as never[];
    expect(extension.boot!(site, 'fr')).toEqual({});
    extension.tidy!(0);
    expect(extension.people!.messages!(site, messages, 'team')).toBe(messages);
    expect(await extension.people!.visitorWrote!(site, 's', messages[0]!)).toBeNull();
    expect(extension.people!.teamLanguage!(site)).toBeNull();
    expect(extension.people!.gaps).toBeUndefined();
    expect(lines.map(({ fields }) => fields?.hook)).toEqual([
      'boot',
      'tidy',
      'messages',
      'visitorWrote',
      'teamLanguage',
    ]);
  });

  it('never let a reply of staff go out in the wrong language because they throw', async () => {
    const site = services.sites.list()[0]!;
    const failed = { state: 'failed', faults: ['unavailable'] };
    for (const staffWrites of [broken, async () => broken()]) {
      const { people } = guarded({ name: 'Test', isActive: () => true, people: { staffWrites } }, log);
      expect(await people!.staffWrites!(site, 'ses_1', 'Hallo', { confirmed: null })).toEqual(failed);
    }
    const asItIs = guarded(
      { name: 'Test', isActive: () => true, people: { staffWrites: async () => null } },
      log,
    );
    expect(await asItIs.people!.staffWrites!(site, 'ses_1', 'Hallo', { confirmed: null })).toBeNull();
  });

  it('do not keep the server from stopping', async () => {
    const extension = guarded(
      { name: 'Test', isActive: () => true, close: () => new Promise(() => {}) },
      log,
    );
    const start = Date.now();
    await Promise.race([extension.close!(), new Promise((resolve) => setTimeout(resolve, 5000))]);
    expect(Date.now() - start).toBeLessThan(4500);
  });

  it('tidy up together with the server', async () => {
    const tidy = vi.fn();
    services.extension = guarded({ name: 'Test', isActive: () => true, tidy }, log);
    const stop = startMaintenance(db, services.sites, log, () => services.extension);
    await vi.waitFor(() => expect(tidy).toHaveBeenCalledTimes(1));
    stop();
  });
});

/** The whole server with an add-on that has these parts. */
async function serve(parts: Partial<Extension>, isActive = () => true) {
  services.extension = guarded({ name: 'Test', isActive, ...parts }, log);
  const auth = createAdminAuth(db, services.config);
  const app = createApp(services, auth);
  const owner = await new Client(app).signIn('login', { password: PASSWORD });
  const add = async (role: Role) => {
    const { code } = await owner.ok<Invitation>('POST', 'users', { login: role, name: role, role });
    return new Client(app).signIn('join', { code, password: `${role} password` });
  };
  return { app, owner, add };
}

describe('the parts of the server', () => {
  it('all ask the add-on, although it comes after them', async () => {
    const { live, chat } = services;
    const site = services.sites.list()[0]!;
    const session = { id: 'ses_1', siteId: site.id };
    const page = { url: `${ORIGIN}/`, title: 'Gulu' };
    db.prepare(
      "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('ses_1', ?, 'a', 'en', ?, ?)",
    ).run(site.id, Date.now(), Date.now());
    const hear = vi.fn(async () => null);
    const staffWrites = vi.fn(async () => ({ state: 'failed' as const, faults: [] }));
    await serve({ answers: { hear }, people: { staffWrites } });

    const asked = { site, session, page, ipHash: 'a', lang: 'fr', text: 'Quel est le prix du G1 ?' };
    chat.ask({ ...asked, clientId: crypto.randomUUID() } as never);
    await vi.waitFor(() => expect(hear).toHaveBeenCalledTimes(1));

    const { id } = db.prepare("SELECT id FROM users WHERE role = 'owner'").get() as { id: string };
    const user = { id, login: 'admin', name: 'Mia', role: 'owner' as const };
    live.setAvailable(user, true);
    live.request(site, session, page, 'a');
    live.claim(user, session.id);
    const reply = { text: 'Hallo', clientId: crypto.randomUUID() };
    await expect(live.write(user, session.id, reply as never)).rejects.toMatchObject({ status: 409 });
    expect(staffWrites).toHaveBeenCalledTimes(1);
  });
});

describe('a reply of staff that an add-on takes long to translate', () => {
  const translation = { lang: 'fr', text: 'Bonjour', state: 'ok' } as const;

  /** A conversation with the owner, and a hook that waits until it is told to go on. */
  async function talk() {
    const results: ((found: StaffText | null) => void)[] = [];
    const staffWrites = vi.fn(() => new Promise<StaffText | null>((resolve) => results.push(resolve)));
    const { owner } = await serve({ people: { staffWrites, staffWrote: () => true } });
    const site = services.sites.list()[0]!;
    const session = { id: 'ses_1', siteId: site.id };
    db.prepare(
      "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('ses_1', ?, 'a', 'en', ?, ?)",
    ).run(site.id, Date.now(), Date.now());
    await owner.ok('PUT', 'live/available', { on: true });
    services.live.request(site, session, { url: `${ORIGIN}/`, title: 'Gulu' }, 'a');
    await owner.ok('POST', 'conversations/ses_1/claim', {});
    const send = (over = {}) =>
      owner.send('POST', 'conversations/ses_1/messages', { text: 'Hallo', clientId: 'reply-one', ...over });
    const stored = () =>
      db.prepare("SELECT id FROM messages WHERE session_id = 'ses_1' AND text = 'Hallo'").all();
    return { staffWrites, results, send, stored };
  }

  it('goes out once when the console sends it again, during the translation or after it', async () => {
    const { staffWrites, results, send, stored } = await talk();
    const first = send();
    await vi.waitFor(() => expect(staffWrites).toHaveBeenCalledTimes(1));
    const second = send();
    await new Promise((resolve) => setTimeout(resolve, 50));
    results[0]!({ state: 'send', message: { lang: 'de', translation } });
    const answers = [await first, await second, await send()];
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    const ids = await Promise.all(answers.map(async (res) => (await res.json()).message.id));
    expect(new Set(ids).size).toBe(1);
    expect(stored()).toEqual([{ id: ids[0] }]);
    expect(staffWrites).toHaveBeenCalledTimes(1);
  });

  it('goes out for neither request when the translation is doubtful', async () => {
    const { staffWrites, send, stored } = await talk();
    const check: StaffText = { state: 'confirm', translation: 'Bonjour', back: 'Hallo', faults: [] };
    staffWrites.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return check;
    });
    for (const res of await Promise.all([send(), send()])) {
      expect(res.status).toBe(409);
      expect((await res.json()).error.reply).toEqual(check);
    }
    expect(stored()).toEqual([]);
  });
});

describe('routes of an add-on', () => {
  const answer = (c: { json(value: unknown): Response }) => c.json({ ok: true });
  const duties: Record<string, AddedDuty> = {
    'GET /words': 'read',
    'POST /words': 'live',
    'PATCH /sites/:id/words': 'knowledge',
    'PUT /words': 'manage',
    'POST /licence': 'owner',
  };
  const routes = (app: Hono) => {
    for (const route of Object.keys(duties)) {
      const [method, path] = route.split(' ') as [string, string];
      app.on(method, path, answer);
    }
  };

  it('take the same sign-in, CSRF token, roles and keys as ours', async () => {
    const { app, owner, add } = await serve({ routes, duties });
    const [editor, agent] = [await add('editor'), await add('agent')];
    const { secret } = await owner.ok<NewApiKey>('POST', 'keys', {
      name: 'Script',
      role: 'owner',
      days: 30,
      allowedIps: [],
      password: PASSWORD,
    });
    const program = new Client(app);
    const send = (client: Client, route: string, headers = {}) => {
      const [method, path] = route.replace(':id', 'x').split(' /') as [string, string];
      return status(client.send(method, path, method === 'GET' ? undefined : {}, headers));
    };
    const all = async (client: Client, headers = {}) => {
      const out: number[] = [];
      for (const route of Object.keys(duties)) out.push(await send(client, route, headers));
      return out;
    };
    expect(await all(new Client(app))).toEqual([401, 401, 401, 401, 401]);
    expect(await all(agent)).toEqual([200, 200, 403, 403, 403]);
    expect(await all(editor)).toEqual([200, 200, 200, 403, 403]);
    expect(await all(owner)).toEqual([200, 200, 200, 200, 200]);
    // "owner" is a person, never a key.
    expect(await all(program, { Authorization: `Bearer ${secret}` })).toEqual([200, 200, 200, 200, 403]);
    owner.csrf = 'wrong';
    expect(await all(owner)).toEqual([200, 403, 403, 403, 403]);
    expect(await send(owner, 'GET /words', { 'Sec-Fetch-Site': 'cross-site' })).toBe(403);
  });

  it('are open to a duty and not to a role', async () => {
    const translate = 'sites/site_1/conversations/ses_1/translate';
    const { app, owner, add } = await serve({
      routes: (own) => own.post('/sites/:id/conversations/:conversation/translate', answer) as never,
      duties: { 'POST /sites/:id/conversations/:conversation/translate': 'live' },
    });
    const agent = await add('agent');
    const { secret } = await owner.ok<NewApiKey>('POST', 'keys', {
      ...{ name: 'Script', role: 'agent', days: 30, allowedIps: [], password: PASSWORD },
    });
    const byKey = () =>
      status(new Client(app).send('POST', translate, {}, { Authorization: `Bearer ${secret}` }));
    expect(await status(new Client(app).send('POST', translate, {}))).toBe(401);
    expect(await status(agent.send('POST', translate, {}))).toBe(200);
    expect(await byKey()).toBe(200);
    // Every role talks to visitors today, so one has to lose this duty for a moment.
    const duties = DUTIES.agent;
    DUTIES.agent = ['knowledge'];
    try {
      expect(await status(agent.send('POST', translate, {}))).toBe(403);
      expect(await byKey()).toBe(403);
      expect(await status(owner.send('POST', translate, {}))).toBe(200);
    } finally {
      DUTIES.agent = duties;
    }
  });

  it('leave a line in the activity record when they change something', async () => {
    const { owner } = await serve({ routes, duties });
    await owner.ok('GET', 'words');
    await owner.ok('PATCH', 'sites/site_1/words', { secret: 'never written down' });
    const { items } = await owner.ok<Page<AuditEntry>>('GET', 'audit');
    expect(items.filter(({ action }) => action === 'extension.change')).toMatchObject([
      { target: 'Test: PATCH /sites/site_1/words' },
    ]);
  });

  it('are refused without a duty, as middleware, and where the server has a route', async () => {
    const own = vi.fn(answer);
    const site = services.sites.list()[0]!;
    const { owner, add } = await serve({
      routes(app) {
        app.use('*', own as never);
        app.all('/everything', own);
        app.get('/forgotten', own);
        app.get('/me', own);
        app.get('/:any', own);
        app.get('/sites/:site', own);
        app.get('/sites/*', own);
        app.get('/fine', answer);
      },
      duties: {
        'GET /me': 'read',
        'GET /:any': 'owner',
        'GET /sites/:site': 'owner',
        'GET /sites/*': 'owner',
        'GET /fine': 'read',
        'ALL /everything': 'read',
      },
    });
    const agent = await add('agent');
    expect(await status(agent.send('GET', 'fine'))).toBe(200);
    expect(await status(agent.send('GET', `sites/${site.id}`))).toBe(200);
    for (const path of ['forgotten', 'everything', 'other']) {
      expect(await status(owner.send('GET', path)), path).toBe(404);
    }
    expect((await agent.ok<AdminMe>('GET', 'me')).state).toBe('ready');
    expect(own).not.toHaveBeenCalled();
    const refused = lines.filter(({ level }) => level === 'error').map(({ fields }) => fields?.route);
    expect(refused).toEqual([
      'ALL /*',
      'ALL /everything',
      'GET /forgotten',
      'GET /me',
      'GET /:any',
      'GET /sites/:site',
      'GET /sites/*',
    ]);
  });

  it('answer with our errors', async () => {
    const { HttpError } = await import('../../../src/server/contracts.ts');
    const { owner } = await serve({
      routes: (app) => {
        app.get('/words', () => {
          throw new HttpError(409, 'conflict', 'Not now');
        });
      },
      duties: { 'GET /words': 'read' },
    });
    const res = await owner.send('GET', 'words');
    expect([res.status, await res.json()]).toEqual([
      409,
      { error: { code: 'conflict', message: 'Not now' } },
    ]);
  });
});

describe('the console', () => {
  it('learns of an add-on in the answer to the sign-in already', async () => {
    const { app } = await serve({});
    const client = new Client(app);
    const { csrf: _, ...signedIn } = await client.ok<AdminMe>('POST', 'login', { password: PASSWORD });
    expect(signedIn.extension).toEqual({ name: 'Test', active: true });
  });

  it('learns of an add-on only after signing in', async () => {
    let isActive = true;
    const { app, owner } = await serve({}, () => isActive);
    expect((await owner.ok<AdminMe>('GET', 'me')).extension).toEqual({ name: 'Test', active: true });
    isActive = false;
    expect((await owner.ok<AdminMe>('GET', 'me')).extension).toEqual({ name: 'Test', active: false });
    expect(await new Client(app).ok('GET', 'me')).not.toHaveProperty('extension');
    services.extension = null;
    expect(await owner.ok('GET', 'me')).not.toHaveProperty('extension');
  });

  it('says why an add-on that is there does nothing', async () => {
    const { owner } = await serve({});
    expect(await owner.ok('GET', 'me')).not.toHaveProperty('extensionProblem');
    Object.assign(services, { extension: null, extensionProblem: 'version' });
    expect((await owner.ok<AdminMe>('GET', 'me')).extensionProblem).toBe('version');
  });

  it('gets its script with the headers of the console, also while it is not active', async () => {
    const script = Buffer.from(`export const words = ${JSON.stringify('x'.repeat(2000))};`);
    const { app } = await serve({ console: { script } }, () => false);
    const get = (headers = {}) => app.request('/admin/extension.js', { headers });
    const res = await get({ 'Accept-Encoding': 'gzip' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(gunzipSync(Buffer.from(await res.arrayBuffer()))).toEqual(script);
    expect((await get({ 'If-None-Match': res.headers.get('etag')! })).status).toBe(304);
    services.extension = null;
    expect((await get()).status).toBe(404);
  });
});

describe('the guide for AI agents', () => {
  it('has the chapters of the add-on at its end', async () => {
    mkdirSync(services.config.publicDir, { recursive: true });
    for (const name of ['agent.md', 'agent.zh.md']) {
      writeFileSync(join(services.config.publicDir, name), `# ${name}\n`);
    }
    const { app } = await serve({ guide: { en: '## Words\n', zh: '## 词语\n' } });
    const get = async (path: string) => (await app.request(path)).text();
    expect(await get('/agent.md')).toBe('# agent.md\n\n## Words\n');
    expect(await get('/agent.zh.md')).toBe('# agent.zh.md\n\n## 词语\n');
    services.extension = null;
    expect(await get('/agent.md')).toBe('# agent.md\n');
  });
});

describe('the window', () => {
  const page = { url: `${ORIGIN}/`, title: 'Gulu' };
  const post = async <T>(app: Hono, path: string, body: object) => {
    const res = await app.request(`/v1/${path}`, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: JSON.stringify({ page, ...body }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };

  it('gets words and languages from an add-on, which learns a code of our list or nothing', async () => {
    const tags: string[] = [];
    const words = { lang: 'fr', dir: 'ltr' as const, texts: { send: 'Envoyer' } };
    const languages = [{ code: 'fr', name: 'Français' }];
    const { app } = await serve({
      boot: (_, tag) => {
        tags.push(tag);
        // Anything else stays here.
        return { ...(tag === 'fr' && { words }), languages, config: 'other' } as never;
      },
    });
    const boot = (lang: unknown) => post<BootResponse>(app, 'boot', { lang });
    expect(await boot('fr-CA')).toMatchObject({ words, languages, config: { siteName: 'Gulu Roast' } });
    for (const lang of ['zh-TW', 'zh', 'sv', '"><script>', 'x'.repeat(5000), 7, null, ['fr'], undefined]) {
      expect(await boot(lang)).not.toHaveProperty('words');
    }
    expect(tags).toEqual(['fr', 'zh-Hant', 'zh-Hans', '', '', '', '', '', '', '']);
    services.extension = null;
    expect(await boot('fr')).not.toHaveProperty('languages');
  });

  it('keeps one of two languages with the conversation, and hands the whole tag to the answer', async () => {
    const { app } = await serve({});
    const ask = vi.spyOn(services.chat, 'ask');
    for (const [lang, stored, tag] of [
      ['zh-Hant-HK', 'zh', 'zh-Hant'],
      ['pt', 'en', 'pt-BR'],
      ['tlh', 'en', ''],
    ]) {
      const { challenge } = await post<BootResponse>(app, 'boot', { lang });
      const pow = challenge ? solve(challenge) : undefined;
      const { token } = await post<SessionResponse>(app, 'session', { lang, pow });
      const row = db.prepare('SELECT lang FROM sessions ORDER BY rowid DESC LIMIT 1').get();
      expect(row).toEqual({ lang: stored });
      const res = await app.request('/v1/ask', {
        method: 'POST',
        headers: { Origin: ORIGIN },
        body: JSON.stringify({
          ...{ token, page, lang, text: 'G1?', clientId: crypto.randomUUID() },
          chosen: tag === 'pt-BR' ? true : 'yes',
        }),
      });
      await res.text();
      expect(ask.mock.lastCall![0]).toMatchObject({ lang: tag, chosen: tag === 'pt-BR' });
    }
  });

  it('gets finished messages with what the add-on knows about their languages', async () => {
    const { app } = await serve({
      people: {
        messages: (_, messages, reader) =>
          messages.map((message) => ({ ...message, ...(reader === 'visitor' && { lang: 'fr' }) })),
      },
    });
    const { challenge } = await post<BootResponse>(app, 'boot', { lang: 'fr' });
    const pow = challenge ? solve(challenge) : undefined;
    const { token } = await post<SessionResponse>(app, 'session', { lang: 'fr', pow });
    const send = async (path: string, body: object) => {
      const res = await app.request(`/v1/${path}`, {
        method: 'POST',
        headers: { Origin: ORIGIN },
        body: JSON.stringify({ token, page, lang: 'fr', ...body }),
      });
      return res.text();
    };
    const events = await send('ask', { text: 'Bonjour', clientId: crypto.randomUUID() });
    const messageId = /"messageId":"([^"]+)"/.exec(events)![1];
    expect(await send('resume', { messageId })).toMatch(/"type":"snapshot".*"lang":"fr"/);
    const { session } = await post<BootResponse>(app, 'boot', { token, lang: 'fr' });
    expect(session!.messages.map(({ lang }) => lang)).toEqual(['fr', 'fr']);
  });
});
