import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import type { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import type { Config } from '../../../src/server/contracts.ts';
import { deleteExpired } from '../../../src/server/maintenance.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import type {
  AdminDocument,
  AdminDocumentDetail,
  AdminSite,
  AdminSystem,
  ChatMessage,
  PrepMap,
} from '../../../src/shared/api.ts';
import { Client, registeredRoutes, status } from './client.ts';
import { testServices } from './helpers.ts';

const PASSWORD = 'correct horse battery';

function start(over: Partial<Config> = {}) {
  const s = testServices(over);
  const auth = createAdminAuth(s.db, s.config);
  return { ...s, auth, app: createApp(s.services, auth) };
}

async function signedIn(over: Partial<Config> = {}) {
  const s = start({ adminPassword: PASSWORD, ...over });
  const client = await new Client(s.app).signIn('login', { password: PASSWORD });
  return { ...s, client };
}

/** These work without a session. */
const OPEN = ['GET me', 'POST setup', 'POST login', 'POST invitation', 'POST join'];
/** Every other registered route, and one that does not exist. */
const PROTECTED = [...registeredRoutes(start().app), 'GET no-such-route']
  .filter((route) => !OPEN.includes(route))
  .map((route) => route.split(' ') as [string, string]);

describe('access', () => {
  it('finds the routes', () => {
    expect(PROTECTED.length).toBeGreaterThan(40);
    expect(PROTECTED).toContainEqual(['DELETE', 'sites/x']);
  });

  it('needs a session on every other route', async () => {
    const { app } = start();
    const client = new Client(app);
    for (const [method, path] of PROTECTED) {
      const body = method === 'GET' ? undefined : {};
      client.cookies.clear();
      client.csrf = '';
      expect(await status(client.send(method, path, body)), path).toBe(401);
      client.cookies.set('popbell_admin', 'forged');
      client.csrf = 'forged';
      expect(await status(client.send(method, path, body)), path).toBe(401);
    }
  });

  it('needs the CSRF token for every change', async () => {
    const { client } = await signedIn();
    for (const [method, path] of PROTECTED.filter(([method]) => method !== 'GET')) {
      for (const csrf of ['', 'wrong']) {
        client.csrf = csrf;
        expect(await status(client.send(method, path, {})), path).toBe(403);
      }
    }
  });

  it('refuses requests that a browser marks as coming from elsewhere', async () => {
    const { client } = await signedIn();
    const from = (site: string) => status(client.send('GET', 'sites', undefined, { 'Sec-Fetch-Site': site }));
    expect(await from('cross-site')).toBe(403);
    expect(await from('same-site')).toBe(403);
    expect(await from('same-origin')).toBe(200);
  });

  it('refuses a login that a plain HTML form could send', async () => {
    const { app } = start({ adminPassword: PASSWORD });
    const res = await app.request('/admin/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

describe('request size', () => {
  /** An endless-looking body without a declared length. Tells how much of it the server took. */
  function upload(app: Hono, path: string, bytes: number, headers: Record<string, string> = {}) {
    const chunk = new Uint8Array(16 * 1024).fill(0x20);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= bytes) return controller.close();
        sent += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const init = {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'Content-Type': 'application/json', ...headers },
    };
    return Promise.resolve(app.request(path, init as RequestInit)).then((res) => ({
      status: res.status,
      sent,
    }));
  }
  const MB = 2 ** 20;

  it.each(['login', 'setup', '%6Cogin'])('stops reading /%s after 16 KB', async (path) => {
    const { app } = start();
    const result = await upload(app, `/admin/api/${path}`, 100 * MB);
    expect(result.status).toBe(413);
    expect(result.sent).toBeLessThan(200 * 1024);
    const declared = await app.request(`/admin/api/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '16385' },
      body: '{}',
    });
    expect(declared.status).toBe(413);
  });

  it('gives each route room for its purpose and not more', async () => {
    const { app, client, sites } = await signedIn();
    const site = sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const headers = { Cookie: client.cookie, 'X-Popbell-CSRF': client.csrf };
    const limits = { sites: 2, [`sites/${site.id}/documents`]: 2, [`sites/${site.id}/faqs/import`]: 5 };
    for (const [path, limit] of Object.entries(limits)) {
      const over = await upload(app, `/admin/api/${path}`, 50 * MB, headers);
      expect(over.status, path).toBe(413);
      expect(over.sent, path).toBeLessThan((limit + 1) * MB);
      // Blank space is no JSON, but it was read to the end.
      expect((await upload(app, `/admin/api/${path}`, (limit - 0.5) * MB, headers)).status, path).toBe(400);
    }
  });

  it('reads nothing of an upload without a session', async () => {
    const result = await upload(start().app, '/admin/api/sites/x/files', 9 * MB);
    expect(result.status).toBe(401);
    expect(result.sent).toBeLessThan(200 * 1024);
  });

  it('limits a route that nobody thought about', async () => {
    const { app } = start();
    app.post('/future', async (c) => c.text(await c.req.text()));
    const result = await upload(app, '/future', 50 * MB);
    expect(result.status).toBe(413);
    expect(result.sent).toBeLessThan(200 * 1024);
  });
});

describe('own origin', () => {
  const boot = (app: Hono, siteId: string, host: string, origin: string) =>
    app.request('/v1/boot', {
      method: 'POST',
      headers: { Host: host, Origin: origin, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ site: siteId, page: {}, lang: 'zh' }),
    });

  it.each([
    ['', '127.0.0.1:8787', 'http://127.0.0.1:8787', true],
    ['', 'localhost:8787', 'http://localhost:8787', true],
    ['', 'localhost:8787', 'http://evil.test', false],
    ['https://popbell.example.com', 'popbell.example.com', 'https://popbell.example.com', true],
    ['https://popbell.example.com', 'evil.test', 'http://evil.test', false],
    ['https://popbell.example.com', 'evil.test', 'https://evil.test', false],
  ])('with POPBELL_PUBLIC_URL "%s", host %s and origin %s: %s', async (publicUrl, host, origin, allowed) => {
    const s = start({ publicUrl });
    s.services.chat.suggest = () => [];
    const site = s.sites.create({ name: 'A', baseUrl: 'https://a.com' });
    expect((await boot(s.app, site.id, host, origin)).status).toBe(allowed ? 200 : 403);
  });
});

describe('first run', () => {
  it('needs the token from the server log, works once, then signs in', async () => {
    const { app, auth } = start();
    const client = new Client(app);
    const token = auth.setupToken!;
    expect(token).toMatch(/^setup_/);
    expect(await client.ok('GET', 'me')).toMatchObject({ state: 'setup' });
    expect(await status(client.send('POST', 'login', { password: PASSWORD }))).toBe(409);
    for (const wrong of ['', 'setup_', `${token}x`, null, [token]]) {
      expect(await status(client.send('POST', 'setup', { token: wrong, password: PASSWORD }))).toBe(401);
    }
    expect(await status(client.send('POST', 'setup', { token, password: 'short' }))).toBe(400);

    await client.signIn('setup', { token, password: PASSWORD });
    expect(await client.ok('GET', 'me')).toMatchObject({ state: 'ready', csrf: client.csrf });
    expect(auth.setupToken).toBeNull();
    const second = new Client(app);
    expect(await second.ok('GET', 'me')).toMatchObject({ state: 'login' });
    expect(await status(second.send('POST', 'setup', { token, password: 'another password' }))).toBe(409);
    await second.signIn('login', { password: PASSWORD });
  });

  it('lets only one of two simultaneous setups win', async () => {
    const { app, auth } = start();
    const token = auth.setupToken!;
    const results = await Promise.all(
      ['first password', 'second password'].map((password) =>
        status(new Client(app).send('POST', 'setup', { token, password })),
      ),
    );
    expect(results.sort()).toEqual([200, 409]);
  });

  it('is skipped with POPBELL_ADMIN_PASSWORD, and a new value there ends old sessions', () => {
    const { db, config } = testServices();
    const before = createAdminAuth(db, { ...config, adminPassword: PASSWORD });
    expect(before.setupToken).toBeNull();
    db.prepare("INSERT INTO admin_sessions VALUES ('x', 'usr_owner', 'y', 0, 9e15)").run();
    createAdminAuth(db, { ...config, adminPassword: PASSWORD });
    expect(db.prepare('SELECT count(*) AS n FROM admin_sessions').get()).toEqual({ n: 1 });
    createAdminAuth(db, { ...config, adminPassword: `${PASSWORD}2` });
    expect(db.prepare('SELECT count(*) AS n FROM admin_sessions').get()).toEqual({ n: 0 });
  });
});

describe('sign-in', () => {
  afterEach(() => vi.useRealTimers());

  it('slows down guessing, also when all guesses arrive at once', async () => {
    const { app } = start({ adminPassword: PASSWORD });
    const guesses = Array.from({ length: 25 }, (_, i) =>
      new Client(app).send('POST', 'login', { password: `wrong password ${i}` }),
    );
    const results = await Promise.all(guesses);
    expect(results.filter((res) => res.status === 401)).toHaveLength(10);
    const limited = results.find((res) => res.status === 429)!;
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Even the right password waits.
    expect(await status(new Client(app).send('POST', 'login', { password: PASSWORD }))).toBe(429);
  });

  const flood = async (app: Hono, ip = (i: number) => `7.7.${i}.1`) => {
    const codes: number[] = [];
    for (let i = 0; i < 100; i++) {
      const headers = { 'X-Forwarded-For': ip(i) };
      codes.push(await status(new Client(app).send('POST', 'login', { password: 5 }, headers)));
    }
    return codes.filter((code) => code === 401).length;
  };

  it('lets the operator in while strangers flood the login, from a browser that signed in before', async () => {
    const { app, client } = await signedIn({ trustProxy: 1 });
    await client.ok('POST', 'logout');
    expect(await flood(app)).toBeLessThanOrEqual(60);
    expect(await status(new Client(app).send('POST', 'login', { password: PASSWORD }))).toBe(429);
    await client.signIn('login', { password: PASSWORD });

    // The cookie gives ten guesses of its own, not free ones.
    const results = [];
    for (let i = 0; i < 12; i++) results.push(await status(client.send('POST', 'login', { password: 'no' })));
    expect(results.filter((code) => code === 401)).toHaveLength(10);
    expect(results.at(-1)).toBe(429);
  });

  it('does not take a forged, foreign or outdated browser cookie', async () => {
    const { app, auth, db, config } = start({ trustProxy: 1 });
    const client = await new Client(app).signIn('setup', { token: auth.setupToken, password: PASSWORD });
    const old = client.cookies.get('popbell_browser')!;
    const next = 'a much better password';
    await client.ok('POST', 'password', { current: PASSWORD, next });
    const fresh = client.cookies.get('popbell_browser')!;
    expect(fresh).not.toBe(old);
    const [id, expiry, signature] = fresh.split('.');
    const foreign = createAdminAuth(db, { ...config, secret: new Uint8Array(32).fill(9) });
    const { browser } = await foreign.login({ login: '', password: next, ip: 'x' });

    await flood(app);
    const attempt = (value: string) => {
      const visitor = new Client(app);
      visitor.cookies.set('popbell_browser', value);
      return status(visitor.send('POST', 'login', { password: next }));
    };
    const forged = [
      old,
      browser.value,
      `browser_x.${expiry}.${signature}`,
      `${id}.zzzzzzzzz.${signature}`,
      '.',
      'x',
    ];
    for (const value of [...forged, 'x'.repeat(5000)]) expect(await attempt(value), value).toBe(429);
    expect(await attempt(fresh)).toBe(200);
  });

  it('counts guesses from one IPv6 /48 together', async () => {
    const { app } = start({ adminPassword: PASSWORD, trustProxy: 1 });
    expect(await flood(app, (i) => `2a01:4f8:1:${i.toString(16)}::1`)).toBe(30);
  });

  it('does not let strangers block the first setup', async () => {
    const { app, auth } = start();
    for (let i = 0; i < 80; i++)
      await new Client(app).send('POST', 'setup', { token: 'x', password: PASSWORD });
    await new Client(app).signIn('setup', { token: auth.setupToken, password: PASSWORD });
  });

  it('stores no usable session secret and sets a strict cookie, Secure behind https', async () => {
    const { app, db } = start({ adminPassword: PASSWORD, trustProxy: 1 });
    const login = (headers: Record<string, string>) =>
      new Client(app).send('POST', 'login', { password: PASSWORD }, headers);
    const plain = (await login({})).headers.getSetCookie()[0]!;
    expect(plain).toMatch(/HttpOnly/);
    expect(plain).toMatch(/SameSite=Strict/);
    expect(plain).toMatch(/Path=\/admin/);
    expect(plain).not.toMatch(/Secure/);
    expect((await login({ 'X-Forwarded-Proto': 'https' })).headers.get('set-cookie')).toMatch(/Secure/);
    const cookie = plain.match(/popbell_admin=([^;]+)/)![1]!;
    expect(JSON.stringify(db.prepare('SELECT * FROM admin_sessions').all())).not.toContain(cookie);
  });

  it('ends a session on logout and after a week', async () => {
    const { client, app } = await signedIn();
    const other = new Client(app);
    other.cookies.set('popbell_admin', client.cookies.get('popbell_admin')!);
    await client.ok('POST', 'logout');
    expect(await status(other.send('GET', 'sites'))).toBe(401);

    const again = await new Client(app).signIn('login', { password: PASSWORD });
    vi.useFakeTimers({ now: Date.now() + 8 * 86_400_000, toFake: ['Date'] });
    expect(await status(again.send('GET', 'sites'))).toBe(401);
  });

  it('changes the password only with the current one and signs out everyone else', async () => {
    const { app, auth } = start();
    const client = await new Client(app).signIn('setup', { token: auth.setupToken, password: PASSWORD });
    const other = await new Client(app).signIn('login', { password: PASSWORD });
    const next = 'a much better password';
    expect(await status(client.send('POST', 'password', { current: 'wrong password', next }))).toBe(401);
    expect(await status(client.send('POST', 'password', { current: PASSWORD, next: 'short' }))).toBe(400);
    await client.ok('POST', 'password', { current: PASSWORD, next });
    expect(await status(client.send('GET', 'sites'))).toBe(200);
    expect(await status(other.send('GET', 'sites'))).toBe(401);
    expect(await status(new Client(app).send('POST', 'login', { password: PASSWORD }))).toBe(401);
    await new Client(app).signIn('login', { password: next });
  });

  it('does not change a password that comes from the environment', async () => {
    const { client } = await signedIn();
    const body = { current: PASSWORD, next: 'a much better password' };
    expect(await status(client.send('POST', 'password', body))).toBe(409);
  });
});

describe('what rests on a document', () => {
  async function withAnswers() {
    const s = await signedIn();
    const site = await s.client.ok<AdminSite>('POST', 'sites', {
      name: '店铺',
      baseUrl: 'https://example.com',
    });
    const page = async (url: string) => {
      const { id } = await s.services.knowledge.upsert(site.id, {
        kind: 'page',
        url,
        title: url,
        content: '正文',
      });
      return id;
    };
    const shipping = await page('https://example.com/shipping');
    const prices = await page('https://example.com/prices');
    const faq = (id: string, hits: number, enabled: 0 | 1, evidence: [doc: string, quote: string][]) =>
      s.db
        .prepare(
          `INSERT INTO faqs (id, site_id, question, variants, answer, enabled, hits, updated_at, origin, evidence)
           VALUES (?, ?, ?, '[]', '答', ?, ?, 1, 'ai', ?)`,
        )
        .run(
          id,
          site.id,
          `问题 ${id}`,
          enabled,
          hits,
          JSON.stringify(evidence.map(([docId, quote]) => ({ docId, quote }))),
        );
    return { ...s, site, shipping, prices, faq };
  }

  it('counts published answers once and lists them with their passages, the most asked first', async () => {
    const { client, site, shipping, prices, faq } = await withAnswers();
    faq('f1', 2, 1, [
      [shipping, '满 ¥299 包邮'],
      [shipping, '否则 ¥12'],
      [prices, '含税'],
    ]);
    faq('f2', 9, 1, [[shipping, '7 天内可退']]);
    faq('f3', 50, 0, [[shipping, '已停用']]);
    const { items } = await client.ok<{ items: AdminDocument[] }>('GET', `sites/${site.id}/documents`);
    expect(Object.fromEntries(items.map(({ id, answers }) => [id, answers]))).toEqual({
      [shipping]: 2,
      [prices]: 1,
    });
    const detail = await client.ok<AdminDocumentDetail>('GET', `documents/${shipping}`);
    expect(detail.answers).toBe(2);
    expect(detail.answered).toEqual([
      { faqId: 'f2', question: '问题 f2', origin: 'ai', hits: 9, quotes: ['7 天内可退'] },
      { faqId: 'f1', question: '问题 f1', origin: 'ai', hits: 2, quotes: ['满 ¥299 包邮', '否则 ¥12'] },
    ]);
  });

  it('counts recent answers that cite the page, each once', async () => {
    const { client, db, site, shipping, prices } = await withAnswers();
    db.prepare(
      `INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('s1', ?, 'x', 'zh', 1, 1)`,
    ).run(site.id);
    const answer = (id: string, daysAgo: number, urls: string[]) =>
      db
        .prepare(
          `INSERT INTO messages (id, session_id, site_id, role, text, status, created_at, sources) VALUES (?, 's1', ?, 'assistant', '答', 'done', ?, ?)`,
        )
        .run(
          id,
          site.id,
          Date.now() - daysAgo * 864e5,
          JSON.stringify(urls.map((url, i) => ({ n: i + 1, url }))),
        );
    answer('m1', 1, ['https://example.com/shipping', 'https://example.com/shipping']);
    answer('m2', 2, ['https://example.com/shipping', 'https://example.com/prices']);
    answer('m3', 40, ['https://example.com/prices']);
    const { items } = await client.ok<{ items: AdminDocument[] }>('GET', `sites/${site.id}/documents`);
    expect(Object.fromEntries(items.map(({ id, cited }) => [id, cited]))).toEqual({
      [shipping]: 2,
      [prices]: 1,
    });
  });

  it('puts every question on the map by topic, those that need somebody first', async () => {
    const { client, db, site, faq, shipping } = await withAnswers();
    faq('f1', 7, 1, [[shipping, 'x']]);
    const item = (id: string, topic: string, state: string, faqId: string | null = null) =>
      db
        .prepare(
          `INSERT INTO prep_items (id, site_id, norm, question, topic, status, importance, asked, origin, faq_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'document', ?, 1)`,
        )
        .run(id, site.id, id, `列出的 ${id}`, topic, state, faqId);
    item('a', '配送', 'answered', 'f1');
    item('b', '配送', 'missing');
    item('c', '机型', 'answered');
    item('d', '机型', 'ignored');
    item('e', '机型', 'new');
    const { topics } = await client.ok<PrepMap>('GET', `sites/${site.id}/prep/map`);
    expect(topics).toEqual([
      {
        topic: '配送',
        questions: [
          { id: 'b', question: '列出的 b', answered: false, faqId: null, hits: 0 },
          { id: 'a', question: '问题 f1', answered: true, faqId: 'f1', hits: 7 },
        ],
      },
      { topic: '机型', questions: [{ id: 'c', question: '列出的 c', answered: true, faqId: null, hits: 0 }] },
    ]);
  });
});

describe('sites, documents and crawls', () => {
  it('manages a site and its settings', async () => {
    const { client } = await signedIn();
    const site = await client.ok<AdminSite>('POST', 'sites', { name: '店铺', baseUrl: 'example.com' });
    expect(site).toMatchObject({ name: '店铺', baseUrl: 'https://example.com', stats: { documents: 0 } });
    const patched = await client.ok<AdminSite>('PATCH', `sites/${site.id}`, {
      settings: { appearance: { accent: '#FF5500' } },
    });
    expect(patched.settings.appearance.accent).toBe('#ff5500');
    expect(patched.name).toBe('店铺');
    expect(await status(client.send('POST', 'sites', { name: 'x', baseUrl: 'ftp://a.com' }))).toBe(400);
    expect(await status(client.send('POST', 'sites', { name: 5 }))).toBe(400);
    expect(await client.ok('GET', 'sites')).toHaveLength(1);

    await client.ok('POST', `sites/${site.id}/crawl`, {});
    await client.ok('DELETE', `sites/${site.id}`);
    expect(await status(client.send('GET', `sites/${site.id}`))).toBe(404);
  });

  it('stops running crawls before it deletes a site', async () => {
    const { client, knowledge, sites } = await signedIn();
    const site = sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const job = await client.ok<{ id: string }>('POST', `sites/${site.id}/crawl`, { maxPages: 5 });
    await client.ok('DELETE', `sites/${site.id}`);
    expect(knowledge.allJobs.get(site.id)).toMatchObject([{ id: job.id, status: 'cancelled' }]);
    expect(await status(client.send('POST', 'crawls/nope/cancel', {}))).toBe(404);
  });

  it('adds, finds, edits and deletes documents, always through the knowledge base', async () => {
    const { client, sites, knowledge } = await signedIn();
    const site = sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const docs = `sites/${site.id}/documents`;
    const doc = await client.ok<{ id: string }>('POST', docs, { title: '退货 100%', content: '七天内' });
    await client.ok('POST', docs, { title: 'Other', content: 'Nothing here' });
    expect(knowledge.bumped).toHaveLength(2);

    const search = (q: string) =>
      client.ok<{ items: { id: string }[]; total: number }>('GET', `${docs}?q=${encodeURIComponent(q)}`);
    expect(await search('100%')).toMatchObject({ total: 1, items: [{ id: doc.id }] });
    expect(await search('七天')).toMatchObject({ total: 1 });
    expect(await search('%')).toMatchObject({ total: 1 });
    expect(await search('_')).toMatchObject({ total: 0 });
    expect(await client.ok('GET', `${docs}?limit=1&offset=1`)).toMatchObject({ total: 2, items: [{}] });

    const edited = await client.ok('PATCH', `documents/${doc.id}`, {
      title: '退货',
      suggestions: ['怎么退货？', ' ', '怎么退货？'],
    });
    expect(edited).toMatchObject({
      id: doc.id,
      title: '退货',
      content: '七天内',
      suggestions: ['怎么退货？'],
    });
    expect(knowledge.bumped).toHaveLength(4);
    await client.ok('DELETE', `documents/${doc.id}`);
    expect(knowledge.bumped).toHaveLength(5);
    expect(await status(client.send('GET', `documents/${doc.id}`))).toBe(404);
  });

  it('takes files up to 10 MB', async () => {
    const { client, sites } = await signedIn();
    const site = sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const upload = (content: BlobPart, field = 'file') => {
      const form = new FormData();
      form.set(field, new File([content], '说明.md'));
      return client.send('POST', `sites/${site.id}/files`, form);
    };
    const res = await upload('# 你好');
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ kind: 'file', title: '说明.md', content: '# 你好' });
    expect(await status(upload(''))).toBe(400);
    expect(await status(upload('x', 'other'))).toBe(400);
    expect(await status(upload(new Uint8Array(10 * 2 ** 20 + 1)))).toBe(413);
    expect(await status(upload(new Uint8Array(12 * 2 ** 20)))).toBe(413);
  });
});

describe('FAQ, gaps, conversations and contacts', () => {
  async function withSite() {
    const s = await signedIn();
    const site = s.sites.create({ name: 'A', baseUrl: 'https://a.com' });
    const run = (sql: string, ...args: (string | number | null)[]) => s.db.prepare(sql).run(...args);
    return { ...s, site, run };
  }

  it('edits FAQ entries and drops cached answers each time', async () => {
    const { client, site, knowledge } = await withSite();
    const faq = await client.ok<{ id: string }>('POST', `sites/${site.id}/faqs`, {
      question: '几天发货？',
      answer: '一天',
      variants: ['多久发货'],
    });
    expect(faq).toMatchObject({ enabled: true, hits: 0, variants: ['多久发货'] });
    expect(await client.ok('PATCH', `faqs/${faq.id}`, { enabled: false })).toMatchObject({
      question: '几天发货？',
      enabled: false,
    });
    expect(await status(client.send('PATCH', `faqs/${faq.id}`, { answer: ' ' }))).toBe(400);
    await client.ok('DELETE', `faqs/${faq.id}`);
    expect(await client.ok('GET', `sites/${site.id}/faqs`)).toEqual([]);
    expect(knowledge.bumped).toEqual([site.id, site.id, site.id]);
  });

  it('imports CSV with quotes, line breaks and a header, and updates on a second import', async () => {
    const { client, site } = await withSite();
    const csv =
      '\uFEFF问题,答案,其他问法\r\n可以开发票吗？,"可以。\n""专票""也行，都免费。",怎么开票|要发票\r\n只有问题,\r\n\r\nQ2,A2';
    const run = () => client.ok('POST', `sites/${site.id}/faqs/import`, { csv });
    expect(await run()).toEqual({ imported: 2, skipped: 1 });
    expect(await run()).toEqual({ imported: 2, skipped: 1 });
    const faqs = await client.ok<{ question: string }[]>('GET', `sites/${site.id}/faqs`);
    expect(faqs).toHaveLength(2);
    expect(faqs.find((f) => f.question.startsWith('可以'))).toMatchObject({
      answer: '可以。\n"专票"也行，都免费。',
      variants: ['怎么开票', '要发票'],
    });
  });

  it.each([
    ['has another name in it', '满 99 元包邮，G3 除外。', false],
    ['is put in other words', '满 99 元就包邮啦。', true],
    ['has another figure', '满 199 元包邮。', false],
    ['says the opposite', '满 99 元不包邮。', false],
    ['is a new one', '请联系客服了解。', false],
  ])('still names the source of an answer that %s: %s %s', async (_, answer, isKept) => {
    const { client, site, run } = await withSite();
    const quote = '全国满 99 元包邮，次日发货。';
    const evidence = [{ docId: 'd', title: '运费', url: null, heading: null, quote }];
    run(
      `INSERT INTO faqs (id, site_id, question, answer, origin, evidence, updated_at)
       VALUES ('1', ?, '包邮吗？', '满 99 元包邮。', 'ai', ?, 1)`,
      site.id,
      JSON.stringify(evidence),
    );
    const edited = await client.ok('PATCH', 'faqs/1', { answer });
    expect(edited).toMatchObject({ answer, origin: 'person', evidence: isKept ? evidence : [] });
  });

  it('gives an answer by the model to whoever changes its words', async () => {
    const { client, site, run, db } = await withSite();
    const evidence = JSON.stringify([{ docId: 'd', title: 't', url: null, heading: null, quote: 'q' }]);
    const add = (id: string) =>
      run(
        `INSERT INTO faqs (id, site_id, question, answer, origin, evidence, updated_at)
         VALUES (?, ?, ?, 'A', 'ai', ?, 1)`,
        id,
        site.id,
        `Q ${id}`,
        evidence,
      );
    const origin = (id: string) => db.prepare('SELECT origin, evidence FROM faqs WHERE id = ?').get(id);
    const [byModel, byPerson] = [
      { origin: 'ai', evidence },
      { origin: 'person', evidence: '[]' },
    ];
    for (const id of ['1', '2', '3']) add(id);
    await client.ok('PATCH', 'faqs/1', { enabled: false });
    expect(origin('1')).toEqual(byModel);
    await client.ok('PATCH', 'faqs/1', { answer: 'B' });
    expect(origin('1')).toEqual(byPerson);
    // The file has all entries, but only one was edited.
    await client.ok('POST', `sites/${site.id}/faqs/import`, { csv: 'question,answer\nQ 2,B\nQ 3,A' });
    expect(origin('2')).toEqual(byPerson);
    expect(origin('3')).toEqual(byModel);

    run(
      `INSERT INTO prep_items (id, site_id, norm, question, status, origin, faq_id, updated_at)
       VALUES ('p', ?, 'q 3', 'Q 3', 'answered', 'document', '3', 1)`,
      site.id,
    );
    // Otherwise the next run would publish it again.
    await client.ok('DELETE', 'faqs/3');
    const ignored = await client.ok('GET', `sites/${site.id}/prep/items?status=ignored`);
    expect(ignored).toMatchObject({ total: 1, items: [{ id: 'p', faqId: null }] });
  });

  it('offers what was prepared, and takes decisions', async () => {
    const { client, site, prep } = await withSite();
    const path = `sites/${site.id}/prep`;
    expect(await client.ok('GET', path)).toMatchObject({ blocked: 'no_model', run: null });
    expect(await status(client.send('POST', path, {}))).toBe(409);
    expect(await status(client.send('POST', path, { everything: 'yes' }))).toBe(400);
    expect(await client.ok('POST', `${path}/stop`, {})).toMatchObject({ run: null });

    for (const question of ['可以货到付款吗', '支持海外配送吗']) {
      prep.learn(site.id, { question, answer: '不支持。', pageUrl: null });
    }
    const list = await client.ok<{ items: { id: string }[]; total: number }>('GET', `${path}/items?limit=1`);
    expect(list).toMatchObject({
      total: 2,
      items: [{ status: 'unsure', options: [{ answer: '不支持。' }] }],
    });
    expect(await status(client.send('GET', `${path}/items?status=new`))).toBe(400);
    const [{ id }] = list.items as [{ id: string }];
    expect(await status(client.send('POST', `prep/items/${id}/settle`, { option: 'x' }))).toBe(400);
    expect(await status(client.send('POST', `prep/items/${id}/ignore`, {}))).toBe(400);
    expect(await client.ok('POST', `prep/items/${id}/ignore`, { ignored: true })).toMatchObject({
      status: 'ignored',
    });
    expect(await client.ok('POST', `prep/items/${id}/settle`, { option: 0 })).toMatchObject({
      status: 'answered',
      options: [{ answer: '不支持。', evidence: [] }],
    });
    expect(await status(client.send('POST', 'prep/items/x/settle', { answer: 'x' }))).toBe(404);
    const source = { origin: 'https://help.a.com', accept: true };
    expect(await status(client.send('POST', `${path}/sources`, source))).toBe(404);
  });

  it('turns an unanswered question into a FAQ entry', async () => {
    const { client, site, run, knowledge } = await withSite();
    run(
      "INSERT INTO gaps (id, site_id, norm, question, count, last_at) VALUES ('g', ?, 'n', '支持海外吗？', 3, 5)",
      site.id,
    );
    const gaps = (state: string) => client.ok<unknown[]>('GET', `sites/${site.id}/gaps?status=${state}`);
    expect(await gaps('open')).toMatchObject([{ id: 'g', count: 3 }]);
    expect(await status(client.send('GET', `sites/${site.id}/gaps?status=x`))).toBe(400);
    expect(await client.ok('POST', 'gaps/g/answer', { answer: '支持' })).toMatchObject({
      question: '支持海外吗？',
    });
    expect(await gaps('open')).toEqual([]);
    expect(await gaps('resolved')).toHaveLength(1);
    expect(knowledge.bumped).toEqual([site.id]);
    expect(await client.ok('PATCH', 'gaps/g', { status: 'ignored' })).toMatchObject({ status: 'ignored' });
  });

  async function withConversations() {
    const s = await withSite();
    const now = Date.now();
    for (const [i, id] of ['s1', 's2', 'empty'].entries()) {
      s.run(
        "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, '', 'zh', ?, ?)",
        id,
        s.site.id,
        now,
        now + i,
      );
    }
    const message = (id: string, session: string, role: string, text: string, more: (number | null)[]) =>
      s.run(
        `INSERT INTO messages (id, session_id, site_id, role, text, status, page_url, answered, rating, first_token_ms, created_at)
         VALUES (?, ?, ?, ?, ?, 'done', 'https://a.com/p', ?, ?, ?, ?)`,
        id,
        session,
        s.site.id,
        role,
        text,
        ...more,
        now,
      );
    message('m1', 's1', 'user', '几天发货', [null, null, null]);
    message('m2', 's1', 'assistant', '一天', [1, 1, 300]);
    message('m3', 's2', 'user', '有优惠吗', [null, null, null]);
    message('m4', 's2', 'assistant', '不知道', [0, -1, 100]);
    message('m5', 's2', 'assistant', '还是不知道', [0, null, 900]);
    s.run(
      "INSERT INTO contacts (id, site_id, session_id, contact, message, created_at) VALUES ('c', ?, 's2', 'a@b.c', '请联系我', ?)",
      s.site.id,
      now,
    );
    s.run("UPDATE messages SET interest = 1 WHERE id = 'm4'");
    s.usage.add(s.site.id, { questions: 4, answered: 3, faq: 1, cache: 1, llm: 2, tokens: 50 });
    return s;
  }

  it('lists, filters, shows, blocks and deletes conversations', async () => {
    const { client, site, db } = await withConversations();
    const list = (query: string) =>
      client.ok<{ items: { id: string }[]; total: number }>('GET', `sites/${site.id}/conversations?${query}`);
    expect((await list('')).items.map((c) => c.id)).toEqual(['s2', 's1']);
    expect(await list('filter=negative')).toMatchObject({
      total: 1,
      items: [
        { id: 's2', messages: 3, unanswered: 2, negative: 1, firstQuestion: '有优惠吗', blocked: false },
      ],
    });
    expect(await list('filter=interested')).toMatchObject({
      total: 1,
      items: [{ id: 's2', interested: true }],
    });
    expect((await list('')).items).toMatchObject([{ interested: true }, { interested: false }]);
    expect(await list(`q=${encodeURIComponent('几天')}`)).toMatchObject({ total: 1, items: [{ id: 's1' }] });
    expect(await list(`filter=unanswered&q=${encodeURIComponent('几天')}`)).toEqual({ total: 0, items: [] });

    const detail = await client.ok<{ items: ChatMessage[] }>('GET', 'conversations/s1');
    expect(detail.items).toMatchObject([
      { id: 'm1', role: 'user' },
      { id: 'm2', answered: true, rating: 1, firstTokenMs: 300, sources: [] },
    ]);
    expect(await client.ok('PATCH', 'conversations/s1', { blocked: true })).toMatchObject({ blocked: true });
    await client.ok('DELETE', 'conversations/s2');
    expect((await list('')).total).toBe(1);
    // The contact message is still wanted, without the conversation.
    expect(await client.ok('GET', `sites/${site.id}/contacts`)).toMatchObject([
      { id: 'c', conversationId: null },
    ]);
    expect(db.prepare("SELECT count(*) AS n FROM messages WHERE session_id = 's2'").get()).toEqual({ n: 0 });
  });

  it('marks and deletes contact messages', async () => {
    const { client, site } = await withConversations();
    const unread = async () => (await client.ok<AdminSite>('GET', `sites/${site.id}`)).stats.unreadContacts;
    expect(await unread()).toBe(1);
    expect(await client.ok('PATCH', 'contacts/c', { read: true })).toMatchObject({ read: true });
    expect(await unread()).toBe(0);
    await client.ok('DELETE', 'contacts/c');
    expect(await status(client.send('DELETE', 'contacts/c'))).toBe(404);
  });

  it('keeps leads apart from other messages', async () => {
    const { client, site, run } = await withConversations();
    run(
      "INSERT INTO contacts (id, site_id, contact, message, lead, created_at) VALUES ('l', ?, '13800138000', '有优惠吗', 1, ?)",
      site.id,
      Date.now(),
    );
    const ids = async (query: string) =>
      (await client.ok<{ id: string }[]>('GET', `sites/${site.id}/contacts${query}`))
        .map(({ id }) => id)
        .sort();
    expect(await ids('')).toEqual(['c', 'l']);
    expect(await ids('?kind=leads')).toEqual(['l']);
    expect(await ids('?kind=messages')).toEqual(['c']);
    const stats = async () => (await client.ok<AdminSite>('GET', `sites/${site.id}`)).stats;
    expect(await stats()).toMatchObject({ openLeads: 1, unreadContacts: 1 });
    expect(await client.ok('PATCH', 'contacts/l', { read: true })).toMatchObject({ lead: true, read: true });
    expect(await stats()).toMatchObject({ openLeads: 0, unreadContacts: 1 });
    const { totals } = await client.ok<{ totals: object }>('GET', `sites/${site.id}/overview?days=7`);
    expect(totals).toMatchObject({ interested: 2, leads: 1, leadVisitors: 1 });
  });

  it('counts a visitor who left contact details twice as one of those who asked', async () => {
    const { client, site, run } = await withConversations();
    for (const id of ['l1', 'l2']) {
      run(
        "INSERT INTO contacts (id, site_id, session_id, contact, message, lead, created_at) VALUES (?, ?, 's2', 'a@b.c', '有优惠吗', 1, ?)",
        id,
        site.id,
        Date.now(),
      );
    }
    const { totals } = await client.ok<{ totals: object }>('GET', `sites/${site.id}/overview?days=7`);
    expect(totals).toMatchObject({ interested: 1, leads: 2, leadVisitors: 1 });
  });

  it('summarises the last days', async () => {
    const { client, site } = await withConversations();
    const overview = await client.ok<Record<string, unknown[]>>('GET', `sites/${site.id}/overview?days=7`);
    expect(overview.days).toHaveLength(7);
    expect(overview.days!.at(-1)).toMatchObject({ day: new Date().toISOString().slice(0, 10), questions: 4 });
    expect(overview).toMatchObject({
      totals: {
        questions: 4,
        conversations: 2,
        answeredRate: 0.75,
        instantRate: 0.5,
        medianFirstTokenMs: 300,
        positive: 1,
        negative: 1,
      },
      tokensToday: 50,
      topPages: [{ url: 'https://a.com/p', questions: 2 }],
    });
  });

  it('has no rates without questions', async () => {
    const { client, site } = await withSite();
    const { totals } = await client.ok<{ totals: object }>('GET', `sites/${site.id}/overview`);
    expect(totals).toMatchObject({ answeredRate: null, instantRate: null, medianFirstTokenMs: null });
  });

  it('deletes conversations and contacts after the retention period, and nothing newer', async () => {
    const { db, sites, site, run } = await withConversations();
    sites.update(site.id, { settings: { privacy: { retentionDays: 10 } } });
    const old = Date.now() - 11 * 86_400_000;
    run('UPDATE sessions SET last_active_at = ? WHERE id = ?', old, 's2');
    run(
      "INSERT INTO contacts (id, site_id, contact, message, created_at) VALUES ('old', ?, 'x', 'y', ?)",
      site.id,
      old,
    );
    await deleteExpired(db, sites);
    const ids = (table: string) =>
      db
        .prepare(`SELECT id FROM ${table} ORDER BY id`)
        .all()
        .map((r) => r.id);
    expect(ids('sessions')).toEqual(['empty', 's1']);
    expect(ids('messages')).toEqual(['m1', 'm2']);
    expect(ids('contacts')).toEqual(['c']);
  });
});

describe('language model settings', () => {
  it('validates input before it reaches the provider', async () => {
    const { client } = await signedIn();
    expect(await client.ok('PUT', 'llm', { provider: 'openai', model: 'm', apiKey: 'k' })).toMatchObject({
      provider: 'openai',
      hasApiKey: true,
    });
    for (const body of [
      {},
      { provider: 'x' },
      { provider: 'openai', model: 5 },
      { provider: 'none', embedding: 1 },
      { provider: 'none', prep: 'x' },
      { provider: 'none', prep: {} },
      { provider: 'none', prep: { separate: true, provider: 'x' } },
      { provider: 'none', prep: { separate: true, apiKey: 5 } },
    ]) {
      expect(await status(client.send('PUT', 'llm', body))).toBe(400);
    }
    expect(await client.ok('POST', 'llm/test')).toMatchObject({ ok: true });
    expect(await client.ok('POST', 'llm/test', { use: 'prep' })).toMatchObject({ ok: true });
    expect(await status(client.send('POST', 'llm/test', { use: 'x' }))).toBe(400);
  });
});

describe('the HTTP server', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function withFiles(over: Partial<Config> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'popbell-static-'));
    dirs.push(root);
    const publicDir = join(root, 'public');
    mkdirSync(join(publicDir, 'admin'), { recursive: true });
    mkdirSync(join(publicDir, 'demo'));
    mkdirSync(join(publicDir, 'website'));
    writeFileSync(join(root, 'secret'), 'secret');
    writeFileSync(join(publicDir, '.env'), 'secret');
    writeFileSync(join(publicDir, 'popbell.js'), 'console.log("widget");'.repeat(100));
    writeFileSync(join(publicDir, 'admin', 'index.html'), '<title>admin</title>');
    writeFileSync(join(publicDir, 'demo', 'pricing.html'), '<title>pricing</title>');
    writeFileSync(join(publicDir, 'website', 'index.html'), '<title>website</title>');
    writeFileSync(join(publicDir, 'website', 'zh.html'), '<title>官网</title>');
    return { ...start({ publicDir, ...over }), publicDir };
  }

  it('sends the widget compressed, cacheable and usable from any site', async () => {
    const { app } = withFiles();
    const res = await app.request('/popbell.js', { headers: { 'Accept-Encoding': 'gzip, br' } });
    expect(res.headers.get('content-encoding')).toBe('br');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(res.headers.get('cache-control')).toMatch(/max-age=300, stale-while-revalidate/);
    expect(brotliDecompressSync(await res.arrayBuffer()).toString()).toMatch(/^console\.log/);
    const etag = res.headers.get('etag')!;
    const cached = await app.request('/popbell.js', { headers: { 'If-None-Match': etag } });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe('');
    expect((await app.request('/popbell.js')).headers.get('content-encoding')).toBeNull();
  });

  it('protects the console page', async () => {
    const { app } = withFiles();
    const res = await app.request('/admin/');
    expect(await res.text()).toContain('admin');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each([
    '/admin/../secret',
    '/admin/..%2f..%2fsecret',
    '/admin/%2e%2e/%2e%2e/secret',
    '/admin/..%5c..%5csecret',
    '/admin/%2e%2e%2f.env',
    '/admin/.env',
    '/admin//etc/passwd',
    '/admin/%00',
    '/admin/%',
    '/.env',
    '/demo/pricing',
  ])('does not serve %s', async (path) => {
    const { app } = withFiles();
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('secret');
  });

  it('serves the demo only in demo mode', async () => {
    const { app } = withFiles({ demo: true });
    expect(await (await app.request('/demo/pricing')).text()).toContain('pricing');
    expect((await app.request('/')).headers.get('location')).toBe('/demo/');
    expect((await withFiles().app.request('/')).headers.get('location')).toBe('/admin/');
  });

  it('serves the website of the project at the root, and only where it is switched on', async () => {
    const { app } = withFiles({ demo: true, website: true });
    const text = async (path: string) => (await app.request(path)).text();
    expect(await text('/')).toContain('website');
    expect(await text('/zh.html')).toContain('官网');
    expect(await text('/demo/pricing')).toContain('pricing');
    expect(await text('/admin/')).toContain('admin');
    expect(await text('/try/')).toContain('admin');
    expect((await app.request('/')).headers.get('content-security-policy')).toContain(
      "frame-ancestors 'self'",
    );
    expect((await app.request('/try/')).headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'",
    );
    for (const path of [
      '/secret',
      '/../secret',
      '/..%2fsecret',
      '/.env',
      '/%2e%2e/secret',
      '//secret',
      '/website/',
    ]) {
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain('secret');
    }
    const plain = withFiles({ demo: true }).app;
    expect((await plain.request('/zh.html')).status).toBe(404);
    expect((await plain.request('/try/')).status).toBe(404);
  });

  it('says whether the server can read pages that need JavaScript', async () => {
    const { client, services } = await signedIn();
    services.knowledge.browser = () => 'missing';
    const system = await client.ok<AdminSystem>('GET', 'system');
    expect(system).toEqual({ browser: 'missing' });
  });

  it('answers failures without internals', async () => {
    const { client, services, logged } = await signedIn();
    services.llm.describe = () => {
      throw new Error('SELECT secret FROM /home/me');
    };
    const res = await client.send('GET', 'llm');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: { code: 'internal', message: 'Something went wrong on the server' },
    });
    expect(logged[0]).toContain('SELECT secret');
    expect((await client.app.request('/healthz')).status).toBe(200);
    expect(await status(client.app.request('/nope'))).toBe(404);
  });
});
