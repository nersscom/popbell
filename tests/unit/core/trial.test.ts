import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import type { Config, Services } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import { createServices } from '../../../src/server/services.ts';
import en from '../../../src/server/trial/en.json' with { type: 'json' };
import { createTrial, GUEST, type Trial } from '../../../src/server/trial/index.ts';
import zh from '../../../src/server/trial/zh.json' with { type: 'json' };
import type {
  AdminLive,
  AdminMe,
  AdminOverview,
  AdminSite,
  AdminUser,
  ApiKeyList,
  NewApiKey,
  PrepStatus,
} from '../../../src/shared/api.ts';
import { Client, registeredRoutes, status } from './client.ts';
import { testConfig } from './helpers.ts';

const SECRET = 'a-real-visitor-said-this';
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let dir: string;
let config: Config;
let services: Services;
let trial: Trial;
let app: ReturnType<typeof createApp>;

class Guest extends Client {
  override readonly base = '/try/api/';
}
const guest = async () => new Guest(app).signIn('login', { login: GUEST.login, password: GUEST.password });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'popbell-trial-'));
  config = testConfig({
    website: true,
    demo: true,
    dataDir: dir,
    publicDir: resolve('.'),
    publicUrl: 'https://popbell.example.com',
    adminPassword: 'the real owner',
    llm: {
      provider: 'openai',
      baseUrl: 'https://llm.internal.example',
      model: 'secret-model',
      apiKey: SECRET,
    },
  });
  const db = openDb(':memory:');
  services = createServices(config, log, db);
  const site = services.sites.create({ name: SECRET, baseUrl: 'https://real.example.com' });
  db.prepare(
    "INSERT INTO contacts (id, site_id, name, contact, message, created_at) VALUES ('ct_real', ?, ?, ?, ?, 1)",
  ).run(site.id, SECRET, SECRET, SECRET);
  trial = await createTrial(config, log);
  app = createApp(services, createAdminAuth(db, config), trial);
});

afterAll(async () => {
  await trial.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the trial console', () => {
  it('tells everybody how to sign in', async () => {
    const me = (await (await app.request('/try/api/me')).json()) as AdminMe;
    expect(me).toMatchObject({
      state: 'login',
      needsLogin: true,
      trial: { login: 'guest', password: GUEST.password },
    });
    const real = (await (await app.request('/admin/api/me')).json()) as AdminMe;
    expect(real.trial).toBeUndefined();
  });

  it('shows both demo websites with everything a month brings', async () => {
    const client = await guest();
    const sites = await client.ok<AdminSite[]>('GET', 'sites');
    expect(sites.map((site) => site.id).sort()).toEqual(['demo', 'demo-en']);
    for (const site of sites) {
      expect(site.stats.documents).toBeGreaterThan(4);
      expect(site.stats.faqs).toBeGreaterThan(15);
      expect(site.stats.openLeads).toBeGreaterThan(0);
      expect(site.stats.openGaps).toBeGreaterThan(0);
      const prep = await client.ok<PrepStatus>('GET', `sites/${site.id}/prep`);
      expect(prep).toMatchObject({ unread: 0 });
      const { totals } = await client.ok<AdminOverview>('GET', `sites/${site.id}/overview`);
      expect(totals.questions).toBeGreaterThan(500);
      expect(totals.leads).toBeGreaterThan(1);
    }
    const live = await client.ok<AdminLive>('GET', 'live');
    expect(live.conversations.map((c) => c.stage)).toEqual(['waiting', 'waiting', 'active', 'active']);
    expect((await client.ok<AdminUser[]>('GET', 'users')).length).toBeGreaterThan(3);
  });

  it('never shows somebody who has waited longer than visitors are asked to', async () => {
    const client = await guest();
    const waited = async () => {
      const { conversations } = await client.ok<AdminLive>('GET', 'live');
      return Date.now() - conversations.find(({ stage }) => stage === 'waiting')!.since;
    };
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3_600_000 });
    try {
      expect(await waited()).toBeLessThan(60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses every change, whatever the route', async () => {
    const client = await guest();
    const changing = registeredRoutes(app).filter((route) => !/^GET |^POST (login|logout)$/.test(route));
    expect(changing.length).toBeGreaterThan(40);
    for (const route of changing) {
      const [method, path] = route.split(' ') as [string, string];
      const res = await client.send(method, path, {});
      expect(`${route} ${res.status} ${await res.text()}`).toContain(
        `${route} 403 {"error":{"code":"read_only"`,
      );
    }
  });

  it('shows nothing of the real installation on any page', async () => {
    const client = await guest();
    const reading = registeredRoutes(app).filter(
      (route) => route.startsWith('GET ') && !route.includes('stream'),
    );
    expect(reading.length).toBeGreaterThan(25);
    for (const route of reading) {
      for (const id of ['demo-en', 'popbell', services.sites.list()[0]!.id, 'ct_real']) {
        const text = await (await client.send('GET', route.slice(4).replace(/x/g, id))).text();
        expect(text, route).not.toContain(SECRET);
        expect(text, route).not.toContain('secret-model');
        expect(text, route).not.toContain('real.example.com');
      }
    }
    for (const path of [
      'backup',
      'backup?check=1',
      'system/deployment',
      'system/stream-test',
      'live/stream',
      'sites/demo/identity',
      'sites/demo/conversations/export?format=json',
      'sites/demo/contacts/export',
      'sites/demo/faqs/export?check=1',
    ]) {
      expect(await status(client.send('GET', path)), path).toBe(403);
    }
  });

  it('keeps the two consoles apart', async () => {
    const client = await guest();
    expect(await status(app.request('/admin/api/sites', { headers: { Cookie: client.cookie } }))).toBe(401);
    const intruder = new Client(app);
    const res = await intruder.send('POST', 'login', { login: 'guest', password: GUEST.password });
    expect(res.status).toBe(401);
    const owner = await new Client(app).signIn('login', { password: 'the real owner' });
    expect(await status(app.request('/try/api/sites', { headers: { Cookie: owner.cookie } }))).toBe(401);
    expect(
      await status(new Guest(app).send('POST', 'login', { login: 'admin', password: 'the real owner' })),
    ).toBe(401);
  });

  it('has no API keys and takes none', async () => {
    const owner = await new Client(app).signIn('login', { password: 'the real owner' });
    const { secret } = await owner.ok<NewApiKey>('POST', 'keys', {
      name: SECRET,
      role: 'owner',
      allowedIps: [],
      days: 1,
      password: 'the real owner',
    });
    const client = await guest();
    expect((await client.ok<ApiKeyList>('GET', 'keys')).items).toEqual([]);
    const bearer = { Authorization: `Bearer ${secret}` };
    for (const path of ['me', 'sites', 'keys']) {
      expect(await status(client.send('GET', path, undefined, bearer)), path).toBe(401);
    }
    expect(await status(app.request('/admin/api/sites', { headers: bearer }))).toBe(200);
  });

  it('is not there without the website', async () => {
    const plain = createApp({ ...services, config: { ...config, website: false } });
    expect(await status(plain.request('/try/api/me'))).toBe(404);
    expect(await status(plain.request('/try/'))).toBe(404);
  });

  it('starts no request to anywhere', async () => {
    const calls = vi.spyOn(globalThis, 'fetch');
    const client = await guest();
    await client.ok('GET', 'sites/demo-en/prep');
    await client.ok('GET', 'llm');
    expect(calls).not.toHaveBeenCalled();
    calls.mockRestore();
  });

  it('is made anew after some hours without signing anybody out', async () => {
    const client = await guest();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7 * 3_600_000);
    await client.ok('GET', 'sites');
    await vi.waitFor(async () => {
      const live = await client.ok<AdminLive>('GET', 'live');
      expect(live.conversations[0]!.since).toBeGreaterThan(Date.now() - 3_600_000);
    });
    vi.restoreAllMocks();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('limits how often one address signs in', async () => {
    const seen = new Set<number>();
    for (let i = 0; i < 12; i++) {
      seen.add(await status(new Guest(app).send('POST', 'login', { login: 'guest', password: 'wrong' })));
    }
    expect(seen).toContain(429);
  });
});

describe('the examples', () => {
  it('have the same parts in both languages', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(zh[key].length, key).toBeGreaterThan(0);
      expect(en[key].length, key).toBeGreaterThan(0);
    }
  });
});
