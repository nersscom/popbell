/**
 * The chat page as visitors meet it: from a link, in an app's web view, in a frame. The built server and a customer's
 * website; only the language model and the app around the page are stand-ins. Needs `npm run build` first.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContextOptions, FrameLocator, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startMockLlm } from '../../scripts/mock-llm.mjs';
import type {
  AdminConversation,
  AdminSite,
  ChannelStatus,
  CrawlJob,
  DeepPartial,
  IdentitySecret,
  Page as List,
  SiteSettings,
} from '../../src/shared/api.ts';
import { BROWSER, launchBrowser } from './browser.ts';
import { freePort } from './port.ts';

const PASSWORD = 'correct horse battery';
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
};
const DESKTOP: BrowserContextOptions = { viewport: { width: 1280, height: 860 } };

const PAGES: Record<string, string> = {
  '/': '<title>山雀自行车</title><main><h1>山雀自行车</h1><p>城市通勤自行车，全国 12 家门店可以试骑。</p><a href="/warranty">保修</a></main>',
  '/warranty': `<title>保修政策 - 山雀自行车</title><main><h1>保修政策</h1><div style="height:1800px"></div><h2>车架保修多久</h2>
    <p>车架保修 10 年，<b>电机</b>和电池保修 3 年，刹车片等易损件不在保修范围内。</p>
    <h2>怎么申请保修</h2><p>带上购买凭证到任一门店，检测约需 2 个工作日。</p></main>`,
};

let shop: Server;
/** One of the allowed websites, and one that is not. Both lead to the same pages. */
let shopUrl: string;
let strangerUrl: string;
let llm: Awaited<ReturnType<typeof startMockLlm>>;
/** The way to the model. It takes as long as `thinking`. */
let gate: Server;
let gateUrl: string;
let thinking = Promise.resolve();
let child: ChildProcess;
let base: string;
let dataDir: string;
let browser: Browser;
let site: AdminSite;
let admin: { cookie: string; csrf: string };

beforeAll(async () => {
  if (!existsSync('dist/server.js')) throw new Error('Run `npm run build` first');
  shop = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://x');
    const html =
      pathname === '/frame'
        ? `<title>帮助</title><script>
             window.heard = [];
             addEventListener('message', (e) => heard.push([e.origin, e.data]));
           </script><iframe src="${searchParams.get('src')}" style="width:400px;height:600px;border:0"></iframe>`
        : PAGES[pathname];
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="zh">${html ?? ''}</html>`);
  });
  const { port } = new URL(await listen(shop));
  shopUrl = `http://www.example.test:${port}`;
  strangerUrl = `http://docs.example.test:${port}`;
  llm = await startMockLlm({ delay: 5 });
  gate = createServer(async (req, res) => {
    await thinking;
    const { method, headers } = req;
    const onward = request(`${llm.url}${req.url}`, { method, headers }, (answer) => {
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    onward.on('error', () => res.destroy());
    req.pipe(onward);
  });
  gateUrl = await listen(gate);
  dataDir = mkdtempSync(join(tmpdir(), 'popbell-e2e-'));
  base = await startPopbell();
  const login = await fetch(`${base}/admin/api/login`, json({ password: PASSWORD }));
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]);
  admin = { cookie: cookie.join('; '), csrf: ((await login.json()) as { csrf: string }).csrf };

  // The server cannot resolve the names that only the browser knows.
  const local = `http://127.0.0.1:${port}`;
  site = await api<AdminSite>('POST', 'sites', { name: '山雀自行车', baseUrl: local });
  await api('POST', `sites/${site.id}/crawl`, {});
  await until(async () => (await api<CrawlJob[]>('GET', `sites/${site.id}/crawls`))[0]?.status === 'done');
  await api('PATCH', `sites/${site.id}`, { allowedOrigins: [local, shopUrl] });
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  child?.kill('SIGKILL');
  shop?.close();
  gate?.close();
  await llm?.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => configure({ channels: { page: true }, appearance: { theme: 'auto', accent: 'auto' } }));

describe('the chat page', () => {
  it.each([
    ['a phone', PHONE],
    ['a desktop', DESKTOP],
  ])('answers on %s, and unfolds the source in place', async (_name, options) => {
    const { page, close } = await visit('', options);
    const panel = page.locator('main.page');
    const { width, height } = page.viewportSize()!;
    expect(await panel.boundingBox()).toMatchObject({ x: 0, y: 0, width, height });
    expect(await page.title()).toBe('山雀自行车');
    // Nothing of what belongs to a window in front of a website.
    expect(await page.locator('.launch:visible, .size, [role=dialog]').count()).toBe(0);
    expect(await page.getByRole('button', { name: '关闭' }).count()).toBe(0);

    await ask(page, '车架保修多久？');
    await expect.poll(() => page.locator('.a').innerText()).toContain('10 年');
    const source = page.locator('.src button').first();
    expect(await source.getAttribute('aria-expanded')).toBe('false');
    await source.click();
    const mark = page.locator('.quote:visible mark');
    expect(await mark.innerText()).toContain('车架保修 10 年');
    expect(await mark.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 224, 138)');
    expect(page.url()).toContain(`/chat/${site.id}`);
    // Text and field stay in a column that is easy to read.
    const column = (await page.locator('.a').boundingBox())!;
    expect(column.width).toBeLessThanOrEqual(720);
    expect(Math.abs(column.x * 2 + column.width - width)).toBeLessThan(20);
    expect(await sidewaysScroll(page)).toBe(0);
    await close();
  });

  it.each([
    ['a phone', PHONE],
    ['a desktop', DESKTOP],
  ])('shows on %s that it is at work while the model takes its time', async (_name, options) => {
    let answer = () => {};
    thinking = new Promise((resolve) => {
      answer = resolve;
    });
    const { page, close } = await visit('', options);
    const status = page.locator('.status:visible');
    // Another question than elsewhere: an answer that the server has kept needs no model.
    await ask(page, `电池保修多久？用在${_name}上`);
    await status.locator('.dots').waitFor();
    await expect.poll(() => status.innerText()).toBe('正在思考怎么回答');
    await expect.poll(() => status.innerText()).toBe('这次花的时间比平时长。');
    // The server has turned to the next way of answering by now, or still waits: the sign stays until there is text.
    answer();
    await page.locator('.a .acts').waitFor();
    expect(await status.count()).toBe(0);
    expect(await page.locator('.a').innerText()).toContain('3 年');
    await close();
  });

  it('opens the original at the passage, in a new tab', async () => {
    const { page, close } = await visit('', DESKTOP);
    await ask(page, '车架保修多久？');
    await page.locator('.src button').first().click();
    const [tab] = await Promise.all([page.waitForEvent('popup'), page.locator('.quote:visible a').click()]);
    await tab.waitForLoadState();
    expect(new URL(tab.url()).pathname).toBe('/warranty');
    // The browser has scrolled there by itself.
    await expect.poll(() => tab.evaluate(() => scrollY)).toBeGreaterThan(500);
    expect(await tab.evaluate(() => document.referrer)).toBe('');
    await close();
  });

  it('takes the page, the question and the variables from its address', async () => {
    const query = new URLSearchParams({
      title: '通勤 5 号',
      ask: '这个车架保修多久？',
      'var.member': '金卡会员',
    });
    const { page, close } = await visit(`?${query}`, PHONE);
    await expect.poll(() => page.locator('.q').innerText()).toContain('这个车架保修多久？');
    await expect.poll(() => page.locator('.a').innerText()).toContain('10 年');
    expect(await page.locator('.now').innerText()).toContain('通勤 5 号');
    const prompt = JSON.stringify(llm.requests.at(-1));
    expect(prompt).toContain('通勤 5 号');
    expect(prompt).toContain('金卡会员');
    // A reload shows the conversation and does not ask again.
    expect(page.url()).not.toContain('ask=');
    await page.reload();
    await page.locator('.a').waitFor();
    expect(await page.locator('.q').count()).toBe(1);
    await close();
  });

  it('follows the theme of the address, then of the device', async () => {
    const colour = (page: Page) =>
      page.locator('main.page').evaluate((el) => getComputedStyle(el).backgroundColor);
    const dark = await visit('?theme=dark', PHONE);
    expect(await colour(dark.page)).toBe('rgb(28, 28, 29)');
    await dark.close();
    const device = await visit('', { ...PHONE, colorScheme: 'dark' });
    expect(await colour(device.page)).toBe('rgb(28, 28, 29)');
    await device.page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => colour(device.page)).toBe('rgb(255, 255, 255)');
    await device.close();
    await configure({ appearance: { theme: 'dark' } });
    const forced = await visit('?theme=light', PHONE);
    expect(await colour(forced.page)).toBe('rgb(255, 255, 255)');
    await forced.close();
  });

  it('keeps the question field above the keyboard, also where that only covers the page', async () => {
    // Safari shrinks and moves the visual viewport, and leaves the window as it is.
    const { page, close } = await visit('', PHONE, () => {
      const viewport = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { value: viewport });
    });
    await page.evaluate(() => {
      Object.assign(window.visualViewport!, { height: 470, offsetTop: 60 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    const bottom = async () => {
      const { y, height } = (await page.locator('.box').boundingBox())!;
      return y + height;
    };
    await expect.poll(bottom).toBeLessThanOrEqual(60 + 470);
    expect((await page.locator('.head').boundingBox())!.y).toBe(60);
    expect(await page.locator('.fine').isVisible()).toBe(true);
    await close();
  });

  // A screen in a shop: the browser deletes what is stored and loads the page again before the next customer. The
  // tab stays, and with it the copy of the conversation that is there to show it at once after a reload.
  it('shows nothing of the last conversation once the browser has deleted it', async () => {
    const { page, close } = await visit('', {});
    await ask(page, '车架保修多久？');
    await expect.poll(() => page.locator('.a').innerText()).toContain('10 年');
    await page.reload();
    await expect.poll(() => page.locator('.a').innerText()).toContain('10 年');

    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.locator('main.page textarea').waitFor();
    expect(await page.locator('.a').count()).toBe(0);
    await page.waitForTimeout(800);
    expect(await page.locator('main.page').innerText()).not.toContain('10 年');
    await close();
  });

  it('says so when it is switched off, and when the server cannot be reached', async () => {
    await configure({ channels: { page: false } });
    const context = await newContext(PHONE);
    const page = await context.newPage();
    const res = await page.goto(`${base}/chat/${site.id}`);
    expect(res!.status()).toBe(404);
    expect(await page.locator('h1').innerText()).toBe('这个页面现在打不开');
    await configure({ channels: { page: true } });
    await page.route('**/v1/boot', (route) => route.abort());
    await page.goto(`${base}/chat/${site.id}`);
    const excuse = page.locator('#popbell-down');
    await expect.poll(() => excuse.innerText()).toContain('暂时连不上助手');
    // It does not depend on the script, and goes away with the first answer of the server.
    await page.unroute('**/v1/boot');
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await page.locator('main.page textarea').waitFor();
    expect(await excuse.isHidden()).toBe(true);
    await context.close();
  });
});

describe('inside an app', () => {
  it('sends links, news and the wish to close to the app', async () => {
    const { page, close } = await visit('', PHONE, () => {
      const heard: string[] = [];
      Object.assign(window, { heard, PopbellHost: { postMessage: (m: string) => heard.push(m) } });
    });
    const heard = () =>
      page.evaluate(() => (window as unknown as { heard: string[] }).heard.map((m) => JSON.parse(m)));
    await expect.poll(heard).toEqual([{ source: 'popbell', type: 'ready' }]);
    await ask(page, '车架保修多久？');
    await page.locator('.src button').first().click();
    await page.locator('.quote:visible a').click();
    await page.getByRole('button', { name: '关闭' }).click();
    const [, open, closing] = await heard();
    expect(open).toMatchObject({ source: 'popbell', type: 'open' });
    expect(open.url).toMatch(/\/warranty#:~:text=/);
    expect(closing).toEqual({ source: 'popbell', type: 'close' });
    // The app decides what happens. Shown again, the conversation is still there.
    expect(page.context().pages()).toHaveLength(1);
    expect(await page.locator('.a').isVisible()).toBe(true);
    await close();
  });

  it('knows who has signed in, and brings their conversation back on another device', async () => {
    const { secret } = await api<IdentitySecret>('GET', `sites/${site.id}/identity`);
    const as = (sub: string) => `#identity=${sign({ sub, name: '林晓雨' }, secret)}`;
    const phone = await visit(as('user-7'), PHONE);
    expect(phone.page.url()).not.toContain('identity');
    await ask(phone.page, '车架保修多久？');
    await phone.page.locator('.a .acts').waitFor();
    const { items } = await api<List<AdminConversation>>('GET', `sites/${site.id}/conversations`);
    expect(items[0]).toMatchObject({ channel: 'page', user: { id: 'user-7', name: '林晓雨' } });

    const tablet = await visit(as('user-7'), DESKTOP);
    await expect.poll(() => tablet.page.locator('.q').count()).toBe(1);
    // Someone else on the same device, and then nobody.
    await tablet.page.goto(`${base}/chat/${site.id}${as('user-8')}`);
    await expect.poll(() => tablet.page.locator('.q').count()).toBe(0);
    await tablet.close();

    const nobody = await phone.page.context().newPage();
    await nobody.goto(`${base}/chat/${site.id}`);
    await nobody.locator('.hello').waitFor();
    expect(await nobody.locator('.q').count()).toBe(0);
    await phone.close();
  });

  it('keeps what was said before away from whoever is in the link, and says who that is', async () => {
    const { secret } = await api<IdentitySecret>('GET', `sites/${site.id}/identity`);
    const as = (claims: object) => `#identity=${sign(claims, secret)}`;
    const mallory = { sub: 'mallory', name: '<img src=x>Mallory' };
    const { page, close } = await visit('', PHONE);
    const who = page.locator('.who');
    await ask(page, '车架保修多久？');
    await page.locator('.a .acts').waitFor();
    expect(await who.isVisible()).toBe(false);

    // The link of a stranger, first while the page is open and then in another tab.
    await page.evaluate((hash) => {
      location.hash = hash;
    }, as(mallory));
    await who.getByText('以 <img src=x>Mallory 的身份登录', { exact: true }).waitFor();
    expect(await page.locator('.q').count()).toBe(0);
    const { items } = await api<List<AdminConversation>>('GET', `sites/${site.id}/conversations`);
    expect(items[0]).toMatchObject({ user: null });

    await ask(page, '怎么申请保修？');
    await page.locator('.a .acts').waitFor();
    // Loaded again, the page still says it, and the conversation is still there.
    await page.reload();
    await page.locator('.q').waitFor();
    await who.getByText('Mallory').waitFor();
    // Signed out, the visitor is on their own again.
    await page.evaluate(() => {
      location.hash = 'identity=';
    });
    await who.waitFor({ state: 'hidden' });
    expect(await page.locator('.q').count()).toBe(0);

    await ask(page, '车架保修多久？');
    await page.locator('.a .acts').waitFor();
    const link = await page.context().newPage();
    await link.goto(`${base}/chat/${site.id}?lang=en${as({ sub: 'mallory' })}`);
    await link.locator('.who').getByText('You are signed in', { exact: true }).waitFor();
    await link.locator('.q', { hasText: '怎么申请保修？' }).waitFor();
    // The other tab shares the conversation from now on, so it has to say so as well.
    await who.waitFor();
    expect(await page.locator('.q', { hasText: '车架保修多久？' }).count()).toBe(0);

    // Somebody whom the server does not know is not signed in.
    await link.evaluate(
      (hash) => {
        location.hash = hash;
      },
      `#identity=${sign({ sub: 'trudy', name: 'Trudy' }, 'another secret')}`,
    );
    await link.locator('.hello').waitFor();
    await link.locator('.who').waitFor({ state: 'hidden' });
    await close();
  });

  it('keeps a new conversation apart from a link that is still open in another tab', async () => {
    const { secret } = await api<IdentitySecret>('GET', `sites/${site.id}/identity`);
    const { page, close } = await visit('', PHONE);
    await page.locator('.hello').waitFor();
    const link = await page.context().newPage();
    await link.goto(`${base}/chat/${site.id}#identity=${sign({ sub: 'mallory', name: 'Mallory' }, secret)}`);
    await link.locator('.who').getByText('Mallory').waitFor();
    await ask(page, '怎么申请保修？');
    await page.locator('.a .acts').waitFor();
    await page.getByRole('button', { name: '更多' }).click();
    await page.getByRole('menuitem', { name: '新对话' }).click();
    await page.getByRole('button', { name: '重新开始' }).click();
    await page.locator('.hello').waitFor();

    await ask(page, '车架保修多久？');
    await page.locator('.a .acts').waitFor();
    // The tab with the link follows the answer. That must not make the conversation Mallory's.
    await link.locator('.a .acts').waitFor();
    await link.locator('.who').waitFor({ state: 'hidden' });
    expect(await page.locator('.who').isVisible()).toBe(false);
    const { items } = await api<List<AdminConversation>>('GET', `sites/${site.id}/conversations`);
    expect(items[0]).toMatchObject({ user: null });
    await ask(page, '怎么申请保修？');
    await expect.poll(() => page.locator('.q').count()).toBe(2);
    await close();
  });
});

// WebKit cannot be told where the names of the two websites lead.
describe.skipIf(BROWSER === 'webkit')('in a frame', () => {
  const embed = (from: string) =>
    `${from}/frame?src=${encodeURIComponent(`${base}/chat/${site.id}?lang=zh`)}`;

  it('works on an allowed website, and tells it when the visitor wants to close', async () => {
    const context = await newContext(DESKTOP);
    const page = await context.newPage();
    await page.goto(embed(shopUrl));
    const frame = page.frameLocator('iframe');
    await ask(frame, '车架保修多久？');
    await expect.poll(() => frame.locator('.a').innerText()).toContain('10 年');
    await frame.getByRole('button', { name: '关闭' }).click();
    const heard = () => page.evaluate(() => (window as unknown as { heard: [string, string][] }).heard);
    await expect.poll(async () => (await heard()).length).toBe(2);
    expect((await heard()).map(([origin, data]) => [origin, JSON.parse(data).type])).toEqual([
      [base, 'ready'],
      [base, 'close'],
    ]);
    // Links do not take the place of the assistant.
    await frame.locator('.src button').first().click();
    const [tab] = await Promise.all([page.waitForEvent('popup'), frame.locator('.quote:visible a').click()]);
    expect(tab.url()).toContain('/warranty');
    await context.close();

    const { seen } = await api<ChannelStatus>('GET', `sites/${site.id}/channels`);
    expect(seen.map(({ channel }) => channel)).toContain('page');
  });

  it('tells the website about news while it is out of sight', async () => {
    await configure({ behavior: { handoff: { enabled: true, live: true } } });
    const console = new AbortController();
    await fetch(`${base}/admin/api/live/stream`, {
      headers: { cookie: admin.cookie },
      signal: console.signal,
    });
    await api('PUT', 'live/available', { on: true });
    const context = await newContext(DESKTOP);
    const page = await context.newPage();
    await page.goto(embed(shopUrl));
    const frame = page.frameLocator('iframe');
    await ask(frame, '车架保修多久？');
    await frame.locator('.a .acts').waitFor();
    const { items } = await api<List<AdminConversation>>('GET', `sites/${site.id}/conversations`);

    const hide = (isHidden: boolean) =>
      page.locator('iframe').evaluate((el, value) => el.toggleAttribute('hidden', value), isHidden);
    const news = () =>
      page.evaluate(() =>
        (window as unknown as { heard: [string, string][] }).heard
          .map(([, data]) => JSON.parse(data))
          .filter(({ type }) => type === 'unread')
          .map(({ count }) => count),
      );
    await hide(true);
    await page.waitForTimeout(300);
    await api('POST', `conversations/${items[0]!.id}/claim`);
    const clientId = crypto.randomUUID();
    await api('POST', `conversations/${items[0]!.id}/messages`, { text: '你好，我是小王。', clientId });
    // Someone has joined, and has said something.
    await expect.poll(news).toEqual([1, 2]);
    await hide(false);
    await expect.poll(news).toEqual([1, 2, 0]);
    expect(await frame.locator('.p').innerText()).toContain('我是小王');
    await context.close();
    console.abort();
  });

  it('stays empty on any other website', async () => {
    const context = await newContext(DESKTOP);
    const page = await context.newPage();
    const requests: string[] = [];
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));
    const answer = page.waitForResponse((response) => response.url().includes('/chat/'));
    // Firefox never finishes loading the page around a frame that it refuses.
    await page.goto(embed(strangerUrl), { waitUntil: 'commit' });
    expect((await answer).headers()['content-security-policy']).toContain('frame-ancestors');
    // The allowed website shows the field much sooner.
    await page.waitForTimeout(1500);
    expect(requests).not.toContain('/popbell.js');
    await context.close();
  });
});

// ------------------------------------------------------------- helpers

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

async function startPopbell(): Promise<string> {
  const port = String(await freePort());
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server.js'], {
    env: {
      PATH: process.env.PATH,
      POPBELL_HOST: '127.0.0.1',
      POPBELL_PORT: port,
      POPBELL_DATA_DIR: dataDir,
      POPBELL_ADMIN_PASSWORD: PASSWORD,
      POPBELL_ALLOW_PRIVATE_NETWORK: '1',
      POPBELL_TRUST_PROXY: '1',
      POPBELL_LLM_PROVIDER: 'openai',
      POPBELL_LLM_BASE_URL: `${gateUrl}/v1`,
      POPBELL_LLM_MODEL: 'mock',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const url = `http://127.0.0.1:${port}`;
  await until(() =>
    fetch(`${url}/healthz`).then(
      (r) => r.ok,
      () => false,
    ),
  );
  return url;
}

const json = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function api<T>(method: string, path: string, body?: object): Promise<T> {
  const res = await fetch(`${base}/admin/api/${path}`, {
    ...(body ? json(body) : {}),
    method,
    headers: { 'content-type': 'application/json', cookie: admin.cookie, 'x-popbell-csrf': admin.csrf },
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

const configure = (settings: DeepPartial<SiteSettings>) => api('PATCH', `sites/${site.id}`, { settings });

async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100)))
    if (await check()) return;
  throw new Error('Timed out');
}

let visitors = 0;

async function newContext(options: BrowserContextOptions, prepare?: () => void) {
  // Each visitor has an address of their own. Together they would soon run into the limit for one network.
  const extraHTTPHeaders = { 'x-forwarded-for': `203.0.113.${++visitors}` };
  const context = await browser.newContext({ locale: 'zh-CN', extraHTTPHeaders, ...options });
  // The shadow root is closed for scripts; the test needs to look inside.
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
  });
  if (prepare) await context.addInitScript(prepare);
  return context;
}

/** Opens the chat page as a new visitor. `prepare` runs before it, as the app around it would. */
async function visit(rest: string, options: BrowserContextOptions, prepare?: () => void) {
  const context = await newContext(options, prepare);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(String(err)));
  // Safari says the first about every page that sets it, and goes on. The second asks for a proof of work.
  const isHarmless = (text: string) => /interactive-widget|status of 403/.test(text);
  page.on('console', (m) => m.type() === 'error' && !isHarmless(m.text()) && problems.push(m.text()));
  await page.goto(`${base}/chat/${site.id}${rest}`);
  await page.locator('main.page textarea').waitFor();
  const close = async () => {
    await context.close();
    expect(problems).toEqual([]);
  };
  return { page, close };
}

async function ask(page: Page | FrameLocator, text: string): Promise<void> {
  await page.locator('main.page textarea').fill(text);
  await page.locator('main.page textarea').press('Enter');
}

const sidewaysScroll = (page: Page) =>
  page.evaluate(() => {
    const roots = [...document.querySelectorAll('*')].map((el) => el.shadowRoot).filter((root) => !!root);
    const boxes = roots.flatMap((root) => [...root.querySelectorAll('.panel, .list')]);
    return Math.max(...boxes.map((el) => el.scrollWidth - el.clientWidth));
  });

function sign(claims: object, secret: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 600;
  const text = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ exp, ...claims })}`;
  return `${text}.${createHmac('sha256', secret).update(text).digest('base64url')}`;
}
