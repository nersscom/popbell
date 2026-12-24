import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listSeen, recordSeen } from '../../../src/server/channels/seen.ts';
import { chatPage } from '../../../src/server/routes/chat-page.ts';
import type { AdminConversation, ChannelStatus, Page, WidgetTexts } from '../../../src/shared/api.ts';
import { ORIGIN } from '../chat/fakes.ts';
import { APP_ID, CHAT_PAGE, CONSOLE, SERVER, start, WEBSITE, WECHAT, type World } from './world.ts';

let world: World;
beforeEach(async () => {
  world = await start();
});
afterEach(() => world.stop());

describe('a WeChat mini program', () => {
  it('talks to the assistant without an Origin', async () => {
    const page = { url: 'pages/product/index?id=12', title: '海盐可颂', vars: { member: '金卡' } };
    const token = await world.visit(WECHAT, page);
    const { status, stream } = await world.ask(token, '这个几天内可以退货', WECHAT, page);
    expect(status).toBe(200);
    expect(stream).toContain('"type":"done"');
    expect(world.sessionOf(token)).toMatchObject({ channel: 'wechat', first_page_url: null });

    // Its pages have no website address, but what they are about still reaches the model.
    const prompt = JSON.stringify(world.llm.requests);
    expect(prompt).toContain('海盐可颂');
    expect(prompt).toContain('金卡');
    expect(prompt).not.toContain('pages/product');
  });

  it('may only use the site that lists its AppID', async () => {
    const other = { referer: 'https://servicewechat.com/wxffffffffffffffff/1/page-frame.html' };
    for (const headers of [other, {}, { referer: 'https://servicewechat.com/' }, { referer: `${ORIGIN}/` }]) {
      const { status, body } = await world.call('boot', { site: world.site.id, page: {} }, headers);
      expect([status, body.error.code]).toEqual([403, 'origin_not_allowed']);
    }
    // A website cannot pass for a mini program: a browser always names its origin.
    const { status } = await world.call(
      'boot',
      { site: world.site.id, page: {} },
      { ...WECHAT, origin: 'https://evil.example' },
    );
    expect(status).toBe(403);
    world.sites.update(world.site.id, { settings: { channels: { wechat: [] } } });
    expect((await world.call('boot', { site: world.site.id, page: {} }, WECHAT)).status).toBe(403);
  });

  it('is found by its AppID when the program names no site', async () => {
    const { status, body } = await world.call('boot', { page: {} }, WECHAT);
    expect(status).toBe(200);
    expect(body.challenge).toBeDefined();
  });
});

describe('where the assistant is in use', () => {
  const boot = (headers?: Record<string, string>) =>
    world.call('boot', { site: world.site.id, page: {} }, headers);

  it('shows owners each website, the chat page and mini programs', async () => {
    for (const headers of [WEBSITE, CHAT_PAGE, WECHAT, WEBSITE]) await boot(headers);
    // Neither a trial in the console nor strangers count.
    await boot(CONSOLE);
    await boot({ origin: 'https://evil.example' });
    const { seen } = await (await world.owner()).ok<ChannelStatus>('GET', `sites/${world.site.id}/channels`);
    expect(seen.map(({ channel, source }) => `${channel} ${source}`).sort()).toEqual([
      'page ',
      `web ${ORIGIN}`,
      `wechat ${APP_ID}`,
    ]);
    expect(seen[0]!.firstAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it('writes at most once an hour, and keeps the 50 latest sources', () => {
    const { db, site } = world;
    const web = { channel: 'web', source: ORIGIN } as const;
    recordSeen(db, site.id, web, 1000);
    recordSeen(db, site.id, web, 1000 + 3_599_999);
    expect(listSeen(db, site.id)).toEqual([{ ...web, firstAt: 1000, lastAt: 1000 }]);
    recordSeen(db, site.id, web, 1000 + 3_600_000);
    expect(listSeen(db, site.id)).toEqual([{ ...web, firstAt: 1000, lastAt: 3_601_000 }]);
    recordSeen(db, site.id, { channel: 'page', source: '' }, 5);
    for (let i = 0; i < 60; i++) {
      recordSeen(db, site.id, { channel: 'web', source: `https://a${i}.example.com` }, 4_000_000 + i);
    }
    const all = listSeen(db, site.id);
    expect(all).toHaveLength(51);
    expect(all[0]!.source).toBe('https://a59.example.com');
    expect(all.at(-1)!.channel).toBe('page');
  });

  it('notes in each conversation how the visitor came', async () => {
    const tokens = [await world.visit(CHAT_PAGE), await world.visit(CONSOLE)];
    expect(tokens.map((token) => world.sessionOf(token).channel)).toEqual(['page', 'web']);
    await world.ask(tokens[0]!, '几天内可以退货', CHAT_PAGE);
    const owner = await world.owner();
    const { items } = await owner.ok<Page<AdminConversation>>('GET', `sites/${world.site.id}/conversations`);
    expect(items[0]).toMatchObject({ channel: 'page', user: null });
  });
});

describe('the chat page', () => {
  const open = (path: string, headers: Record<string, string> = {}) =>
    world.app.request(`${SERVER}/chat/${path}`, { headers });

  it('has a strict policy, and may be framed by the allowed websites only', async () => {
    world.sites.update(world.site.id, { allowedOrigins: [ORIGIN, 'https://*.example.org'] });
    const res = await open(world.site.id);
    expect(res.status).toBe(200);
    const policy = res.headers.get('content-security-policy')!;
    const html = await res.text();
    const nonce = /nonce="([^"]+)"/.exec(html)![1]!;
    expect(policy.split('; ')).toEqual([
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "img-src 'self' data:",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors 'self' ${ORIGIN} https://*.example.org`,
    ]);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('x-frame-options')).toBeNull();
    // A new nonce each time, so the page is never stored.
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await (await open(world.site.id)).text()).not.toContain(nonce);
  });

  it('lets WeChat load its own script, and nobody else', async () => {
    const policy = async (agent: string) =>
      (await open(world.site.id, { 'user-agent': agent })).headers.get('content-security-policy');
    expect(await policy('Mozilla/5.0 (iPhone) MicroMessenger/8.0.50 miniProgram/wx01')).toContain(
      'https://res.wx.qq.com/open/js/jweixin-1.3.2.js;',
    );
    expect(await policy('Mozilla/5.0 (iPhone) Safari')).not.toContain('qq.com');
  });

  it('takes its title, language and colours from the settings and the address', async () => {
    const appearance = { title: '"><img src=x>', accent: '#b4541a', theme: 'auto' } as const;
    world.sites.update(world.site.id, { settings: { appearance } });
    const page = async (path: string, headers?: Record<string, string>) =>
      (await open(`${world.site.id}${path}`, headers)).text();
    const html = await page('?theme=dark', { 'accept-language': 'zh-CN,zh;q=0.9' });
    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain('<title>&quot;&gt;&lt;img src=x&gt;</title>');
    expect(html).toContain('<meta name="theme-color" content="#b4541a">');
    expect(html).toContain('<meta name="color-scheme" content="dark">');
    expect(await page('?lang=en"><script>', { 'accept-language': 'zh' })).toContain('<html lang="zh-CN">');
    expect(await page('?lang=en', { 'accept-language': 'zh' })).toContain('<html lang="en">');
    world.sites.update(world.site.id, { settings: { appearance: { lang: 'zh' } } });
    expect(await page('')).toContain('<html lang="zh-CN">');
  });

  it('leaves the language to the window unless the address names one', async () => {
    const page = async (query: string) =>
      (await open(`${world.site.id}${query}`, { 'accept-language': 'ja' })).text();
    expect(await page('')).not.toContain('data-lang');
    expect(await page('?lang=ja')).toContain('data-lang="ja"');
    expect(await page('?lang=zh-TW')).toContain('data-lang="zh-Hant"');
    expect(await page('?lang=xx')).not.toContain('data-lang');
  });

  it('has its own texts in a language that an add-on brings, and stays up without it', async () => {
    const asked: string[] = [];
    let words: WidgetTexts | undefined = {
      lang: 'fr',
      dir: 'ltr',
      texts: { 'page.down': 'Assistant <injoignable>', 'page.reload': 'Recharger' },
    };
    let isActive = true;
    const boot = (_site: unknown, tag: string) => {
      asked.push(tag);
      if (!words) throw new Error('broken');
      return { words };
    };
    const extension = { name: 'test', isActive: () => isActive, boot };
    const app = chatPage({ sites: world.sites, log: world.log, extension });
    const page = async (query = '') =>
      (
        await app.request(`/${world.site.id}${query}`, { headers: { 'accept-language': 'fr-CA,en;q=0.5' } })
      ).text();
    const html = await page();
    expect(html).toContain('<html lang="fr">');
    expect(html).toContain('<p>Assistant &lt;injoignable&gt;</p><p><a href="">Recharger</a></p>');
    // What the add-on does not have is English.
    expect(html).toContain('Turn on JavaScript');
    await page('?lang=de');
    expect(asked).toEqual(['fr', 'de']);
    isActive = false;
    expect(await page()).toContain('<html lang="en">');
    isActive = true;
    words = undefined;
    expect(await page()).toContain('<html lang="en">');
  });

  it('is an ordinary 404 page when it is switched off or unknown', async () => {
    world.sites.update(world.site.id, { settings: { channels: { page: false } } });
    const [off, unknown] = [await open(world.site.id), await open('nope')];
    const [first, second] = [await off.text(), await unknown.text()];
    const plain = (html: string) => html.replace(/nonce="[^"]+"/g, '');
    expect([off.status, unknown.status]).toEqual([404, 404]);
    expect(off.headers.get('content-type')).toContain('text/html');
    expect(plain(first)).toBe(plain(second));
    expect(first).not.toContain('<script');
    expect(first).toContain('This page is not available');
    expect(await (await open('nope', { 'accept-language': 'zh-CN' })).text()).toContain('这个页面现在打不开');
  });
});

describe('files that prove who owns the domain', () => {
  const FILE = { name: 'WW_verify_a1B2c3.txt', content: 'a1B2c3\n' };

  it('serves them as plain text at the root', async () => {
    const owner = await world.owner();
    expect(await owner.ok('PUT', 'system/verify-files', { files: [FILE] })).toEqual({ files: [FILE] });
    expect(await owner.ok('GET', 'system/verify-files')).toEqual({ files: [FILE] });
    const res = await world.app.request(`${SERVER}/${FILE.name}`);
    expect(await res.text()).toBe(FILE.content);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await world.app.request(`${SERVER}/other.txt`)).status).toBe(404);
    await owner.ok('PUT', 'system/verify-files', { files: [] });
    expect((await world.app.request(`${SERVER}/${FILE.name}`)).status).toBe(404);
  });

  it.each([
    ['another type', [{ ...FILE, name: 'popbell.js' }]],
    ['a path', [{ ...FILE, name: '../a.txt' }]],
    ['a long text', [{ ...FILE, content: 'x'.repeat(501) }]],
    ['no text', [{ ...FILE, content: ' ' }]],
    ['binary data', [{ ...FILE, content: 'a\u0000b' }]],
    ['the same name twice', [FILE, FILE]],
    ['six files', Array.from({ length: 6 }, (_, i) => ({ ...FILE, name: `${i}.txt` }))],
    ['no list', FILE],
    ['an empty entry', [null]],
  ])('refuses %s', async (_name, files) => {
    const owner = await world.owner();
    expect((await owner.send('PUT', 'system/verify-files', { files })).status).toBe(400);
    expect(await owner.ok('GET', 'system/verify-files')).toEqual({ files: [] });
  });
});
