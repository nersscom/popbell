import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type SiteInput } from '../../../src/shared/api.ts';
import { httpError, testServices } from './helpers.ts';

const create = (input: Partial<SiteInput> = {}) => {
  const s = testServices();
  return { ...s, site: s.sites.create({ name: 'Shop', baseUrl: 'https://example.com', ...input }) };
};

describe('allowed origins', () => {
  it.each([
    ['example.com', ['https://example.com', 'https://www.example.com']],
    ['https://www.example.com.cn/', ['https://www.example.com.cn', 'https://example.com.cn']],
    ['https://docs.product.example.com/guide', ['https://docs.product.example.com']],
    ['http://localhost:3000', ['http://localhost:3000']],
    ['http://192.168.1.20', ['http://192.168.1.20']],
    ['https://例子.com', ['https://xn--fsqu00a.com', 'https://www.xn--fsqu00a.com']],
  ])('derives them from %s', (baseUrl, origins) => {
    expect(create({ baseUrl }).site.allowedOrigins).toEqual(origins);
  });

  it('normalises and deduplicates what the admin types', () => {
    const { site } = create({
      allowedOrigins: ['HTTPS://Example.com/path', 'example.com', ' ', 'https://*.a.io'],
    });
    expect(site.allowedOrigins).toEqual(['https://example.com', 'https://*.a.io']);
  });

  it.each([
    '*',
    'https://*',
    'https://*.com',
    'https://a.*.com',
    'https://exa*mple.com',
    'javascript:alert(1)',
  ])('refuses %s', (origin) => {
    const { sites, site } = create();
    expect(httpError(() => sites.update(site.id, { allowedOrigins: [origin] })).code).toBe('bad_request');
  });

  it('matches exact origins and real subdomains only', () => {
    const { sites, site } = create({ allowedOrigins: ['https://example.com', 'https://*.shop.io'] });
    const allowed = (origin: string) => sites.isOriginAllowed(site, origin);
    expect(['https://example.com', 'https://a.shop.io', 'https://a.b.shop.io'].map(allowed)).toEqual([
      true,
      true,
      true,
    ]);
    for (const origin of [
      'http://example.com',
      'https://example.com:8443',
      'https://example.com.evil.com',
      'https://evilexample.com',
      'https://shop.io',
      'https://evilshop.io',
      'http://a.shop.io',
      'https://.shop.io',
      'https://evil.com/.shop.io',
      'https://evil.com#.shop.io',
      'https://evil.com?x=.shop.io',
      'null',
      '',
    ]) {
      expect(allowed(origin), origin).toBe(false);
    }
  });

  it('always allows the address of this server', () => {
    const { sites } = testServices({ publicUrl: 'https://popbell.example.org' });
    const site = sites.create({ name: '', baseUrl: 'https://a.com' });
    expect(sites.isOriginAllowed(site, 'https://popbell.example.org')).toBe(true);
  });

  it('keeps working at the new address when the site moves', () => {
    const { db, sites, site } = create();
    db.prepare(
      "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('s', ?, '', 'zh', 0, 0)",
    ).run(site.id);
    const moved = sites.update(site.id, { baseUrl: 'https://new.com' });
    expect(moved.allowedOrigins).toContain('https://new.com');
    expect(moved.allowedOrigins).toContain('https://example.com');
  });
});

describe('a mistyped address', () => {
  it('is forgotten once it is corrected, and what the owner added stays', () => {
    const { sites, site } = create({ baseUrl: 'https://exmaple.com' });
    sites.update(site.id, { allowedOrigins: [...site.allowedOrigins, 'https://shop.io'] });
    const { allowedOrigins } = sites.update(site.id, { baseUrl: 'https://example.com' });
    expect(allowedOrigins).toEqual(['https://shop.io', 'https://example.com', 'https://www.example.com']);
  });
});

describe('resolve', () => {
  it('finds a site by id, by origin, or as the only one', () => {
    const { sites, site } = create();
    expect(sites.resolve(site.id, null)?.id).toBe(site.id);
    expect(sites.resolve(undefined, 'https://unknown.com')?.id).toBe(site.id);
    const second = sites.create({ name: 'B', baseUrl: 'https://b.com' });
    expect(sites.resolve(undefined, 'https://b.com')?.id).toBe(second.id);
    expect(sites.resolve(undefined, 'https://unknown.com')).toBeNull();
    expect(sites.resolve('site_nope', 'https://b.com')).toBeNull();
  });
});

describe('settings', () => {
  it('fills in defaults and merges a partial change', () => {
    const { sites, site } = create({ settings: { appearance: { title: ' 小助手 ' } } });
    expect(site.settings).toEqual({
      ...DEFAULT_SETTINGS,
      appearance: { ...DEFAULT_SETTINGS.appearance, title: '小助手' },
    });
    const updated = sites.update(site.id, {
      settings: { behavior: { handoff: { url: 'https://example.com/contact' } } },
    });
    expect(updated.settings.appearance.title).toBe('小助手');
    expect(updated.settings.behavior.handoff).toEqual({
      enabled: true,
      live: true,
      text: '',
      url: 'https://example.com/contact',
    });
  });

  it('keeps numbers within a safe range', () => {
    const { site } = create({
      settings: {
        limits: { maxQuestionChars: 1e9, perSessionPerMinute: -5, maxAnswerTokens: 1.4 },
        privacy: { retentionDays: 0 },
      },
    });
    expect(site.settings.limits).toMatchObject({
      maxQuestionChars: 4000,
      perSessionPerMinute: 1,
      maxAnswerTokens: 100,
    });
    expect(site.settings.privacy.retentionDays).toBe(1);
  });

  it('knows time zones by their names', () => {
    const { sites, site } = create({ settings: { behavior: { timeZone: ' America/New_York ' } } });
    expect(site.settings.behavior.timeZone).toBe('America/New_York');
    for (const timeZone of ['Asia/Kolkata', 'Europe/Kyiv', 'UTC', '']) {
      const updated = sites.update(site.id, { settings: { behavior: { timeZone } } });
      expect(updated.settings.behavior.timeZone).toBe(timeZone);
    }
  });

  it('normalises path patterns', () => {
    const { site } = create({
      settings: {
        behavior: {
          hideOn: ['checkout/**', '', 'https://example.com/cart*'],
          pinned: [{ pattern: 'pricing', questions: ['多少钱？', ' '] }],
        },
      },
    });
    expect(site.settings.behavior.hideOn).toEqual(['/checkout/**', '/cart*']);
    expect(site.settings.behavior.pinned).toEqual([{ pattern: '/pricing', questions: ['多少钱？'] }]);
  });

  it.each([
    { appearance: { accent: 'red; background: url(//evil)' } },
    { appearance: { theme: 'neon' } },
    { appearance: { showBranding: 'yes' } },
    { appearance: 'x' },
    { behavior: { handoff: { url: 'javascript:alert(1)' } } },
    { behavior: { webhookUrl: 'file:///etc/passwd' } },
    { behavior: { hideOn: 'x' } },
    { behavior: { timeZone: 'Mars/Olympus' } },
    { behavior: { timeZone: '+08:00' } },
    { behavior: { timeZone: 8 } },
    { behavior: { starters: [1] } },
    { limits: { dailyTokenBudget: '5' } },
    { limits: { dailyTokenBudget: null } },
    [],
    'x',
  ])('refuses %j', (settings) => {
    const { sites, site } = create();
    expect(httpError(() => sites.update(site.id, { settings: settings as never })).code).toBe('bad_request');
    expect(sites.get(site.id)!.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('ignores unknown fields and prototype tricks', () => {
    const { db, sites, site } = create();
    sites.update(site.id, {
      settings: JSON.parse('{"__proto__":{"polluted":1},"extra":1,"limits":{"constructor":1,"pow":"off"}}'),
    });
    const row = db.prepare('SELECT settings FROM sites WHERE id = ?').get(site.id) as { settings: string };
    expect(JSON.parse(row.settings)).toEqual({ limits: { pow: 'off' } });
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
  });
});

describe('delete', () => {
  it('leaves nothing of the site behind, also not in the search index', () => {
    const { db, sites, usage, site } = create();
    db.prepare(
      `INSERT INTO documents (id, site_id, kind, title, content, content_hash, created_at, updated_at)
       VALUES ('d', ?, 'text', 't', 'c', '', 0, 0)`,
    ).run(site.id);
    db.prepare("INSERT INTO chunks (id, doc_id, site_id, ord, text) VALUES (7, 'd', ?, 0, 'c')").run(site.id);
    db.prepare("INSERT INTO chunks_fts (rowid, title, heading, body) VALUES (7, 't', '', 'c')").run();
    usage.add(site.id, { questions: 1 });
    sites.delete(site.id);
    for (const table of ['sites', 'documents', 'chunks', 'chunks_fts', 'usage_daily']) {
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
    // An answer that finishes afterwards must not fail.
    usage.add(site.id, { answered: 1 });
  });
});
