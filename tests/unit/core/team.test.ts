import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import type { Config } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { MIGRATIONS } from '../../../src/server/db/schema.ts';
import { deleteExpired } from '../../../src/server/maintenance.ts';
import type { AdminEnv } from '../../../src/server/routes/admin-input.ts';
import { dutyFor } from '../../../src/server/routes/permissions.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import { sha256Hex } from '../../../src/server/security/crypto.ts';
import { hashPassword } from '../../../src/server/security/password.ts';
import {
  type AdminMe,
  type AdminSite,
  type AdminUser,
  type AuditEntry,
  DUTIES,
  type Invitation,
  type Page,
  type Role,
} from '../../../src/shared/api.ts';
import { Client, registeredRoutes, status } from './client.ts';
import { testServices } from './helpers.ts';

/** Routes that a test adds to the API, in front of the real ones: other parts of the server bring such routes. */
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
/** Runs while the server compares a password, which takes a while. */
const slow = vi.hoisted(() => ({ meanwhile: null as (() => unknown) | null }));
vi.mock(import('../../../src/server/security/password.ts'), async (original) => {
  const real = await original();
  return {
    ...real,
    checkPassword: async (...input) => {
      const isRight = await real.checkPassword(...input);
      await slow.meanwhile?.();
      return isRight;
    },
  };
});
afterEach(() => {
  extra.routes = null;
  slow.meanwhile = null;
});

const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;

/** A server with one owner, signed in. */
async function start(over: Partial<Config> = {}) {
  const s = testServices({ trustProxy: 1, ...over });
  const auth = createAdminAuth(s.db, s.config);
  const app = createApp(s.services, auth);
  const owner = new Client(app);
  if (auth.setupToken) await owner.signIn('setup', { token: auth.setupToken, password: PASSWORD });
  else await owner.signIn('login', { password: PASSWORD });

  const invite = (login: string, role: Role) =>
    owner.ok<Invitation>('POST', 'users', { login, name: login, role, password: PASSWORD });
  /** Invites someone and lets them join. The password is "<login> password". */
  const add = async (login: string, role: Role) => {
    const { code, user } = await invite(login, role);
    const client = await new Client(app).signIn('join', { code, password: `${login} password` });
    return Object.assign(client, { id: user.id });
  };
  const actions = async () =>
    (await owner.ok<Page<AuditEntry>>('GET', 'audit?limit=200')).items.map((entry) => entry.action);
  return { ...s, auth, app, owner, invite, add, actions };
}

const login = (app: Hono, body: object, ip = '9.9.9.9', client = new Client(app)) =>
  client.send('POST', 'login', body, { 'X-Forwarded-For': ip });

/** These work without a session. */
const OPEN = ['GET me', 'POST setup', 'POST login', 'POST invitation', 'POST join'];

describe('roles', () => {
  it('has a deliberate entry for every route', async () => {
    const { app } = await start();
    const missing = registeredRoutes(app).filter((route) => {
      const [method, path] = route.split(' ') as [string, string];
      return !OPEN.includes(route) && !dutyFor(method, `/${path.replace(/(?<=\/)x(?=\/|$)/g, ':id')}`);
    });
    expect(missing).toEqual([]);
  });

  it('gives each duty to the routes it is meant for', () => {
    const expected = {
      any: ['POST /logout', 'POST /password', 'PATCH /me'],
      inbox: [
        'GET /sites',
        'GET /sites/:id',
        'GET /sites/:id/overview',
        'GET /sites/:id/conversations',
        'GET /conversations/:id',
        'PATCH /conversations/:id',
        'POST /conversations/:id/claim',
        'POST /conversations/:id/draft',
        'GET /sites/:id/contacts',
        'DELETE /contacts/:id',
        'GET /live',
        'GET /live/stream',
        'GET /system',
      ],
      knowledge: [
        'GET /sites/:id/documents',
        'POST /sites/:id/files',
        'DELETE /documents/:id',
        'POST /sites/:id/crawl',
        'PATCH /faqs/:id',
        'POST /gaps/:id/answer',
        'GET /sites/:id/prep',
        'POST /sites/:id/prep/sources',
        'POST /prep/items/:id/settle',
        'DELETE /conversations/:id',
        'GET /sites/:id/conversations/export',
        'GET /sites/:id/contacts/export',
      ],
      manage: ['POST /sites', 'DELETE /sites/:id', 'PUT /llm', 'GET /users', 'GET /audit', 'GET /backup'],
    };
    for (const [duty, routes] of Object.entries(expected)) {
      for (const route of routes) {
        const [method, path] = route.split(' ') as [string, string];
        expect(dutyFor(method, path), route).toBe(duty);
      }
    }
    expect(dutyFor('GET', '/liveliness')).toBeNull();
    expect(dutyFor('PUT', '/sites/:id')).toBeNull();
  });

  it('holds every role to it on every route', async () => {
    const { app, owner, add } = await start();
    const clients = { owner, editor: await add('eve', 'editor'), agent: await add('ada', 'agent') };
    const routes = registeredRoutes(app).filter((route) => !OPEN.includes(route) && route !== 'POST logout');
    for (const [role, client] of Object.entries(clients) as [Role, Client][]) {
      for (const route of [...routes, 'POST logout']) {
        const [method, path] = route.split(' ') as [string, string];
        const duty = dutyFor(method, `/${path.replace(/(?<=\/)x(?=\/|$)/g, ':id')}`)!;
        const code = await status(client.send(method, path, method === 'GET' ? undefined : {}));
        const allowed = duty === 'any' || DUTIES[role].includes(duty);
        if (allowed) expect([401, 403], `${role}: ${route}`).not.toContain(code);
        else expect(code, `${role}: ${route}`).toBe(403);
      }
      expect(await status(client.send('GET', 'sites'))).toBe(401);
    }
  });

  it('keeps routes that nobody thought about for owners', async () => {
    extra.routes = (api) => {
      api.get('/new-thing', (c) => c.text('ok'));
      api.all('/other-thing', (c) => c.text('ok'));
    };
    const { owner, add } = await start();
    const editor = await add('eve', 'editor');
    for (const path of ['new-thing', 'other-thing']) {
      expect(await status(owner.send('GET', path))).toBe(200);
      expect(await status(editor.send('GET', path))).toBe(403);
      expect(await status(editor.send('HEAD', path))).toBe(403);
    }
    expect(await status(owner.send('GET', 'nothing'))).toBe(404);
    expect(await status(editor.send('GET', 'nothing'))).toBe(404);
    // Written differently, it is still the same route.
    expect(await status(editor.send('GET', '%75sers'))).toBe(403);
    expect(await status(editor.send('GET', 'sites/../users'))).toBe(403);
  });

  it('lets editors switch automatic preparing and nothing else of a website', async () => {
    const { sites, add } = await start();
    const { id } = sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const editor = await add('eve', 'editor');
    const agent = await add('ada', 'agent');
    const off = { settings: { behavior: { autoPrep: false } } };
    expect(await editor.ok<AdminSite>('PATCH', `sites/${id}`, off)).toMatchObject(off);
    expect(
      await status(editor.send('PATCH', `sites/${id}`, { settings: { behavior: { autoPrep: 'x' } } })),
    ).toBe(400);
    for (const body of [
      {},
      { ...off, name: 'B' },
      { settings: { ...off.settings, privacy: { redactPii: false } } },
      { settings: { behavior: { autoPrep: true, webhookUrl: 'https://evil.test' } } },
      { settings: { behavior: { autoLearn: false } } },
      { settings: { behavior: 'autoPrep' } },
    ]) {
      expect(await status(editor.send('PATCH', `sites/${id}`, body)), JSON.stringify(body)).toBe(403);
    }
    expect(await status(agent.send('PATCH', `sites/${id}`, off))).toBe(403);
    expect(sites.get(id)).toMatchObject({
      name: 'A',
      settings: { behavior: { autoLearn: true, webhookUrl: '' } },
    });
  });

  it('shows the webhook address to owners only', async () => {
    const { sites, owner, add } = await start();
    const webhookUrl = 'https://hooks.test/secret-token';
    const { id } = sites.create({
      name: 'A',
      baseUrl: 'https://a.com',
      settings: { behavior: { webhookUrl } },
    });
    const editor = await add('eve', 'editor');
    const off = { settings: { behavior: { autoPrep: false } } };
    for (const answer of [
      await editor.ok('GET', 'sites'),
      await editor.ok('GET', `sites/${id}`),
      await editor.ok('PATCH', `sites/${id}`, off),
      await (await add('ada', 'agent')).ok('GET', 'sites'),
    ]) {
      expect(JSON.stringify(answer)).not.toContain('secret-token');
    }
    expect(JSON.stringify(await owner.ok('GET', 'sites'))).toContain('secret-token');
  });
});

describe('a session', () => {
  it('follows changes of the role and the account at once, also while a response is open', async () => {
    let stillAllowed = () => false;
    extra.routes = (api) =>
      api.get('/sites/:id/prep/stream', (c: Context) => {
        stillAllowed = c.get('stillAllowed');
        return c.text('open');
      });
    const { app, owner, add } = await start();
    const eve = await add('eve', 'editor');
    await eve.send('GET', 'sites/x/prep/stream');
    expect(stillAllowed()).toBe(true);

    await owner.ok('PATCH', `users/${eve.id}`, { role: 'agent' });
    expect(stillAllowed()).toBe(false);
    expect(await status(eve.send('GET', 'sites/x/faqs'))).toBe(403);
    expect(await eve.ok('GET', 'me')).toMatchObject({ user: { role: 'agent' } });

    await owner.ok('PATCH', `users/${eve.id}`, { role: 'editor' });
    expect(stillAllowed()).toBe(true);
    await owner.ok('PATCH', `users/${eve.id}`, { disabled: true });
    expect(stillAllowed()).toBe(false);
    expect(await status(eve.send('GET', 'sites'))).toBe(401);
    // Enabling brings back the account, not the old session.
    await owner.ok('PATCH', `users/${eve.id}`, { disabled: false });
    expect(await status(eve.send('GET', 'sites'))).toBe(401);
    await eve.signIn('login', { login: 'eve', password: 'eve password' });
    await owner.ok('DELETE', `users/${eve.id}`);
    expect(await status(eve.send('GET', 'sites'))).toBe(401);
    expect(await status(login(app, { login: 'eve', password: 'eve password' }))).toBe(401);
  });

  it('is never one that somebody else has chosen', async () => {
    const { app, add } = await start();
    const eve = await add('eve', 'editor');
    const victim = new Client(app);
    victim.cookies.set('popbell_admin', 'planted');
    await victim.signIn('login', { login: 'admin', password: PASSWORD });
    expect(victim.cookies.get('popbell_admin')).not.toBe('planted');
    victim.cookies.set('popbell_admin', 'planted');
    expect(await status(victim.send('GET', 'sites'))).toBe(401);

    // Signing in over the session of someone else ends that one.
    const shared = new Client(app);
    shared.cookies.set('popbell_admin', eve.cookies.get('popbell_admin')!);
    await shared.signIn('login', { login: 'admin', password: PASSWORD });
    expect(await shared.ok<AdminMe>('GET', 'me')).toMatchObject({ user: { login: 'admin' } });
    expect(await status(eve.send('GET', 'sites'))).toBe(401);
  });
});

describe('a change that takes its time', () => {
  /** Sends a request whose body arrives only after something else has happened. */
  const slowly = (client: Client, route: string, meanwhile: () => unknown, body: object = {}) => {
    const [method, path] = route.split(' ') as [string, string];
    const stream = new ReadableStream<Uint8Array>(
      {
        async pull(out) {
          await meanwhile();
          out.enqueue(new TextEncoder().encode(JSON.stringify(body)));
          out.close();
        },
      },
      { highWaterMark: 0 },
    );
    const headers = {
      Cookie: client.cookie,
      'X-Popbell-CSRF': client.csrf,
      'Content-Type': 'application/json',
    };
    const init: RequestInit & { duplex: 'half' } = { method, headers, body: stream, duplex: 'half' };
    return status(client.app.request(`/admin/api/${path}`, init));
  };

  it('is refused on every route when the account is switched off before the body is there', async () => {
    const ran: string[] = [];
    // A route that somebody adds later and that checks nothing by itself.
    extra.routes = (api) =>
      api.post('/new-thing', async (c) => {
        ran.push(await c.req.text());
        return c.text('ok');
      });
    const { app, db, owner } = await start();
    const routes = registeredRoutes(app).filter(
      (route) => !route.startsWith('GET ') && !OPEN.includes(route),
    );
    expect(routes).toContain('POST new-thing');
    let held = 0;
    for (const route of routes) {
      const code = await slowly(owner, route, () => {
        held++;
        db.exec('UPDATE users SET disabled = 1');
      });
      db.exec('UPDATE users SET disabled = 0');
      expect(code, route).toBe(401);
    }
    expect(held).toBe(routes.length);
    expect(ran).toEqual([]);
    expect(await slowly(owner, 'POST new-thing', () => {})).toBe(200);
  });

  it('is measured by the role at the end, not at the beginning', async () => {
    const { sites, owner, add, auth } = await start();
    const { id } = sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const [bob, eve] = [await add('bob', 'owner'), await add('eve', 'editor')];
    const demote = (user: { id: string }, role: Role) => () =>
      owner.ok('PATCH', `users/${user.id}`, { role, password: PASSWORD });
    const newOwner = { login: 'new', name: '', role: 'owner', password: 'bob password' };
    expect(await slowly(bob, 'POST users', demote(bob, 'agent'), newOwner)).toBe(403);

    const autoPrep = (value: boolean) => ({ settings: { behavior: { autoPrep: value } } });
    const route = `PATCH sites/${id}`;
    expect(await slowly(eve, route, () => {}, autoPrep(false))).toBe(200);
    expect(await slowly(eve, route, demote(eve, 'agent'), autoPrep(true))).toBe(403);
    expect(sites.get(id)!.settings.behavior.autoPrep).toBe(false);
    expect(auth.accounts.list().map(({ login }) => login)).toEqual(['admin', 'bob', 'eve']);
  });

  it('is refused when the role or the account goes while the own password is compared', async () => {
    const { db, add, auth } = await start();
    const bob = await add('bob', 'owner');
    const newOwner = { login: 'new', name: '', role: 'owner', password: 'bob password' };
    const next = { current: 'bob password', next: 'another password' };
    for (const [change, code] of [
      ["role = 'agent'", 403],
      ['disabled = 1', 401],
    ] as const) {
      for (const [path, body] of [
        ['users', newOwner],
        ['password', next],
      ] as const) {
        slow.meanwhile = () => db.prepare(`UPDATE users SET ${change} WHERE id = ?`).run(bob.id);
        expect(await status(bob.send('POST', path, body)), `${path} ${change}`).toBe(code);
        db.prepare("UPDATE users SET role = 'owner', disabled = 0 WHERE id = ?").run(bob.id);
      }
    }
    slow.meanwhile = null;
    expect(auth.accounts.list()).toHaveLength(2);
    expect(await status(bob.send('POST', 'users', newOwner))).toBe(201);
  });
});

describe('signing in with several accounts', () => {
  afterEach(() => vi.useRealTimers());

  it('asks for a name only when the password alone is not enough', async () => {
    const { app, owner, invite } = await start();
    const visitor = new Client(app);
    const state = async () => (await visitor.ok<AdminMe>('GET', 'me')).needsLogin;
    expect(await state()).toBe(false);
    const { code } = await invite('Eve@Example.com', 'editor');
    // Nobody else can sign in yet.
    expect(await state()).toBe(false);
    expect(await status(login(app, { password: PASSWORD }))).toBe(200);

    const eve = await new Client(app).signIn('join', { code, password: 'eve password' });
    expect(await visitor.ok('GET', 'me')).toEqual({
      state: 'login',
      needsLogin: true,
      version: 'test',
      demo: false,
    });
    expect(await status(login(app, { password: PASSWORD }))).toBe(400);
    expect(await status(login(app, { login: 'ADMIN ', password: PASSWORD }))).toBe(200);
    expect(await status(login(app, { login: 'eve@example.com', password: 'eve password' }))).toBe(200);
    expect(await status(login(app, { login: 'eve@example.com', password: PASSWORD }))).toBe(401);

    const { user } = await eve.ok<AdminMe>('GET', 'me');
    await owner.ok('PATCH', `users/${user!.id}`, { disabled: true });
    expect(await state()).toBe(false);
  });

  it('does not tell which names exist', async () => {
    const { app, owner, add, invite } = await start();
    const eve = await add('eve', 'editor');
    await owner.ok('PATCH', `users/${eve.id}`, { disabled: true });
    await add('ada', 'agent');
    await invite('new', 'agent');
    const answers = new Map<string, number>();
    const attempt = async (name: string, password: string, ip: string) => {
      const before = performance.now();
      const res = await login(app, { login: name, password }, ip);
      answers.set(`${res.status} ${await res.text()}`, 1);
      return performance.now() - before;
    };
    const times: Record<string, number[]> = { ada: [], nobody: [] };
    for (let i = 0; i < 7; i++) {
      for (const name of ['ada', 'nobody'])
        times[name]!.push(await attempt(name, 'wrong password', `8.8.${i}.1`));
    }
    await attempt('eve', 'eve password', '8.9.1.1');
    await attempt('new', '', '8.9.1.2');
    expect(answers.size).toBe(1);
    expect([...answers.keys()][0]).toMatch(/^401/);
    const median = (list: number[]) => list.sort((a, b) => a - b)[3]!;
    // Without the slow hash an unknown name would answer about a hundred times faster.
    expect(median(times.nobody!)).toBeGreaterThan(median(times.ada!) / 3);

    // The limit does not tell either.
    const codes = async (name: string, ip: string) => {
      const list = [];
      for (let i = 0; i < 12; i++) list.push(await status(login(app, { login: name, password: 5 }, ip)));
      return list;
    };
    expect(await codes('ada', '8.10.0.1')).toEqual(await codes('nobody', '8.10.0.2'));
  });

  it('does not reset the count when a colleague signs in between guesses', async () => {
    const { app, add } = await start();
    await add('ada', 'agent');
    const guess = (i: number) => status(login(app, { login: 'admin', password: `guess ${i}` }, '7.7.7.7'));
    const codes = [];
    for (let i = 0; i < 14; i++) {
      codes.push(await guess(i));
      if (i % 4 === 3) await login(app, { login: 'ada', password: 'ada password' }, '7.7.7.7');
    }
    expect(codes.filter((code) => code === 401)).toHaveLength(10);
    expect(codes.slice(10)).toEqual([429, 429, 429, 429]);
    // Signing in does not use up what the address may do.
    for (let i = 0; i < 32; i++) {
      const code = await status(login(app, { login: 'ada', password: 'ada password' }, '7.7.7.8'));
      if (code !== 200) expect.fail(`sign-in ${i}: ${code}`);
    }
  }, 60_000);

  it('trusts a browser only for the account that was used there, and strangers lock nobody out', async () => {
    const { app, owner, add } = await start();
    const ada = await add('ada', 'agent');
    await owner.ok('POST', 'logout');
    for (let i = 0; i < 70; i++) await login(app, { login: 'admin', password: 5 }, `7.8.${i}.1`);
    expect(await status(login(app, { login: 'admin', password: PASSWORD }, '7.9.0.1'))).toBe(429);
    expect(await status(login(app, { login: 'admin', password: PASSWORD }, '7.9.0.1', ada))).toBe(429);
    expect(await status(login(app, { login: 'admin', password: PASSWORD }, '7.9.0.1', owner))).toBe(200);
  });

  it('changes only the own password and ends only the own sessions', async () => {
    const { app, owner, add } = await start();
    const ada = await add('ada', 'agent');
    const second = await new Client(app).signIn('login', { login: 'ada', password: 'ada password' });
    const next = 'ada has a new one';
    expect(await status(ada.send('POST', 'password', { current: PASSWORD, next }))).toBe(401);
    await ada.ok('POST', 'password', { current: 'ada password', next });
    expect(await status(second.send('GET', 'sites'))).toBe(401);
    expect(await status(owner.send('GET', 'sites'))).toBe(200);
    expect(await status(login(app, { login: 'ada', password: next }))).toBe(200);
    expect(await status(login(app, { login: 'admin', password: PASSWORD }))).toBe(200);
  });

  it('lets people change their own name and nothing else about themselves', async () => {
    const { add, auth } = await start();
    const ada = await add('ada', 'agent');
    const me = await ada.ok<AdminMe>('PATCH', 'me', { name: ' Ada\n\u202eL. ', role: 'owner', login: 'x' });
    expect(me.user).toEqual({ id: ada.id, login: 'ada', name: 'Ada L.', role: 'agent' });
    expect(me.csrf).toBe(ada.csrf);
    expect(await status(ada.send('PATCH', 'me', { name: 5 }))).toBe(400);
    expect(auth.accounts.get(ada.id)).toMatchObject({ name: 'Ada L.', role: 'agent' });
  });
});

describe('invitations', () => {
  afterEach(() => vi.useRealTimers());

  it('show whom they are for and work once', async () => {
    const { app, db, invite } = await start();
    const { code, user, expiresAt } = await invite('eve', 'editor');
    expect(code).toMatch(/^join_[a-z0-9]{28}$/);
    expect(expiresAt).toBeGreaterThan(Date.now() + 6.9 * DAY);
    expect(user).toMatchObject({ login: 'eve', pending: true, disabled: false, lastLoginAt: null });
    expect(JSON.stringify(db.prepare('SELECT * FROM users').all())).not.toContain(code);

    const client = new Client(app);
    expect(await client.ok('POST', 'invitation', { code })).toEqual({
      login: 'eve',
      name: 'eve',
      role: 'editor',
    });
    expect(await status(client.send('POST', 'join', { code, password: 'short' }))).toBe(400);
    await client.signIn('join', { code, password: 'eve password' });
    expect(await client.ok<AdminMe>('GET', 'me')).toMatchObject({ state: 'ready', user: { login: 'eve' } });
    expect(await status(client.send('POST', 'invitation', { code }))).toBe(404);
    expect(await status(client.send('POST', 'join', { code, password: 'other password' }))).toBe(404);
  });

  it('let only one of two simultaneous uses win', async () => {
    const { app, invite } = await start();
    const { code } = await invite('eve', 'editor');
    const passwords = ['first password', 'second password'];
    const results = await Promise.all(
      passwords.map((password) => status(new Client(app).send('POST', 'join', { code, password }))),
    );
    expect([...results].sort()).toEqual([200, 404]);
    const winner = passwords[results.indexOf(200)];
    const loser = passwords[results.indexOf(404)];
    expect(await status(login(app, { login: 'eve', password: winner }))).toBe(200);
    expect(await status(login(app, { login: 'eve', password: loser }))).toBe(401);
  });

  it('are replaced by a new link, and end after a week or with the account', async () => {
    const { app, owner, invite } = await start();
    const { code: first, user } = await invite('eve', 'editor');
    const again = async () => (await owner.ok<Invitation>('POST', `users/${user.id}/invite`, {})).code;
    const second = await again();
    const known = (code: string) => status(new Client(app).send('POST', 'invitation', { code }));
    expect(await known(first)).toBe(404);
    expect(await known(second)).toBe(200);
    await owner.ok('PATCH', `users/${user.id}`, { disabled: true });
    expect(await known(second)).toBe(404);
    expect(await status(owner.send('POST', `users/${user.id}/invite`, {}))).toBe(409);
    await owner.ok('PATCH', `users/${user.id}`, { disabled: false });
    expect(await known(second)).toBe(404);
    const third = await again();
    vi.useFakeTimers({ now: Date.now() + 7 * DAY + 1000, toFake: ['Date'] });
    expect(await known(third)).toBe(404);
    expect(await status(new Client(app).send('POST', 'join', { code: third, password: PASSWORD }))).toBe(404);
  });

  it('end when the account is made an owner, because making them took no password', async () => {
    const { app, owner, invite } = await start();
    const { code: first, user } = await invite('eve', 'editor');
    await new Client(app).signIn('join', { code: first, password: 'eve password' });
    const { code } = await owner.ok<Invitation>('POST', `users/${user.id}/invite`, {});
    await owner.ok('PATCH', `users/${user.id}`, { role: 'agent' });
    const known = () => status(new Client(app).send('POST', 'invitation', { code }));
    expect(await known()).toBe(200);
    await owner.ok('PATCH', `users/${user.id}`, { role: 'owner', password: PASSWORD });
    expect(await known()).toBe(404);
    expect(await status(new Client(app).send('POST', 'join', { code, password: 'other password' }))).toBe(
      404,
    );
    expect(await status(login(app, { login: 'eve', password: 'eve password' }))).toBe(200);
  });

  it('also give a new password to someone who forgot the old one', async () => {
    const { app, owner, add, actions } = await start();
    const ada = await add('ada', 'agent');
    const { code } = await owner.ok<Invitation>('POST', `users/${ada.id}/invite`, {});
    // Until the link is used, nothing changes.
    expect(await status(ada.send('GET', 'sites'))).toBe(200);
    const fresh = await new Client(app).signIn('join', { code, password: 'a fresh password' });
    expect(await status(fresh.send('GET', 'sites'))).toBe(200);
    expect(await status(ada.send('GET', 'sites'))).toBe(401);
    expect(await status(login(app, { login: 'ada', password: 'ada password' }))).toBe(401);
    expect((await actions()).slice(0, 2)).toEqual(['password.reset', 'user.link']);

    // Whoever changes the password meanwhile makes the link worthless.
    const { code: unused } = await owner.ok<Invitation>('POST', `users/${ada.id}/invite`, {});
    await fresh.ok('POST', 'password', { current: 'a fresh password', next: 'one more password' });
    expect(await status(new Client(app).send('POST', 'invitation', { code: unused }))).toBe(404);
  });

  it('slow down guessing without blocking those who hold a right one', async () => {
    const { app, invite } = await start();
    const { code } = await invite('eve', 'editor');
    const from = { 'X-Forwarded-For': '6.6.6.6' };
    const codes = [];
    for (let i = 0; i < 15; i++) {
      const path = i % 2 ? 'join' : 'invitation';
      const body = { code: [`join_${i}`, null, [code], 'x'.repeat(5000)][i % 4], password: PASSWORD };
      codes.push(await status(new Client(app).send('POST', path, body, from)));
    }
    expect(codes).toEqual([...Array(10).fill(404), ...Array(5).fill(429)]);
    expect(await status(new Client(app).send('POST', 'invitation', { code }, from))).toBe(200);
    // Nor does it touch the sign-in from there.
    expect(await status(login(app, { password: PASSWORD }, '6.6.6.6'))).toBe(200);
  });
});

describe('managing accounts', () => {
  it('lists people with what an owner needs, and no secrets', async () => {
    const { owner, add, invite } = await start();
    await add('ada', 'agent');
    await invite('eve', 'editor');
    const users = await owner.ok<AdminUser[]>('GET', 'users');
    expect(users).toMatchObject([
      { id: 'usr_owner', login: 'admin', role: 'owner', pending: false, lastLoginAt: expect.any(Number) },
      { login: 'ada', role: 'agent', pending: false },
      { login: 'eve', role: 'editor', pending: true, lastLoginAt: null },
    ]);
    expect(Object.keys(users[1]!).sort()).toEqual(
      ['createdAt', 'disabled', 'id', 'lastLoginAt', 'login', 'name', 'pending', 'role'].sort(),
    );
  });

  it('checks what it is given', async () => {
    const { owner, invite } = await start();
    const { user } = await invite('eve', 'editor');
    const good = { login: 'x', name: '', role: 'agent' };
    for (const bad of [
      { login: '' },
      { login: 'a b' },
      { login: '<b>' },
      { login: 'x'.repeat(61) },
      { login: 5 },
      { role: 'admin' },
      { role: undefined },
      { name: 5 },
    ]) {
      expect(await status(owner.send('POST', 'users', { ...good, ...bad })), JSON.stringify(bad)).toBe(400);
    }
    expect(await status(owner.send('POST', 'users', { ...good, login: 'ＥＶＥ' }))).toBe(409);
    expect(await status(owner.send('PATCH', `users/${user.id}`, { login: 'Admin' }))).toBe(409);
    expect(await status(owner.send('PATCH', `users/${user.id}`, { disabled: 1 }))).toBe(400);
    expect(await status(owner.send('PATCH', 'users/usr_nobody', { name: 'x' }))).toBe(404);
    expect(await owner.ok('POST', 'users', { ...good, login: '小王' })).toMatchObject({
      user: { login: '小王' },
    });
  });

  it('asks for the own password again where owners are concerned', async () => {
    const { owner, add, invite } = await start();
    const eve = await add('eve', 'editor');
    const bob = await add('bob', 'owner');
    const tries: [method: string, path: string, body: object][] = [
      ['POST', 'users', { login: 'new', name: '', role: 'owner' }],
      ['PATCH', `users/${eve.id}`, { role: 'owner' }],
      ['PATCH', `users/${bob.id}`, { login: 'bobby' }],
      ['POST', `users/${bob.id}/invite`, {}],
      ['PATCH', `users/${bob.id}`, { disabled: true }],
      ['DELETE', `users/${bob.id}`, {}],
    ];
    for (const [method, path, body] of tries) {
      expect(await status(owner.send(method, path, body)), `${method} ${path}`).toBe(401);
    }
    expect(await status(owner.send('DELETE', `users/${bob.id}`, { password: 'bob password' }))).toBe(401);
    for (const [method, path, body] of tries) {
      const res = await owner.send(method, path, { ...body, password: PASSWORD });
      // A disabled account gets no link, and the order above disables Bob before the end.
      expect(res.ok, `${method} ${path}`).toBe(true);
      expect(await res.text()).not.toContain(PASSWORD);
    }
    // Everybody else is a matter of one click.
    const { user } = await invite('ada', 'agent');
    await owner.ok('DELETE', `users/${user.id}`);
  });

  it('always leaves an owner, and nobody loses the own account by accident', async () => {
    const { owner, add, auth, invite } = await start();
    const id = 'usr_owner';
    await invite('later', 'owner');
    for (const [method, body] of [
      ['PATCH', { role: 'agent' }],
      ['PATCH', { disabled: true }],
      ['DELETE', { password: PASSWORD }],
    ] as const) {
      expect(await status(owner.send(method, `users/${id}`, body)), method).toBe(409);
    }
    const bob = await add('bob', 'owner');
    // Each demotes the other, at the same moment.
    const results = await Promise.all([
      status(owner.send('PATCH', `users/${bob.id}`, { role: 'agent', password: PASSWORD })),
      status(bob.send('PATCH', `users/${id}`, { role: 'agent', password: 'bob password' })),
    ]);
    expect([...results].sort()).toEqual([200, 403]);
    const owners = auth.accounts.list().filter((user) => user.role === 'owner' && !user.pending);
    expect(owners).toHaveLength(1);
  });
});

describe('POPBELL_ADMIN_PASSWORD', () => {
  const NEXT = 'another password entirely';

  it('sets the password of the first owner and ends only those sessions', async () => {
    const { db, config, owner, add, app } = await start({ adminPassword: PASSWORD });
    const ada = await add('ada', 'agent');
    createAdminAuth(db, { ...config, adminPassword: PASSWORD });
    expect(await status(owner.send('GET', 'sites'))).toBe(200);
    createAdminAuth(db, { ...config, adminPassword: NEXT });
    expect(await status(owner.send('GET', 'sites'))).toBe(401);
    expect(await status(ada.send('GET', 'sites'))).toBe(200);
    expect(await status(login(app, { login: 'admin', password: NEXT }))).toBe(200);
  });

  it('protects that account while it is set, and nobody else is bound to it', async () => {
    const { add } = await start({ adminPassword: PASSWORD });
    const bob = await add('bob', 'owner');
    const password = 'bob password';
    for (const [method, path, body] of [
      ['PATCH', 'users/usr_owner', { role: 'agent' }],
      ['PATCH', 'users/usr_owner', { disabled: true }],
      ['DELETE', 'users/usr_owner', {}],
      ['POST', 'users/usr_owner/invite', {}],
    ] as const) {
      expect(await status(bob.send(method, path, { ...body, password })), `${method} ${path}`).toBe(409);
    }
    await bob.ok('POST', 'password', { current: password, next: NEXT });
  });

  it('brings the first owner back, whatever happened to the account', async () => {
    const { db, config, add, app } = await start();
    const bob = await add('bob', 'owner');
    const password = 'bob password';
    const works = async (name: string) =>
      (await status(login(app, { login: name, password: PASSWORD }))) === 200;
    await bob.ok('PATCH', 'users/usr_owner', { disabled: true, role: 'agent', password });
    expect(await works('admin')).toBe(false);
    // The same password as before is still a wish to get in.
    createAdminAuth(db, { ...config, adminPassword: PASSWORD });
    expect(await works('admin')).toBe(true);

    await bob.ok('DELETE', 'users/usr_owner', { password });
    await bob.ok('PATCH', `users/${bob.id}`, { login: 'admin' });
    createAdminAuth(db, { ...config, adminPassword: PASSWORD });
    expect(await works('admin')).toBe(false);
    expect(await works('admin2')).toBe(true);
    expect(await status(login(app, { login: 'admin', password }))).toBe(200);
  });
});

describe('the activity record', () => {
  it('says who did what, without values, keys or visitors’ words', async () => {
    const s = await start();
    const { owner, sites, db } = s;
    await owner.ok('PATCH', 'me', { name: '老板' });
    const site = await owner.ok<AdminSite>('POST', 'sites', { name: '店铺', baseUrl: 'a.com' });
    const settings = { behavior: { webhookUrl: 'https://hooks.test/s3cret' }, limits: { pow: 'always' } };
    await owner.ok('PATCH', `sites/${site.id}`, { settings });
    // Nothing changed, nothing recorded.
    await owner.ok('PATCH', `sites/${site.id}`, { settings });
    await owner.ok('PUT', 'llm', { provider: 'openai', model: 'm', apiKey: 'sk-s3cret' });
    await owner.ok('PUT', 'llm', { provider: 'openai', model: 'm', apiKey: 'sk-s3cret2' });

    const eve = await s.add('eve', 'editor');
    const doc = await eve.ok<{ id: string }>('POST', `sites/${site.id}/documents`, {
      title: '退货政策',
      content: 'x',
    });
    await eve.ok('DELETE', `documents/${doc.id}`);
    const faq = await eve.ok<{ id: string }>('POST', `sites/${site.id}/faqs`, {
      question: '几天发货？',
      answer: 'x',
    });
    await eve.ok('DELETE', `faqs/${faq.id}`);
    await eve.ok('POST', `sites/${site.id}/faqs/import`, { csv: 'Q1,A1\nQ2,A2' });
    await eve.ok('POST', `sites/${site.id}/crawl`, {});
    db.prepare(
      "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('s', ?, '', 'zh', 0, 0)",
    ).run(site.id);
    db.prepare(
      "INSERT INTO contacts (id, site_id, contact, message, created_at) VALUES ('c', ?, 'a@b.c', 's3cret', 0)",
    ).run(site.id);
    await eve.ok('DELETE', 'conversations/s');
    await eve.ok('DELETE', 'contacts/c');
    // Refused and failed requests change nothing.
    await eve.send('DELETE', `sites/${site.id}`);
    await eve.send('DELETE', 'documents/nope');
    await owner.ok('DELETE', `sites/${site.id}`);

    const { items, total } = await owner.ok<Page<AuditEntry>>('GET', 'audit?limit=200');
    expect(total).toBe(items.length);
    expect(items.reverse().map(({ user, action, target }) => [user, action, target])).toEqual([
      ['admin', 'user.update', '老板 (admin)'],
      ['老板', 'site.create', '店铺'],
      ['老板', 'site.update', '店铺: behavior.webhookUrl, limits.pow'],
      ['老板', 'model.update', 'provider, apiKey'],
      ['老板', 'model.update', 'apiKey'],
      ['老板', 'user.invite', 'eve'],
      ['eve', 'user.join', ''],
      ['eve', 'document.create', '退货政策'],
      ['eve', 'document.delete', '退货政策'],
      ['eve', 'faq.create', '几天发货？'],
      ['eve', 'faq.delete', '几天发货？'],
      ['eve', 'faq.import', '店铺: 2'],
      ['eve', 'crawl.start', 'https://a.com'],
      ['eve', 'conversation.delete', '店铺 (s)'],
      ['eve', 'contact.delete', '店铺 (c)'],
      ['老板', 'site.delete', '店铺'],
    ]);
    expect(JSON.stringify(db.prepare('SELECT * FROM audit').all())).not.toContain('s3cret');
    expect(sites.list()).toEqual([]);
    expect(await status(eve.send('GET', 'audit'))).toBe(403);
  });

  it('shows who it was, whatever people call themselves', async () => {
    const { db, owner, add } = await start();
    db.exec(
      "DELETE FROM audit; INSERT INTO audit (id, at, user_name, action) VALUES ('old', 0, 'admin', 'backup')",
    );
    const ada = await add('ada', 'agent');
    await ada.ok('PATCH', 'me', { name: 'admin' });
    await ada.ok('POST', 'password', { current: 'ada password', next: 'ada has a new one' });
    await owner.ok('PATCH', `users/${ada.id}`, { role: 'editor' });
    const { items } = await owner.ok<Page<AuditEntry>>('GET', 'audit');
    expect(items.reverse().map(({ user, login, action, target }) => [user, login, action, target])).toEqual([
      // An entry from before the login was kept.
      ['admin', '', 'backup', ''],
      ['admin', 'admin', 'user.invite', 'ada'],
      ['ada', 'ada', 'user.join', ''],
      ['ada', 'ada', 'user.update', 'admin (ada)'],
      ['admin', 'ada', 'password.change', ''],
      ['admin', 'admin', 'user.role.editor', 'admin (ada)'],
    ]);
  });

  it('records exports and what is decided in the prepared answers, whoever builds those routes', async () => {
    extra.routes = (api) => {
      api.get('/sites/:id/conversations/export', (c) => c.text('a,b'));
      api.post('/prep/items/:id/settle', (c) => c.json({}));
      api.post('/sites/:id/prep/sources', (c) => c.json({}));
    };
    const { owner, sites, db, actions } = await start();
    const { id } = sites.create({ name: '店铺', baseUrl: 'https://a.com' });
    db.prepare(
      `INSERT INTO prep_items (id, site_id, norm, question, status, updated_at)
       VALUES ('p', ?, 'n', '保修多久？', 'missing', 0)`,
    ).run(id);
    await owner.send('GET', `sites/${id}/conversations/export`);
    await owner.send('POST', 'prep/items/p/settle', { option: 0 });
    await owner.send('POST', `sites/${id}/prep/sources`, { origin: 'https://docs.a.com', accept: true });
    expect((await actions()).slice(0, 3)).toEqual(['prep.source', 'prep.decide', 'conversations.export']);
    const targets = db.prepare("SELECT target FROM audit WHERE action <> 'login' ORDER BY rowid").all();
    expect(targets.map((row) => row.target)).toEqual(['店铺', '保修多久？', 'https://docs.a.com']);
  });

  it('repeats no question of a visitor, unless the team has published it', async () => {
    const asked = 'I am Jane Doe, where is my order 4711?';
    extra.routes = (api) => api.post('/prep/items/:id/ignore', (c) => c.json({}));
    const { owner, sites, db } = await start();
    const { id } = sites.create({ name: 'Shop', baseUrl: 'https://a.com' });
    db.prepare("INSERT INTO gaps (id, site_id, norm, question, last_at) VALUES ('g', ?, 'n', ?, 0)").run(
      id,
      asked,
    );
    for (const origin of ['visitor', 'live']) {
      db.prepare(
        `INSERT INTO prep_items (id, site_id, norm, question, status, origin, updated_at)
         VALUES (?1, ?2, ?1, ?3, 'missing', ?1, 0)`,
      ).run(origin, id, asked);
      await owner.ok('POST', `prep/items/${origin}/ignore`, {});
    }
    await owner.ok('PATCH', 'gaps/g', { status: 'ignored' });
    const faq = await owner.ok<{ id: string }>('POST', 'gaps/g/answer', { answer: 'On its way.' });
    await owner.ok('PATCH', `faqs/${faq.id}`, { answer: 'Delivered.' });
    await owner.ok('DELETE', `faqs/${faq.id}`);
    const rows = db.prepare("SELECT action, target FROM audit WHERE action <> 'login' ORDER BY rowid").all();
    expect(rows.map(({ action, target }) => [action, target])).toEqual([
      ['prep.decide', 'Shop (visitor)'],
      ['prep.decide', 'Shop (live)'],
      ['gap.update', 'Shop (g)'],
      ['faq.create', asked],
      ['faq.update', asked],
      ['faq.delete', asked],
    ]);
  });

  it('notes wrong passwords in a row once, however many there are', async () => {
    const { app, add, actions } = await start();
    await add('ada', 'agent');
    const count = async (action: string) => (await actions()).filter((a) => a === action).length;
    for (let i = 0; i < 4; i++) await login(app, { login: 'ada', password: 5 }, `5.5.${i}.1`);
    expect(await count('login.failed')).toBe(0);
    for (let i = 4; i < 30; i++) await login(app, { login: 'ada', password: 5 }, `5.5.${i}.1`);
    expect(await count('login.failed')).toBe(1);
    // Someone may type the password into the field for the name.
    for (let i = 0; i < 6; i++) await login(app, { login: 'my-secret-password', password: 5 }, `5.6.${i}.1`);
    expect(await count('login.failed')).toBe(2);
    await login(app, { login: 'ada', password: 'ada password' });
    expect(await count('login')).toBe(1);
  });

  it('is kept for 180 days and has an upper limit', async () => {
    const { db, sites } = await start();
    db.exec('DELETE FROM audit');
    const add = db.prepare("INSERT INTO audit (id, at, user_name, action) VALUES (?, ?, '', 'login')");
    const now = Date.now();
    add.run('old', now - 181 * DAY);
    add.run('recent', now - 179 * DAY);
    await deleteExpired(db, sites, now);
    expect(db.prepare('SELECT id FROM audit').all()).toEqual([{ id: 'recent' }]);
    db.exec('BEGIN');
    for (let i = 0; i <= 50_000; i++) add.run(`n${i}`, now + i);
    db.exec('COMMIT');
    await deleteExpired(db, sites, now);
    expect(db.prepare('SELECT count(*) AS n, min(at) AS at FROM audit').get()).toEqual({
      n: 50_001,
      at: now,
    });
  });
});

describe('upgrading from 0.1.0', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps the password as the first owner’s and ends old sessions', async () => {
    dir = mkdtempSync(join(tmpdir(), 'popbell-upgrade-'));
    const file = join(dir, 'knowledge.db');
    const old = new DatabaseSync(file);
    for (const migration of MIGRATIONS.slice(0, 2)) old.exec(migration);
    old.exec('PRAGMA user_version = 2');
    old.prepare("INSERT INTO kv (key, value) VALUES ('admin.password', ?)").run(await hashPassword(PASSWORD));
    old
      .prepare('INSERT INTO admin_sessions (id_hash, csrf, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256Hex('old-cookie'), 'old-csrf', Date.now(), Date.now() + DAY);
    old
      .prepare(
        "INSERT INTO sites (id, name, base_url, allowed_origins, settings, created_at) VALUES ('site_1', 'Shop', 'https://a.com', '[]', '{}', 0)",
      )
      .run();
    old.close();

    const s = testServices();
    const db = openDb(file);
    try {
      expect(db.prepare("SELECT count(*) AS n FROM kv WHERE key = 'admin.password'").get()).toEqual({ n: 0 });
      const auth = createAdminAuth(db, s.config);
      expect(auth.setupToken).toBeNull();
      expect(auth.verify('old-cookie')).toBeNull();
      const session = await auth.login({ login: undefined, password: PASSWORD, ip: 'x' });
      expect(session.user).toEqual({ id: 'usr_owner', login: 'admin', name: '', role: 'owner' });
      expect(auth.verify(session.cookie)).toMatchObject({ user: { role: 'owner' } });
      expect(db.prepare('SELECT name FROM sites').all()).toEqual([{ name: 'Shop' }]);
    } finally {
      db.close();
    }
  }, 20_000);
});
