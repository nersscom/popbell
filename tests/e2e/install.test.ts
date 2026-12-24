/**
 * The promise of the README, end to end: the built server, a customer's website on another origin, one line of code.
 * Only the language model is a stand-in. Needs `npm run build` first.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMockLlm } from '../../scripts/mock-llm.mjs';
import type {
  AdminConversation,
  AdminDocument,
  AdminGap,
  AdminSite,
  CrawlJob,
  Page as List,
} from '../../src/shared/api.ts';
import { launchBrowser } from './browser.ts';
import { freePort } from './port.ts';

const PASSWORD = 'correct horse battery';
const PAGES: Record<string, { title: string; body: string }> = {
  '/': {
    title: '山雀自行车',
    body: '<h1>山雀自行车</h1><p>城市通勤自行车，全国 12 家门店可以试骑。</p><a href="/warranty">保修</a> <a href="/shipping">配送</a>',
  },
  '/warranty': {
    title: '保修政策',
    body: '<h1>保修政策</h1><h2>车架保修多久</h2><p>车架保修 10 年，电机和电池保修 3 年，刹车片等易损件不在保修范围内。</p><h2>怎么申请保修</h2><p>带上购买凭证到任一门店，检测约需 2 个工作日。</p>',
  },
  '/shipping': {
    title: '配送说明',
    body: '<h1>配送说明</h1><h2>运费</h2><p>整车包邮，偏远地区加收 80 元。</p><h2>送达时间</h2><p>付款后 5 天内送达，已预装 85%，到手只需装好车把和脚踏。</p>',
  },
};

let shop: Server;
let shopUrl: string;
/** Paths requested by Popbell itself. */
const fetchedByServer: string[] = [];
let llm: Awaited<ReturnType<typeof startMockLlm>>;
let child: ChildProcess;
let base: string;
let dataDir: string;
let browser: Browser;
let site: AdminSite;
let admin: { cookie: string; csrf: string };

beforeAll(async () => {
  if (!existsSync('dist/server.js')) throw new Error('Run `npm run build` first');
  let snippet = '';
  shop = createServer((req, res) => {
    const { pathname } = new URL(req.url!, 'http://x');
    if (/website assistant/.test(req.headers['user-agent'] ?? '')) fetchedByServer.push(pathname);
    const page = PAGES[pathname];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html lang="zh"><title>${page?.title}</title><main>${page?.body}</main>${snippet}</html>`,
    );
  });
  shopUrl = await listen(shop);
  llm = await startMockLlm({ delay: 40 });
  dataDir = mkdtempSync(join(tmpdir(), 'popbell-e2e-'));
  base = await startPopbell();

  const login = await fetch(`${base}/admin/api/login`, json({ password: PASSWORD }));
  admin = {
    cookie: login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
    csrf: '',
  };
  admin.csrf = (await api<{ csrf: string }>('GET', 'me')).csrf;
  site = await api<AdminSite>('POST', 'sites', { name: '山雀', baseUrl: shopUrl });
  await api('POST', `sites/${site.id}/crawl`, {});
  await until(async () => (await api<CrawlJob[]>('GET', `sites/${site.id}/crawls`))[0]?.status === 'done');
  // The one line of code.
  snippet = `<script src="${base}/popbell.js" data-site="${site.id}" async></script>`;
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
  child?.kill('SIGKILL');
  shop?.close();
  await llm?.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

describe('a website with the one-line embed', () => {
  it('answers about the current page, keeps streaming across a page change and shares one session', async () => {
    const visitor = await newVisitor();
    const page = await visitor.newPage();
    await page.goto(`${shopUrl}/warranty`);
    await open(page);
    // Suggestions come from this page's own headings.
    await expect.poll(() => page.locator('.panel').innerText()).toContain('车架保修多久');

    await ask(page, '车架保修多久？');
    await page.locator('.panel .a').first().waitFor();
    await page.waitForFunction(() => {
      const host = [...document.querySelectorAll('*')].find((el) => el.shadowRoot?.querySelector('.panel'));
      return (host?.shadowRoot?.querySelector('.a .md')?.textContent?.length ?? 0) > 2;
    });
    // The visitor leaves in the middle of the answer.
    await page.goto(`${shopUrl}/shipping`);
    const answer = page.locator('.panel .a').first();
    await expect.poll(() => answer.innerText(), { timeout: 15_000 }).toContain('10 年');
    expect(await page.locator('.panel .q').count()).toBe(1);

    const secondTab = await visitor.newPage();
    await secondTab.goto(shopUrl);
    await open(secondTab);
    await expect.poll(() => secondTab.locator('.panel .q').count()).toBe(1);
    await secondTab.locator('.panel .a .acts').waitFor(); // the first answer has ended
    await ask(secondTab, '付款后几天送到？');
    await expect
      .poll(() => secondTab.locator('.panel .a').last().innerText(), { timeout: 15_000 })
      .toContain('5 天');
    await expect.poll(() => page.locator('.panel .q').count()).toBe(2);

    const conversations = await api<List<AdminConversation>>('GET', `sites/${site.id}/conversations`);
    expect(conversations.items).toMatchObject([{ messages: 4, firstQuestion: '车架保修多久？' }]);
    await visitor.close();
  });

  it('turns an unanswered question into a FAQ that the next visitor gets at once', async () => {
    const question = '可以开专票吗？';
    const first = await newVisitor();
    const page = await first.newPage();
    await page.goto(shopUrl);
    await open(page);
    await ask(page, question);
    let gap: AdminGap | undefined;
    await until(async () => {
      gap = (await api<AdminGap[]>('GET', `sites/${site.id}/gaps?status=open`)).find(
        (g) => g.question === question,
      );
      return Boolean(gap);
    });
    await first.close();

    await api('POST', `gaps/${gap!.id}/answer`, { answer: '可以，在订单页填写税号，3 天内开出。' });
    const before = llm.requests.length;
    const second = await newVisitor();
    const next = await second.newPage();
    await next.goto(`${shopUrl}/shipping`);
    await open(next);
    await ask(next, question);
    await expect.poll(() => next.locator('.panel .a').innerText()).toContain('填写税号');
    expect(llm.requests.length).toBe(before);
    await second.close();
  });

  it('learns a new page the site links to, but never a private address a visitor opens', async () => {
    PAGES['/']!.body += '<a href="/rental">租车</a>';
    PAGES['/orders/9f8e7d'] = { title: '订单', body: '<h1>订单详情</h1><p>收货人王小明，已发货。</p>' };
    PAGES['/rental'] = {
      title: '租车',
      body: '<h1>租车服务</h1><h2>租车价格</h2><p>通勤车每天 45 元，押金 600 元，还车后当天退还。</p>',
    };
    const visitor = await newVisitor();
    const page = await visitor.newPage();
    await page.goto(`${shopUrl}/orders/9f8e7d`);
    await page.locator('.launch').waitFor();
    await page.goto(`${shopUrl}/rental`);
    await until(async () => {
      const documents = await api<List<AdminDocument>>('GET', `sites/${site.id}/documents`);
      return documents.items.some((d) => d.url?.endsWith('/rental'));
    });
    expect(fetchedByServer).toContain('/rental');
    expect(fetchedByServer).not.toContain('/orders/9f8e7d');
    await visitor.close();
  });

  it('refuses other websites and requests without a session', async () => {
    const page = { url: shopUrl, title: '' };
    const from = (origin: string, path: string, body: object) =>
      fetch(`${base}/v1/${path}`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });
    const foreign = await from('https://thief.example', 'boot', { site: site.id, page, lang: 'zh' });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    const noProof = await from(shopUrl, 'session', { site: site.id, page, lang: 'zh' });
    expect(((await noProof.json()) as { error: { code: string } }).error.code).toBe('challenge_required');
    const forged = await from(shopUrl, 'ask', {
      token: 'x.y.z',
      text: '你好',
      clientId: crypto.randomUUID(),
      page,
      lang: 'zh',
    });
    expect(forged.status).toBe(401);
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
      POPBELL_LLM_PROVIDER: 'openai',
      POPBELL_LLM_BASE_URL: `${llm.url}/v1`,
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

async function until(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100)))
    if (await check()) return;
  throw new Error('Timed out');
}

async function newVisitor(): Promise<BrowserContext> {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } });
  // The shadow root is closed for host scripts; the test needs to look inside.
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
  });
  return context;
}

async function open(page: Page): Promise<void> {
  await page.locator('.launch').click();
  await page.locator('.panel textarea').waitFor();
}

async function ask(page: Page, text: string): Promise<void> {
  await page.locator('.panel textarea').fill(text);
  await page.locator('.panel textarea').press('Enter');
}
