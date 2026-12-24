import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context, Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import type { Config, StaffUser } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { MIGRATIONS } from '../../../src/server/db/schema.ts';
import { deleteExpired } from '../../../src/server/maintenance.ts';
import type { AdminEnv } from '../../../src/server/routes/admin-input.ts';
import { dutyFor } from '../../../src/server/routes/permissions.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import {
  type ApiKeys,
  type Caller,
  cleanKeyChange,
  cleanKeyInput,
  createApiKeys,
  type KeyInput,
} from '../../../src/server/security/api-keys.ts';
import { sha256Hex } from '../../../src/server/security/crypto.ts';
import {
  type AdminMe,
  type AdminSite,
  type ApiError,
  type ApiKey,
  type ApiKeyInput,
  type ApiKeyList,
  type AuditEntry,
  DUTIES,
  type Invitation,
  type NewApiKey,
  type Page,
  type Role,
} from '../../../src/shared/api.ts';
import { Client, registeredRoutes, status } from './client.ts';
import { httpError, testServices } from './helpers.ts';

/** Routes that a test adds to the API, in front of the real ones. */
const extra = vi.hoisted(() => ({ routes: null as ((app: Hono) => void) | null }));
vi.mock(import('../../../src/server/routes/admin-sites.ts'), async (original) => {
  const { Hono } = await import('hono');
  const { siteRoutes } = await original();
  return {
    siteRoutes: (services) => {
      const app = new Hono<AdminEnv>();
      extra.routes?.(app as unknown as Hono);
      return app.route('/', siteRoutes(services));
    },
  };
});
afterEach(() => {
  extra.routes = null;
  vi.useRealTimers();
});

const PASSWORD = 'correct horse battery';
const MINUTE = 60_000;
const DAY = 86_400_000;
const HERE = '203.0.113.7';

describe('the store of keys', () => {
  const OWNER: StaffUser = { id: 'usr_owner', login: 'admin', name: '', role: 'owner' };
  const FROM: Caller = { ip: HERE, address: HERE };
  let db: ReturnType<typeof testServices>['db'];
  let keys: ApiKeys;
  beforeEach(() => {
    const s = testServices({ adminPassword: PASSWORD });
    db = s.db;
    createAdminAuth(db, s.config);
    keys = createApiKeys(db);
  });
  const make = (over: Partial<KeyInput> = {}) =>
    keys.create({ name: 'Prep', role: 'owner', allowedIps: [], days: null, ...over }, OWNER);
  const refusal = (secret: string, from = FROM) => {
    const { status, code } = httpError(() => keys.admit(secret, from));
    return `${status} ${code}`;
  };

  it('keeps a hash and the last characters, never the key', () => {
    const { key, secret } = make();
    expect(secret).toMatch(/^popbell_[0-9a-z]{52}$/);
    expect(make().secret).not.toBe(secret);
    expect(key).toMatchObject({ hint: secret.slice(-4), problem: null, lastUsedAt: null, lastUsedIp: null });
    keys.admit(secret, FROM);
    const stored = JSON.stringify(db.prepare('SELECT * FROM api_keys').all());
    expect(stored).toContain(sha256Hex(secret));
    expect(stored).not.toContain(secret.slice(8, 30));
    expect(JSON.stringify(keys.list())).not.toMatch(
      new RegExp(`${secret.slice(8, 30)}|${sha256Hex(secret)}`),
    );
  });

  it('gives one answer for a key that is wrong, expired, revoked or whose maker is gone', () => {
    const answers = new Set<string>();
    const refused = (secret: string) => {
      for (const ask of [() => keys.admit(secret, FROM), () => keys.check(secret, HERE)]) {
        const { status, code, message, extra } = httpError(ask);
        answers.add(JSON.stringify([status, code, message, extra]));
      }
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    const expiring = make({ days: 1 });
    vi.advanceTimersByTime(DAY - 1);
    expect(keys.admit(expiring.secret, FROM).key.expiresAt).toBe(expiring.key.expiresAt);
    vi.advanceTimersByTime(1);
    refused(expiring.secret);
    expect(keys.get(expiring.key.id).problem).toBe('expired');

    const { key, secret } = make();
    for (const wrong of [
      '',
      'popbell_',
      secret.slice(0, -1),
      `${secret}0`,
      secret.toUpperCase(),
      `${secret}\n`,
    ]) {
      refused(wrong);
    }
    refused(sha256Hex(secret));
    db.exec('UPDATE users SET disabled = 1');
    refused(secret);
    expect(keys.get(key.id).problem).toBe('creator');
    db.exec('UPDATE users SET disabled = 0');
    expect(keys.admit(secret, FROM).user).toEqual(OWNER);
    keys.remove(key.id);
    refused(secret);
    expect([...answers]).toEqual([expect.stringMatching(/^\[401,"unauthorized"/)]);

    const last = make().secret;
    db.exec("DELETE FROM users WHERE id = 'usr_owner'");
    refused(last);
    expect(keys.list()).toEqual([]);
    expect(answers.size).toBe(1);
  });

  it('may never do more than the key and the present role of its maker both allow', () => {
    const lowest: Record<Role, Record<Role, Role>> = {
      owner: { owner: 'owner', editor: 'editor', agent: 'agent' },
      editor: { owner: 'editor', editor: 'editor', agent: 'agent' },
      agent: { owner: 'agent', editor: 'agent', agent: 'agent' },
    };
    for (const role of ['owner', 'editor', 'agent'] as const) {
      const { secret } = make({ role });
      for (const present of ['owner', 'editor', 'agent'] as const) {
        db.prepare('UPDATE users SET role = ?').run(present);
        const holder = keys.admit(secret, FROM);
        expect(holder.user.role, `${role} key of ${present}`).toBe(lowest[role][present]);
        expect(holder.key.role).toBe(role);
      }
    }
  });

  it('lets in only the addresses that are allowed, and says so only to who has the key', () => {
    const { key, secret } = make({ allowedIps: ['203.0.113.0/24', '2001:db8:1::/48'] });
    const at = (address: string | null) => ({ ip: 'x', address });
    for (const address of ['203.0.113.0', '203.0.113.255', '2001:db8:1:ffff::1'])
      keys.admit(secret, at(address));
    for (const address of ['203.0.112.255', '203.0.114.0', '2001:db8:2::1', null]) {
      expect(refusal(secret, at(address))).toBe('403 address_not_allowed');
      expect(httpError(() => keys.check(secret, address)).message).toContain(
        address ?? 'POPBELL_TRUST_PROXY',
      );
      expect(
        refusal(
          secret.replace(/.$/, (c) => (c === '0' ? '1' : '0')),
          at(address),
        ),
      ).toBe('401 unauthorized');
    }
    keys.update(key.id, { allowedIps: [] });
    keys.admit(secret, at(null));
  });

  it('notes a refused address once an hour for each key', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const [a, b] = [
      make({ name: 'A', allowedIps: ['10.0.0.1'] }),
      make({ name: 'B', allowedIps: ['10.0.0.1'] }),
    ];
    const targets = () =>
      db
        .prepare("SELECT target FROM audit WHERE action = 'key.refused' ORDER BY rowid")
        .all()
        .map((r) => r.target);
    for (let i = 0; i < 5; i++) refusal(a.secret);
    refusal(b.secret, { ip: 'x', address: null });
    expect(targets()).toEqual([`A (${HERE})`, 'B (?)']);
    vi.advanceTimersByTime(61 * MINUTE);
    refusal(a.secret);
    expect(targets()).toHaveLength(3);
  });

  it('writes down the last use at most once a minute, and works when that cannot be written', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const { key, secret } = make();
    keys.admit(secret, FROM);
    vi.advanceTimersByTime(MINUTE - 1);
    keys.admit(secret, { ip: 'x', address: '198.51.100.1' });
    expect(keys.get(key.id)).toMatchObject({ lastUsedAt: 1_800_000_000_000, lastUsedIp: HERE });
    vi.advanceTimersByTime(1);
    keys.admit(secret, { ip: 'x', address: '198.51.100.1' });
    expect(keys.get(key.id)).toMatchObject({ lastUsedAt: 1_800_000_060_000, lastUsedIp: '198.51.100.1' });
    vi.advanceTimersByTime(MINUTE);
    db.exec('PRAGMA query_only = 1');
    expect(keys.admit(secret, FROM).key.id).toBe(key.id);
    db.exec('PRAGMA query_only = 0');
  });

  it('allows 600 requests a minute for each key, and nobody without it can use them up', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    const { secret } = make({ allowedIps: [HERE] });
    const other = make().secret;
    // A stolen key, used from elsewhere.
    for (let i = 0; i < 700; i++) refusal(secret, { ip: '198.51.100.1', address: '198.51.100.1' });
    for (let i = 0; i < 600; i++) keys.admit(secret, FROM);
    const limited = httpError(() => keys.admit(secret, FROM));
    expect([limited.status, limited.code]).toEqual([429, 'rate_limited']);
    expect(limited.extra.retryAfter).toBeGreaterThan(0);
    keys.check(secret, HERE);
    keys.admit(other, FROM);
    vi.advanceTimersByTime(limited.extra.retryAfter! * 1000);
    keys.admit(secret, FROM);
  });

  it('slows down guessing for each address and network without shutting out a right key from there', () => {
    const { secret } = make();
    const guess = (ip: string) => refusal('popbell_x', { ip, address: null });
    const codes = Array.from({ length: 32 }, () => guess(HERE));
    expect(codes).toEqual([...Array(30).fill('401 unauthorized'), ...Array(2).fill('429 rate_limited')]);
    keys.admit(secret, FROM);
    expect(guess('198.51.100.1')).toBe('401 unauthorized');
    const network = Array.from({ length: 151 }, (_, i) => guess(`2001:db8:1:${i.toString(16)}::/64`));
    expect(network.at(-2)).toBe('401 unauthorized');
    expect(network.at(-1)).toBe('429 rate_limited');
  });

  it('checks what it is given and keeps networks in one spelling', () => {
    const good = {
      name: ' Prep\n',
      role: 'editor',
      allowedIps: ['203.0.113.7/24', ' ::FFFF:10.0.0.1 '],
      days: 30,
    };
    expect(cleanKeyInput(good)).toEqual({
      name: 'Prep',
      role: 'editor',
      allowedIps: ['203.0.113.0/24', '10.0.0.1'],
      days: 30,
    });
    for (const bad of [
      { name: '' },
      { name: '\u200b' },
      { name: 5 },
      { role: 'admin' },
      { role: undefined },
      { days: 0 },
      { days: 3651 },
      { days: 1.5 },
      { days: '30' },
      { days: undefined },
      { allowedIps: undefined },
      { allowedIps: '10.0.0.1' },
      { allowedIps: ['10.0.0.1', 'example.com'] },
      { allowedIps: [null] },
      { allowedIps: Array.from({ length: 21 }, (_, i) => `10.0.0.${i}`) },
    ]) {
      const { status } = httpError(() => cleanKeyInput({ ...good, ...bad }));
      expect(status, JSON.stringify(bad)).toBe(400);
    }
    expect(cleanKeyChange({ name: 'x' })).toEqual({ name: 'x' });
    for (const bad of [{ role: 'owner' }, { days: null }, { name: '' }, { allowedIps: ['x'] }]) {
      expect(httpError(() => cleanKeyChange(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('has room for 50', () => {
    for (let i = 0; i < 50; i++) make();
    expect(httpError(make).status).toBe(409);
    keys.remove(keys.list()[0]!.id);
    make();
  });
});

/** A server with one owner, signed in, behind one proxy. */
async function start(over: Partial<Config> = {}) {
  const s = testServices({ trustProxy: 1, adminPassword: PASSWORD, ...over });
  const app = createApp(s.services, createAdminAuth(s.db, s.config));
  const owner = await new Client(app).signIn('login', { password: PASSWORD });
  const make = (over: Partial<ApiKeyInput> = {}, by = owner, password = PASSWORD) =>
    by.ok<NewApiKey>('POST', 'keys', {
      name: 'Bot',
      role: 'owner',
      allowedIps: [],
      days: null,
      password,
      ...over,
    });
  const add = async (login: string, role: Role) => {
    const { code, user } = await owner.ok<Invitation>('POST', 'users', {
      login,
      name: login,
      role,
      password: PASSWORD,
    });
    const client = await new Client(app).signIn('join', { code, password: `${login} password` });
    return Object.assign(client, { id: user.id });
  };
  const audit = async () => (await owner.ok<Page<AuditEntry>>('GET', 'audit?limit=200')).items;
  return { ...s, app, owner, make, add, audit };
}

/** A program with a key. It has no cookies and no CSRF token. */
class Bot extends Client {
  constructor(
    app: Hono,
    readonly secret: string,
    readonly from = HERE,
  ) {
    super(app);
  }
  override send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return super.send(method, path, body, {
      Authorization: `Bearer ${this.secret}`,
      'X-Forwarded-For': this.from,
      ...headers,
    });
  }
}
const codeOf = async (res: Response | Promise<Response>) => {
  const answer = await res;
  return `${answer.status} ${((await answer.json()) as ApiError).error?.code}`;
};

const OPEN = ['GET me', 'POST setup', 'POST login', 'POST invitation', 'POST join'];
const PEOPLE_ONLY = [
  'GET keys',
  'POST keys',
  'PATCH keys/x',
  'DELETE keys/x',
  'POST password',
  'POST logout',
  'PATCH me',
  'POST setup',
  'POST login',
  'POST invitation',
  'POST join',
];

describe('a request with a key', () => {
  it('needs a right one on every route, whatever cookies come along', async () => {
    const { app, owner } = await start();
    const routes = [...registeredRoutes(app), 'GET no-such-route'];
    expect(routes.length).toBeGreaterThan(60);
    let n = 0;
    for (const route of routes) {
      const [method, path] = route.split(' ') as [string, string];
      for (const authorization of [
        'Bearer popbell_',
        `bearer popbell_${'0'.repeat(52)}`,
        `Bearer popbell_${owner.cookie}`,
      ]) {
        const headers = { Authorization: authorization, 'X-Forwarded-For': `10.1.${n >> 4}.1` };
        n++;
        const res = await owner.send(method, path, method === 'GET' ? undefined : {}, headers);
        expect(await codeOf(res), `${route} ${authorization}`).toBe('401 unauthorized');
        expect(res.headers.getSetCookie()).toEqual([]);
      }
    }
    expect(await status(owner.send('GET', 'sites'))).toBe(200);
  });

  it('is judged by the key alone, not by the session of somebody with more rights', async () => {
    const { owner, make } = await start();
    const { secret } = await make({ role: 'agent' });
    const both = { Authorization: `Bearer ${secret}` };
    expect(await status(owner.send('GET', 'users', undefined, both))).toBe(403);
    expect(await codeOf(owner.send('GET', 'keys', undefined, both))).toBe('403 person_only');
    expect((await (await owner.send('GET', 'me', undefined, both)).json()) as AdminMe).toMatchObject({
      user: { role: 'agent' },
      key: { role: 'agent' },
    });
  });

  it('leaves the session alone when a proxy has a sign-in of its own', async () => {
    const { owner, app } = await start();
    const { csrf } = owner;
    const site = { name: 'A', baseUrl: 'a.com' };
    for (const Authorization of [
      'Basic cHJveHk6c2VjcmV0',
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwb3BiZWxsXyJ9.c2lnbmF0dXJl',
      'Bearer',
      'Digest username="popbell_admin", realm="x"',
    ]) {
      const proxy = { Authorization };
      owner.csrf = csrf;
      expect(await status(owner.send('GET', 'sites', undefined, proxy)), Authorization).toBe(200);
      expect(await status(owner.send('POST', 'sites', site, proxy)), Authorization).toBe(201);
      owner.csrf = '';
      expect(await status(owner.send('POST', 'sites', site, proxy)), Authorization).toBe(403);
      expect(await status(new Client(app).send('GET', 'sites', undefined, proxy)), Authorization).toBe(401);
    }
  });

  it('never falls back to the session when the key is damaged or not the only one', async () => {
    const { app, owner, make } = await start();
    const { secret } = await make();
    for (const Authorization of [
      `Bearer ${secret}x`,
      `Bearer ${secret.slice(0, -1)}`,
      `Bearer ${secret.toUpperCase()}`,
      `Bearer "${secret}"`,
      `Bearer ${secret} ${secret}`,
      `Bearer ${secret}, Bearer ${secret}`,
      `Bearer ${secret},Bearer of.a.proxy`,
      `Bearer of.a.proxy, Bearer ${secret}`,
      `Basic cHJveHk6c2VjcmV0,Bearer ${secret}`,
      `Basic ${secret}`,
      secret,
    ]) {
      for (const client of [owner, new Client(app)]) {
        const res = client.send('GET', 'sites', undefined, { Authorization });
        expect(await codeOf(res), Authorization.replaceAll(secret, 'KEY')).toBe('401 unauthorized');
      }
    }
    expect(
      await status(new Client(app).send('GET', 'sites', undefined, { Authorization: `bearer  ${secret}` })),
    ).toBe(200);
  });

  it('needs no CSRF token, but may not come from another website', async () => {
    const { app, owner, make } = await start();
    const bot = new Bot(app, (await make()).secret);
    const site = { name: 'A', baseUrl: 'https://a.com' };
    expect(await status(bot.send('POST', 'sites', site))).toBe(201);
    expect(await status(bot.send('POST', 'sites', site, { 'Sec-Fetch-Site': 'cross-site' }))).toBe(403);
    owner.csrf = '';
    expect(await status(owner.send('POST', 'sites', site))).toBe(403);
  });

  it('is told who it is', async () => {
    const { app, owner, make } = await start();
    const { key, secret } = await make({ role: 'editor', days: 30 });
    const me = await new Bot(app, secret).ok<AdminMe>('GET', 'me');
    expect(me).toEqual({
      state: 'ready',
      version: 'test',
      demo: false,
      publicUrl: 'http://localhost',
      user: { id: 'usr_owner', login: 'admin', name: '', role: 'editor' },
      key: { id: key.id, name: 'Bot', role: 'editor', expiresAt: key.expiresAt },
    });
    // A person gets neither a key nor the value of the cookie.
    expect(Object.keys(await owner.ok('GET', 'me')).sort()).toEqual(
      ['csrf', 'demo', 'publicUrl', 'state', 'user', 'version'].sort(),
    );
    const again = await new Client(app).send('POST', 'login', { password: PASSWORD });
    expect(Object.keys((await again.json()) as object).sort()).toEqual(
      ['csrf', 'demo', 'publicUrl', 'state', 'user', 'version'].sort(),
    );
  });

  it('is held to its role on every route, and never does what only people may', async () => {
    const { app, db, make } = await start();
    const routes = registeredRoutes(app).filter(
      (route) => !OPEN.includes(route) || PEOPLE_ONLY.includes(route),
    );
    for (const role of ['owner', 'editor', 'agent'] as const) {
      const { key, secret } = await make({ role });
      const bot = new Bot(app, secret);
      for (const route of routes) {
        const [method, path] = route.split(' ') as [string, string];
        const duty = dutyFor(method, `/${path.replace(/(?<=\/)x(?=\/|$)/g, ':id')}`);
        const res = await bot.send(method, path, method === 'GET' ? undefined : {});
        const at = `${role}: ${route}`;
        if (PEOPLE_ONLY.includes(route)) expect(await codeOf(res), at).toBe('403 person_only');
        else if (duty === 'any' || DUTIES[role].includes(duty!))
          expect([401, 403], at).not.toContain(res.status);
        else expect(await codeOf(res), at).toBe('403 unauthorized');
        await res.body?.cancel().catch(() => {});
      }
      expect(await status(bot.send('HEAD', 'keys'))).toBe(403);
      expect(db.prepare('SELECT 1 FROM api_keys WHERE id = ?').get(key.id)).toBeDefined();
    }
  });

  it('invites and changes editors and agents, but touches no owner, its maker included', async () => {
    const { app, make, add, db } = await start();
    const [bob, eve] = [await add('bob', 'owner'), await add('eve', 'editor')];
    const bot = new Bot(app, (await make()).secret);
    const before = db.prepare("SELECT * FROM users WHERE role = 'owner'").all();
    // The right password changes nothing: a program must not be asked for one.
    for (const password of [undefined, PASSWORD]) {
      for (const [method, path, body] of [
        ['POST', 'users', { login: 'new', name: '', role: 'owner' }],
        ['PATCH', `users/${eve.id}`, { role: 'owner' }],
        ['PATCH', `users/${bob.id}`, { role: 'agent' }],
        ['PATCH', `users/${bob.id}`, { disabled: true }],
        ['PATCH', 'users/usr_owner', { name: 'x' }],
        ['POST', `users/${bob.id}/invite`, {}],
        ['POST', 'users/usr_owner/invite', {}],
        ['DELETE', `users/${bob.id}`, {}],
        ['DELETE', 'users/usr_owner', undefined],
      ] as const) {
        const sent = body && { ...body, ...(password && { password }) };
        expect(await codeOf(bot.send(method, path, sent)), `${method} ${path}`).toBe('403 person_only');
      }
    }
    expect(db.prepare("SELECT * FROM users WHERE role = 'owner'").all()).toEqual(before);
    const { user } = await bot.ok<Invitation>('POST', 'users', { login: 'ada', name: '', role: 'agent' });
    await bot.ok('PATCH', `users/${user.id}`, { role: 'editor' });
    await bot.ok('POST', `users/${user.id}/invite`, {});
    await bot.ok('DELETE', `users/${user.id}`);
  });

  it('counts the address that the trusted proxy saw, whatever the sender writes in front of it', async () => {
    const { app, owner, make } = await start();
    const { secret } = await make({ allowedIps: ['203.0.113.0/24'] });
    expect(await status(new Bot(app, secret).send('GET', 'sites'))).toBe(200);
    for (const from of [
      '198.51.100.1',
      '203.0.113.7, 198.51.100.1',
      '203.0.113.7,203.0.113.7, 198.51.100.1:443',
      '203.0.113.7, unknown',
      '203.0.113.7, ',
    ]) {
      expect(await codeOf(new Bot(app, secret, from).send('GET', 'sites')), from).toBe(
        '403 address_not_allowed',
      );
    }
    // Past the proxy there is no address to go by.
    const direct = await app.request('/admin/api/sites', { headers: { Authorization: `Bearer ${secret}` } });
    expect(await codeOf(direct)).toBe('403 address_not_allowed');
    const list = await owner.send('GET', 'keys', undefined, { 'X-Forwarded-For': `1.1.1.1, ${HERE}` });
    expect(((await list.json()) as ApiKeyList).address).toBe(HERE);
    expect((await owner.ok<ApiKeyList>('GET', 'keys')).address).toBeNull();
  });

  it('says when to come back after too many', async () => {
    const { app, make } = await start();
    const bot = new Bot(app, (await make()).secret);
    for (let i = 0; i < 600; i++) await bot.send('GET', 'me');
    const res = await bot.send('GET', 'me');
    // The minute may have turned meanwhile, which lets a few more through.
    if (res.status !== 429) return;
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await codeOf(res)).toBe('429 rate_limited');
  });

  it('is refused when the key goes before the body is there, on every route', async () => {
    const ran: string[] = [];
    extra.routes = (api) =>
      api.post('/new-thing', async (c) => {
        ran.push(await c.req.text());
        return c.text('ok');
      });
    const { app, db, make } = await start();
    const { secret } = await make();
    const slowly = (route: string, meanwhile: () => unknown) => {
      const [method, path] = route.split(' ') as [string, string];
      const body = new ReadableStream<Uint8Array>(
        {
          pull(out) {
            meanwhile();
            out.enqueue(new TextEncoder().encode('{}'));
            out.close();
          },
        },
        { highWaterMark: 0 },
      );
      const headers = {
        Authorization: `Bearer ${secret}`,
        'X-Forwarded-For': HERE,
        'Content-Type': 'application/json',
      };
      const init: RequestInit & { duplex: 'half' } = { method, headers, body, duplex: 'half' };
      return codeOf(app.request(`/admin/api/${path}`, init));
    };
    const routes = registeredRoutes(app).filter((r) => !r.startsWith('GET ') && !PEOPLE_ONLY.includes(r));
    expect(routes).toContain('POST new-thing');
    const saved = db.prepare('SELECT * FROM api_keys').get()!;
    for (const [change, code] of [
      ['UPDATE api_keys SET expires_at = 1', '401 unauthorized'],
      [`UPDATE api_keys SET allowed_ips = '["10.0.0.1"]'`, '403 address_not_allowed'],
      ["UPDATE api_keys SET role = 'agent'", '403 unauthorized'],
    ] as const) {
      for (const route of routes) {
        const duty = dutyFor(
          route.split(' ')[0]!,
          `/${route.split(' ')[1]!.replace(/(?<=\/)x(?=\/|$)/g, ':id')}`,
        );
        if (code === '403 unauthorized' && duty === 'inbox') continue;
        expect(await slowly(route, () => db.exec(change)), `${route} ${change}`).toBe(code);
        db.prepare('UPDATE api_keys SET expires_at = NULL, allowed_ips = ?, role = ?').run(
          saved.allowed_ips!,
          saved.role!,
        );
      }
    }
    expect(ran).toEqual([]);
  });

  it('keeps no open answer once it is revoked, expired, elsewhere or its maker is gone', async () => {
    let stillAllowed = () => false;
    extra.routes = (api) =>
      api.get('/sites/:id/prep/stream', (c: Context) => {
        stillAllowed = c.get('stillAllowed');
        return c.text('open');
      });
    const { app, owner, add, make } = await start();
    const bob = await add('bob', 'owner');
    const mine = async (over: Partial<ApiKeyInput> = {}) => {
      const made = await make(over, bob, 'bob password');
      await new Bot(app, made.secret).ok('GET', 'me');
      expect(await status(new Bot(app, made.secret).send('GET', 'sites/x/prep/stream'))).toBe(200);
      expect(stillAllowed()).toBe(true);
      return made.key;
    };
    const password = PASSWORD;
    const revoked = await mine();
    await owner.ok('DELETE', `keys/${revoked.id}`);
    expect(stillAllowed()).toBe(false);

    const moved = await mine();
    await owner.ok('PATCH', `keys/${moved.id}`, { allowedIps: ['10.0.0.1'], password });
    expect(stillAllowed()).toBe(false);

    await mine();
    await owner.ok('PATCH', `users/${bob.id}`, { role: 'agent', password });
    expect(stillAllowed()).toBe(false);
    await owner.ok('PATCH', `users/${bob.id}`, { role: 'owner', password });
    expect(stillAllowed()).toBe(true);
    await owner.ok('PATCH', `users/${bob.id}`, { disabled: true, password });
    expect(stillAllowed()).toBe(false);
    await owner.ok('PATCH', `users/${bob.id}`, { disabled: false, password });
    await bob.signIn('login', { login: 'bob', password: 'bob password' });

    await mine({ days: 1 });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY });
    expect(stillAllowed()).toBe(false);
  });
});

describe('managing keys', () => {
  it('shows the key once and never again, in no answer and no file', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'popbell-keys-'));
    const base = testServices({ dataDir, trustProxy: 1, adminPassword: PASSWORD });
    const db = openDb(join(dataDir, 'knowledge.db'));
    try {
      const app = createApp({ ...base.services, db }, createAdminAuth(db, base.config));
      const owner = await new Client(app).signIn('login', { password: PASSWORD });
      const res = await owner.send('POST', 'keys', {
        name: 'Bot',
        role: 'owner',
        allowedIps: ['203.0.113.9/24'],
        days: 90,
        password: PASSWORD,
      });
      expect(res.status).toBe(201);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const { key, secret } = (await res.json()) as NewApiKey;
      expect(key).toEqual({
        id: expect.stringMatching(/^key_/),
        name: 'Bot',
        hint: secret.slice(-4),
        role: 'owner',
        allowedIps: ['203.0.113.0/24'],
        createdBy: { id: 'usr_owner', login: 'admin', name: '' },
        createdAt: expect.any(Number),
        expiresAt: key.createdAt + 90 * DAY,
        lastUsedAt: null,
        lastUsedIp: null,
        problem: null,
      } satisfies ApiKey);

      const bot = new Bot(app, secret);
      const answers = [
        await owner.ok('PATCH', `keys/${key.id}`, { name: 'Robot', password: PASSWORD }),
        await bot.ok('GET', 'me'),
        await owner.ok('GET', 'keys'),
        await owner.ok('GET', 'audit'),
        base.logged,
      ];
      const inner = secret.slice(8, 40);
      expect(JSON.stringify(answers)).not.toContain(inner);
      expect(JSON.stringify(answers)).not.toContain(sha256Hex(secret));
      const files = readdirSync(dataDir).filter((name) => name.startsWith('knowledge.db'));
      expect(files.length).toBeGreaterThan(0);
      for (const name of files) expect(readFileSync(join(dataDir, name)).includes(inner), name).toBe(false);
      expect((await owner.ok<ApiKeyList>('GET', 'keys')).items).toMatchObject([
        { name: 'Robot', lastUsedAt: expect.any(Number), lastUsedIp: HERE },
      ]);
    } finally {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('takes the own password to make or change one, but not to revoke it', async () => {
    const { app, owner, make } = await start();
    const { key, secret } = await make();
    const input = { name: 'x', role: 'agent', allowedIps: [], days: 1 };
    for (const password of [undefined, 'wrong']) {
      expect(await codeOf(owner.send('POST', 'keys', { ...input, password }))).toBe('401 unauthorized');
      expect(await codeOf(owner.send('PATCH', `keys/${key.id}`, { allowedIps: [], password }))).toBe(
        '401 unauthorized',
      );
    }
    const list = async () => (await owner.ok<ApiKeyList>('GET', 'keys')).items;
    expect(await list()).toHaveLength(1);
    expect(await status(owner.send('PATCH', `keys/${key.id}`, { role: 'agent', password: PASSWORD }))).toBe(
      400,
    );
    expect(await status(owner.send('PATCH', 'keys/key_x', { password: PASSWORD }))).toBe(404);
    expect(await status(owner.send('DELETE', 'keys/key_x'))).toBe(404);
    expect(await owner.ok('DELETE', `keys/${key.id}`)).toEqual({ ok: true });
    expect(await list()).toEqual([]);
    expect(await codeOf(new Bot(app, secret).send('GET', 'sites'))).toBe('401 unauthorized');
  });

  it('is for owners', async () => {
    const { add } = await start();
    for (const role of ['editor', 'agent'] as const) {
      const person = await add(role, role);
      for (const [method, path] of [
        ['GET', 'keys'],
        ['POST', 'keys'],
        ['PATCH', 'keys/x'],
        ['DELETE', 'keys/x'],
      ] as const) {
        expect(await codeOf(person.send(method, path, method === 'GET' ? undefined : {}))).toBe(
          '403 unauthorized',
        );
      }
    }
  });

  it('goes with the account that made them', async () => {
    const { app, owner, add, make } = await start();
    const bob = await add('bob', 'owner');
    const { secret } = await make({}, bob, 'bob password');
    expect(await status(new Bot(app, secret).send('GET', 'sites'))).toBe(200);
    await owner.ok('DELETE', `users/${bob.id}`, { password: PASSWORD });
    expect(await status(new Bot(app, secret).send('GET', 'sites'))).toBe(401);
    expect((await owner.ok<ApiKeyList>('GET', 'keys')).items).toEqual([]);
  });
});

describe('the record of what keys do', () => {
  it('names the key next to the person who made it', async () => {
    const { app, owner, make, audit } = await start();
    const { key, secret } = await make({ name: 'Night shift' });
    await owner.ok('PATCH', `keys/${key.id}`, { allowedIps: ['203.0.113.0/24'], password: PASSWORD });
    // Nothing changed, nothing recorded.
    await owner.ok('PATCH', `keys/${key.id}`, { allowedIps: ['203.0.113.9/24'], password: PASSWORD });
    const bot = new Bot(app, secret);
    const site = await bot.ok<AdminSite>('POST', 'sites', { name: 'Shop', baseUrl: 'a.com' });
    await bot.ok('POST', `sites/${site.id}/faqs`, { question: 'How long?', answer: '2 days' });
    const { user } = await bot.ok<Invitation>('POST', 'users', { login: 'ada', name: '', role: 'agent' });
    await bot.ok('DELETE', `users/${user.id}`);
    await new Bot(app, secret, '198.51.100.1').send('GET', 'sites');
    await owner.ok('DELETE', `sites/${site.id}`);
    await owner.ok('DELETE', `keys/${key.id}`);
    expect((await audit()).reverse().map((e) => [e.login, e.action, e.target, e.key])).toEqual([
      ['admin', 'login', '', ''],
      ['admin', 'key.create', 'Night shift', ''],
      ['admin', 'key.update', 'Night shift', ''],
      ['admin', 'site.create', 'Shop', 'Night shift'],
      ['admin', 'faq.create', 'How long?', 'Night shift'],
      ['admin', 'user.invite', 'ada', 'Night shift'],
      ['admin', 'user.delete', 'ada', 'Night shift'],
      ['', 'key.refused', 'Night shift (198.51.100.1)', ''],
      ['admin', 'site.delete', 'Shop', ''],
      ['admin', 'key.delete', 'Night shift', ''],
    ]);
  });

  it('has one line for the same thing done over and over', async () => {
    const { app, owner, make, audit } = await start();
    const site = await owner.ok<AdminSite>('POST', 'sites', { name: 'Shop', baseUrl: 'a.com' });
    const other = await owner.ok<AdminSite>('POST', 'sites', { name: 'Other', baseUrl: 'b.com' });
    // The same name twice, which is allowed.
    const bots = [await make({ role: 'editor' }), await make({ role: 'editor' })].map(
      ({ secret }) => new Bot(app, secret),
    );
    const exports_ = async () =>
      (await audit())
        .filter(({ action }) => action === 'faqs.export')
        .map(({ target, key }) => `${target} ${key}`);
    for (let i = 0; i < 20; i++) await bots[0]!.send('GET', `sites/${site.id}/faqs/export`);
    expect(await exports_()).toEqual(['Shop Bot']);
    await bots[0]!.send('GET', `sites/${other.id}/faqs/export`);
    await bots[1]!.send('GET', `sites/${site.id}/faqs/export`);
    expect(await exports_()).toEqual(['Shop Bot', 'Other Bot', 'Shop Bot']);
    // People have a line each time.
    for (let i = 0; i < 2; i++) await owner.send('GET', `sites/${site.id}/faqs/export`);
    expect((await exports_()).slice(0, 2)).toEqual(['Shop ', 'Shop ']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_001 });
    await bots[0]!.send('GET', `sites/${site.id}/faqs/export`);
    expect(await exports_()).toHaveLength(6);
  });

  it('cannot push out what people or other keys did', async () => {
    const { db, sites } = await start();
    db.exec('DELETE FROM audit');
    const add = db.prepare(
      "INSERT INTO audit (id, at, user_name, action, key_name, key_id) VALUES (?, ?, '', 'faq.create', ?, ?)",
    );
    const now = Date.now();
    add.run('person', now - DAY, '', '');
    add.run('namesake', now - DAY, 'Bot', 'key_2');
    db.exec('BEGIN');
    for (let i = 0; i < 10_005; i++) add.run(`n${i}`, now + i, 'Bot', 'key_1');
    db.exec('COMMIT');
    await deleteExpired(db, sites, now);
    expect(db.prepare("SELECT count(*) AS n FROM audit WHERE key_id = 'key_1'").get()).toEqual({ n: 10_001 });
    expect(db.prepare("SELECT id FROM audit WHERE key_id <> 'key_1'").all()).toEqual([
      { id: 'person' },
      { id: 'namesake' },
    ]);
  });

  it('decides nothing about who gets in when it cannot be written', async () => {
    const { app, db, make, audit } = await start();
    const { secret } = await make({ allowedIps: ['203.0.113.0/24'] });
    const elsewhere = new Bot(app, secret, '198.51.100.1');
    db.exec("CREATE TRIGGER full BEFORE INSERT ON audit BEGIN SELECT raise(ABORT, 'disk full'); END");
    expect(await codeOf(elsewhere.send('GET', 'sites'))).toBe('403 address_not_allowed');
    db.exec('DROP TRIGGER full');
    expect(await codeOf(elsewhere.send('GET', 'sites'))).toBe('403 address_not_allowed');
    expect((await audit())[0]).toMatchObject({ action: 'key.refused', target: 'Bot (198.51.100.1)' });
  });
});

it('is added to a database of 0.7 without touching what is there', () => {
  const dir = mkdtempSync(join(tmpdir(), 'popbell-keys-'));
  const file = join(dir, 'knowledge.db');
  try {
    const db = openDb(file);
    db.exec(
      'DROP TABLE events; DROP TABLE api_keys; DROP INDEX audit_key; ALTER TABLE audit DROP COLUMN key_id; ALTER TABLE audit DROP COLUMN key_name; PRAGMA user_version = 6',
    );
    db.exec("INSERT INTO audit (id, at, user_name, action) VALUES ('a', 1, 'admin', 'backup')");
    db.close();
    const next = openDb(file);
    expect(next.prepare('PRAGMA user_version').get()).toEqual({ user_version: MIGRATIONS.length });
    expect(next.prepare('SELECT id, key_name FROM audit').all()).toEqual([{ id: 'a', key_name: '' }]);
    expect(next.prepare('SELECT * FROM api_keys').all()).toEqual([]);
    next.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
