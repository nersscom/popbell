/**
 * The console of the built server in a browser, with the demo website and without a model. Needs `npm run build` first.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { en } from '../../src/admin/i18n/en.ts';
import { zh } from '../../src/admin/i18n/zh.ts';
import type {
  AdminGap,
  AdminLive,
  AdminSite,
  LiveConversation,
  PrepItem,
  PrepMap,
  PrepRun,
  PrepStatus,
} from '../../src/shared/api.ts';
import { BROWSER, launchBrowser } from './browser.ts';
import { freePort } from './port.ts';

const PASSWORD = 'correct horse battery';
const PAGES = [
  ...['overview', 'live', 'conversations', 'leads', 'messages', 'prep', 'gaps', 'appearance', 'settings'],
  ...['knowledge', 'knowledge/faq'],
  ...['', '/page', '/app', '/wechat', '/users', '/server'].map((place) => `channels${place}`),
].map((page) => `#/sites/demo/${page}`);
const ROUTES = [...PAGES, '#/model', '#/team', '#/keys', '#/account', '#/new-site'];

let child: ChildProcess;
let dataDir: string;
let base: string;
let browser: Browser;

beforeAll(async () => {
  if (!existsSync('dist/server.js')) throw new Error('Run `npm run build` first');
  const port = await freePort();
  dataDir = mkdtempSync(join(tmpdir(), 'popbell-console-'));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server.js'], {
    env: {
      PATH: process.env.PATH,
      POPBELL_HOST: '127.0.0.1',
      POPBELL_PORT: String(port),
      POPBELL_DATA_DIR: dataDir,
      POPBELL_PUBLIC_URL: base,
      POPBELL_ADMIN_PASSWORD: PASSWORD,
      POPBELL_DEMO: '1',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const isUp = () =>
    fetch(`${base}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
  while (!(await isUp())) await new Promise((resolve) => setTimeout(resolve, 100));
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
  child?.kill('SIGKILL');
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

/** A signed-in owner. `problems` collects everything the browser complains about. */
async function signIn(
  width: number,
  locale: string,
  timezoneId?: string,
  origin = base,
): Promise<{ page: Page; problems: string[] }> {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale, timezoneId });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${origin}/admin/`);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.keyboard.press('Enter');
  // On a phone the navigation is there, but out of sight.
  await page.locator('.nav').first().waitFor({ state: 'attached' });
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => {
    // WebKit does not know this word of the viewport and says so.
    if (message.type() === 'error' && !message.text().includes('interactive-widget'))
      problems.push(message.text());
  });
  return { page, problems };
}

const go = (page: Page, hash: string) =>
  page.evaluate((to) => {
    location.hash = to;
  }, hash);

it.each([
  [1440, 'zh-CN'],
  [1024, 'en-US'],
  [375, 'zh-CN'],
])(
  'opens every page %i pixels wide in %s, without an error or anything sticking out',
  async (width, locale) => {
    const { page, problems } = await signIn(width, locale);
    for (const route of ROUTES) {
      await go(page, route);
      await page.locator('main h1').waitFor();
      await page.waitForLoadState('networkidle');
      const state = await page.evaluate(() => ({
        title: document.querySelector('main h1')?.textContent ?? '',
        alerts: [...document.querySelectorAll('main [role=alert]')].map((alert) => alert.textContent),
        tooWide: document.documentElement.scrollWidth > innerWidth,
        broken: /undefined|NaN|\[object/.exec(document.querySelector('main')?.textContent ?? '')?.[0],
      }));
      expect({ route, ...state }).toEqual({
        route,
        title: expect.stringMatching(/\S/),
        alerts: [],
        tooWide: false,
        broken: undefined,
      });
    }
    expect(problems).toEqual([]);
    await page.context().close();
  },
);

it('asks for the script of an add-on only when there is one, shares its parts, and works when it is missing', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  // The build that is tested may have an add-on of its own.
  let extension: object | undefined;
  let body = '';
  await page.route('**/admin/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), extension } });
  });
  await page.route('**/admin/extension.js', (route) =>
    route.fulfill(body ? { contentType: 'text/javascript', body } : { status: 404 }),
  );
  await page.reload();
  await page.locator('main h1').waitFor();
  await page.waitForLoadState('networkidle');
  expect(asked).not.toContain('/admin/extension.js');

  extension = { name: 'Sample', active: true };
  await page.reload();
  await page.getByText(en.shell.extensionFailed).waitFor();
  await go(page, '#/extension/sample');
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/\/overview$/);
  // The browser and the console both say that the script is missing. Nothing else may go wrong.
  expect(problems.filter((problem) => !problem.includes('404'))).toEqual([]);
  problems.length = 0;

  body = `import { jsx, useState, Button, PageHead } from './app.js';
    const View = () => {
      const [n, setN] = useState(0);
      return [jsx(PageHead, { title: 'Sample' }), jsx(Button, { onClick: () => setN(n + 1), children: 'Count ' + n })];
    };
    const title = { zh: '样例', en: 'Sample' };
    export default { pages: [{ name: 'sample', title, icon: 'gear', duty: 'manage', view: View }] };`;
  await page.reload();
  await page.getByRole('link', { name: 'Sample', exact: true }).click();
  await page.getByRole('button', { name: 'Count 0' }).click();
  await page.getByRole('button', { name: 'Count 1' }).waitFor();
  expect(await page.title()).toBe('Sample · Popbell');
  expect(problems).toEqual([]);
  await page.context().close();
});

it('finds the code on the demo website, and hands out a link once the chat page is on', async () => {
  const { page, problems } = await signIn(1440, 'zh-CN');
  await go(page, '#/sites/demo/channels');
  await page.getByRole('button', { name: zh.channels.check.action, exact: true }).click();
  await page.locator('.verdict.is-ok').waitFor();

  await go(page, '#/sites/demo/channels/page');
  await page.getByText(zh.channels.page.on, { exact: true }).click();
  await page.locator('.qr').waitFor();
  const link = await page.locator('.snippet code').first().innerText();
  expect(link).toBe(`${base}/chat/demo`);
  expect((await page.request.get(link)).status()).toBe(200);

  await go(page, '#/sites/demo/channels/app');
  for (const platform of Object.values(zh.channels.app.platforms)) {
    await page.getByText(platform, { exact: true }).last().click();
    // The samples come with the address and the site filled in.
    await expect.poll(() => page.locator('.code-block').innerText()).toContain(base);
    expect(await page.locator('.code-block').innerText()).not.toMatch(/popbell\.example\.com|site_xxx/);
  }

  await go(page, '#/sites/demo/channels/wechat');
  const download = page.waitForEvent('download');
  await page.getByText(zh.channels.wechat.download, { exact: true }).click();
  expect((await download).suggestedFilename()).toBe('popbell-miniprogram.zip');
  expect(problems).toEqual([]);
  await page.context().close();
});

it('shows another website from scratch after switching to it', async () => {
  const { page } = await signIn(1440, 'en-US');
  const name = page.getByLabel(en.settings.name, { exact: true });
  await go(page, '#/sites/demo/settings');
  const before = await name.inputValue();
  await go(page, '#/sites/demo-en/settings');
  await expect.poll(() => name.inputValue()).not.toBe(before);
  await page.context().close();
});

it('gives a new website the time zone of the browser, which can be changed', async () => {
  const { page, problems } = await signIn(1440, 'en-US', 'America/New_York');
  await go(page, '#/new-site');
  await page.getByLabel(en.setup.address, { exact: true }).fill(base);
  await page.keyboard.press('Enter');
  await page.waitForURL(/#\/sites\/site_\w+\/setup/);
  await go(page, new URL(page.url()).hash.replace('/setup', '/settings'));
  const zone = page.getByLabel(en.settings.timeZone, { exact: true });
  expect(await zone.inputValue()).toBe('America/New_York');
  await zone.selectOption('Europe/Berlin');
  await page.getByRole('button', { name: en.common.save, exact: true }).click();
  await page.getByText(en.common.saved, { exact: true }).waitFor();
  await page.reload();
  await expect.poll(() => zone.inputValue()).toBe('Europe/Berlin');
  expect(problems).toEqual([]);
  await page.context().close();
});

it('lets the owner correct the address after a first read that brought nothing', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  // Nothing listens there, and the server may not read this machine anyway.
  const wrong = `127.0.0.1:${await freePort()}`;
  await go(page, '#/new-site');
  await page.getByLabel(en.setup.address).fill(wrong);
  await page.keyboard.press('Enter');
  await page.getByText(en.knowledge.crawlFailed).waitFor();
  // The reason is on screen without another click.
  expect(await page.locator('.crawl-errors li').first().isVisible()).toBe(true);

  const address = page.getByLabel(en.setup.address);
  expect(await address.inputValue()).toBe(`http://${wrong}`);
  await address.fill('shop.example.invalid');
  await page.getByRole('button', { name: en.setup.siteNext }).click();
  await page.getByText(en.knowledge.crawlFailed).waitFor();
  await page.getByRole('link', { name: en.setup.finish }).click();
  const chosen = page.locator('.switcher > button');
  await expect.poll(() => chosen.innerText()).toContain('shop.example.invalid');
  expect(await chosen.innerText()).not.toContain('127.0.0.1');

  const siteId = /sites\/([^/]+)/.exec(page.url())![1]!;
  await page.request.delete(`${base}/admin/api/sites/${siteId}`, { headers: { origin: base } });
  expect(problems).toEqual([]);
  await page.context().close();
});

it('fetches the secret for signed-in visitors only when it is asked for', async () => {
  const { page } = await signIn(1440, 'en-US');
  const asked: string[] = [];
  page.on('request', (request) => /\/identity$/.test(request.url()) && asked.push(request.method()));
  const u = en.channels.users;
  await go(page, '#/sites/demo/channels/users');
  await page.getByRole('button', { name: u.show, exact: true }).waitFor();
  await page.waitForLoadState('networkidle');
  expect(asked).toEqual([]);
  await page.getByRole('button', { name: u.show, exact: true }).click();
  await page.getByRole('button', { name: u.hide, exact: true }).waitFor();
  expect(await page.locator('.step .snippet code').first().innerText()).toMatch(/^[0-9a-f]{64}$/);
  expect(asked).toEqual(['GET']);
  await page.context().close();
});

it('explains an address without https:// itself, in the language of the console', async () => {
  const { page } = await signIn(1440, 'en-US');
  await go(page, '#/model');
  const form = page.locator('form.settings').first();
  await form.getByText(en.model.presets.custom.name, { exact: true }).click();
  await form.getByLabel(en.model.baseUrl).fill('api.example.com/v1');
  await form.getByRole('button', { name: en.model.saveAndTest }).click();
  await form.getByText(en.settings.urlInvalid).waitFor();
  await page.context().close();
});

it('shows a long contact in full once the lead is open', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const contact = `Mon to Fri 9:00-17:00, extension 204: ${'1'.repeat(162)}`;
  const lead = { id: 'ct', name: 'Li', contact, message: 'How much is the G2?', lead: true, read: false };
  await page.route('**/contacts?kind=leads', (route) =>
    route.fulfill({ json: [{ ...lead, pageUrl: null, conversationId: null, createdAt: Date.now() }] }),
  );
  await go(page, '#/sites/demo/leads');
  await page.locator('.letter-head').click();
  const shown = page.locator('.letter-head strong');
  expect(await shown.innerText()).toBe(`Li · ${contact}`);
  expect(await shown.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(problems).toEqual([]);
  await page.context().close();
});

it('goes from a word typed anywhere to the document with it', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  await page.keyboard.press('Control+k');
  await finder(page).fill('warranty');
  const documents = page.getByRole('option').filter({ hasNotText: en.shell.tryHint });
  await documents.first().waitFor();
  await documents.filter({ hasText: '.html' }).first().click();
  await expect.poll(() => page.url()).toContain('/knowledge/doc/');
  await expect.poll(() => page.locator('main').innerText()).toMatch(/warranty/i);
  expect(problems).toEqual([]);
  await page.context().close();
});

/** Signed in with another role. The server would check it as well; here it is about what the console shows. */
async function signInAs(role: 'editor' | 'agent', locale: string) {
  const signedIn = await signIn(1440, locale);
  const { page } = signedIn;
  await page.route('**/admin/api/me', async (route) => {
    const response = await route.fetch();
    const me = await response.json();
    await route.fulfill({ response, json: { ...me, user: { ...me.user, role } } });
  });
  await page.reload();
  await page.locator('.nav').first().waitFor();
  return signedIn;
}

it('leads to a part of the settings and of the channels, in either language, and keeps what was typed', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const jump = async (text: string, title: string) => {
    await page.keyboard.press('Control+k');
    await finder(page).fill(text);
    await page.locator('#find-list [role=option]').first().filter({ hasText: title }).waitFor();
    await page.keyboard.press('Enter');
  };
  const isAtTop = (title: string) =>
    page
      .locator('main h2', { hasText: title })
      .evaluate((el) => el.getBoundingClientRect().top > 0 && el.getBoundingClientRect().top < 160);

  await jump('token budget', `Settings › ${en.settings.limits}`);
  await expect.poll(() => isAtTop(en.settings.limits)).toBe(true);
  expect(await page.locator('main h2 mark').allInnerTexts()).toEqual([en.settings.limits]);

  // The other parts belong to the same form, so nothing is lost and nobody is asked.
  const retention = page.getByLabel(en.settings.retention, { exact: true });
  await retention.fill('45');
  await jump('时区', `Settings › ${en.settings.assistant}`);
  await expect.poll(() => isAtTop(en.settings.assistant)).toBe(true);
  expect(await retention.inputValue()).toBe('45');
  await page.evaluate(() => scrollTo(0, 0));
  await jump('time zone', `Settings › ${en.settings.assistant}`);
  await expect.poll(() => isAtTop(en.settings.assistant)).toBe(true);

  await jump('二维码', `Channels › ${en.channels.places.page}`);
  await page.getByRole('dialog').getByRole('button', { name: en.common.leaveConfirm, exact: true }).click();
  await page.getByRole('heading', { name: en.channels.page.title }).waitFor();
  expect(problems).toEqual([]);
  await page.context().close();
});

it('tells editors and agents only what they can do, or who can do the rest', async () => {
  const site = (await (await signIn(1440, 'en-US')).page.request.get(`${base}/admin/api/sites/demo`)).json();
  const { settings, ...rest } = (await site) as AdminSite;
  const behavior = {
    ...settings.behavior,
    leads: { ...settings.behavior.leads, enabled: false },
    handoff: { ...settings.behavior.handoff, enabled: false },
  };
  for (const role of ['editor', 'agent'] as const) {
    const { page, problems } = await signInAs(role, 'en-US');
    await page.route('**/admin/api/sites', (route) =>
      route.fulfill({ json: [{ ...rest, settings: { ...settings, behavior } }] }),
    );
    await page.reload();
    for (const place of ['leads', 'live']) {
      await go(page, `#/sites/demo/${place}`);
      await page.getByText(en.team.ownerOnly).waitFor();
    }
    for (const place of ['overview', 'leads', 'messages', 'live', ...(role === 'editor' ? ['prep'] : [])]) {
      await go(page, `#/sites/demo/${place}`);
      await page.locator('main h1').waitFor();
      await page.waitForLoadState('networkidle');
      expect(await page.locator('main').innerText(), `${role}: ${place}`).not.toMatch(/Settings|Set up/);
      const links = page.locator(
        'main a[href*="/settings"], main a[href*="/channels"], main a[href="#/model"]',
      );
      expect(await links.count(), `${role}: ${place}`).toBe(0);
    }
    await page.keyboard.press('Control+k');
    await finder(page).fill('token budget');
    expect(await page.getByRole('option').allInnerTexts()).toEqual([
      expect.stringContaining('Ask the assistant'),
    ]);
    expect(problems).toEqual([]);
    await page.context().close();
  }
});

it('leads a new owner from the overview to the line of code', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  await go(page, '#/sites/demo/overview');
  await page.getByRole('link', { name: en.overview.notSeenAction }).click();
  await page.locator('.snippet code', { hasText: 'data-site="demo"' }).waitFor();
  expect(problems).toEqual([]);
  await page.context().close();
});

it('offers an owner the next step where there is nothing yet, and says that nobody else can open localhost', async () => {
  const { page, problems } = await signIn(1440, 'zh-CN');
  for (const place of ['leads', 'messages']) {
    await go(page, `#/sites/demo/${place}`);
    const link = page.getByRole('link', { name: zh.notify.offerAction });
    await link.waitFor();
    expect(await link.getAttribute('href')).toBe('#/sites/demo/settings/notify');
    // Chinese has no space between two sentences.
    expect(await page.locator('main').innerText()).not.toMatch(/。 /);
  }
  await go(page, '#/sites/demo/channels/web');
  await page.getByText(zh.settings.publicUrlMissing).waitFor();
  expect(problems).toEqual([]);
  await page.context().close();
});

it('leads from a model that answers to Prep, as long as Prep has not run', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  await page.route('**/admin/api/llm/test', (route) =>
    route.fulfill({ json: { ok: true, firstTokenMs: 300, sample: 'Hello.' } }),
  );
  // Nothing reaches the server: the other tests go on without a model.
  let saved = await (await page.request.get(`${base}/admin/api/llm`)).json();
  await page.route('**/admin/api/llm', (route) => {
    if (route.request().method() === 'PUT')
      saved = { ...saved, ...route.request().postDataJSON(), source: 'db' };
    return route.fulfill({ json: saved });
  });
  let run: PrepRun | null = null;
  await mock(
    page,
    'prep',
    (): PrepStatus => ({
      ...{ blocked: null, run, coverage: { answered: 0, total: 0 }, topics: [] },
      ...{ needsYou: 0, sources: [], unread: 0, tokensToday: 0, model: 'mock' },
    }),
  );
  // The model page belongs to no website: Prep means the one that was open last.
  await go(page, '#/sites/demo/overview');
  await page.locator('main h1').waitFor();
  await go(page, '#/model');
  await page.getByText('Ollama', { exact: true }).first().click();
  await page.getByLabel(en.model.model, { exact: true }).first().fill('mock');
  await page.getByRole('button', { name: en.model.saveAndTest, exact: true }).first().click();
  await page.getByText(en.model.firstTokenFast).waitFor();
  const link = page.getByRole('link', { name: en.prep.inviteAction });
  await link.waitFor();
  expect(await link.getAttribute('href')).toBe('#/sites/demo/prep');

  const done = { done: 1, total: 1 };
  run = {
    ...{ id: 'r', status: 'done', trigger: 'owner', stage: 'finished', documents: done, questions: done },
    ...{ published: 0, needsYou: 0, withdrawn: 0, tokens: 0, error: null, startedAt: 0, finishedAt: 0 },
  };
  await page.reload();
  await page.getByRole('button', { name: en.model.test, exact: true }).first().click();
  await page.getByText(en.model.firstTokenFast).waitFor();
  expect(await link.count()).toBe(0);
  expect(problems).toEqual([]);
  await page.context().close();
});

it('shows the last answer in the list of conversations without its markup', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const conversation: LiveConversation = {
    ...{ id: 'c', siteId: 'demo', siteName: 'Demo', stage: 'waiting', agentId: null, agentName: null },
    ...{ since: Date.now(), unanswered: 0, lastText: '**G1**: [1]\n\n- One year', lastAt: Date.now() },
    ...{ pageUrl: null, pageTitle: null, lang: 'en' },
  };
  const live: AdminLive = { available: true, staff: [], conversations: [conversation] };
  await page.route('**/admin/api/live/stream?lang=en', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ type: 'live', live })}\n\n`,
    }),
  );
  await go(page, '#/sites/demo/live');
  await page.reload();
  await expect.poll(() => page.locator('.live-row strong').first().innerText()).toBe('G1: One year');
  expect(problems).toEqual([]);
  await page.context().close();
});

/** Settings have a combo box of their own. */
const finder = (page: Page) => page.locator('.find-field input');

/** Chooses an entry of the knowledge base with Ctrl+K. */
async function find(page: Page, text: string) {
  await page.keyboard.press('Control+k');
  await finder(page).fill(text);
  await page.getByRole('option').filter({ hasNotText: en.shell.tryHint, hasText: text }).first().click();
}

it('opens the FAQ entry that was found, also when the list is there already', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  // The names must not be in any document of the demo.
  for (const question of ['Do you sell zebra cups?', 'Do you sell yak cups?']) {
    await go(page, '#/sites/demo/knowledge');
    await go(page, '#/sites/demo/knowledge/faq');
    await page.getByRole('button', { name: en.faq.add }).first().click();
    await page.getByLabel(en.faq.question, { exact: true }).fill(question);
    await page.getByLabel(en.faq.answer, { exact: true }).fill('Not at the moment.');
    await page.getByRole('button', { name: en.common.save, exact: true }).click();
    await page.locator('.faq-text', { hasText: question }).waitFor();
  }
  const open = () =>
    page.locator('.faq-form input').evaluateAll((all) => all.map((el) => (el as HTMLInputElement).value));
  const cancel = page.getByRole('button', { name: en.common.cancel, exact: true });

  await find(page, 'zebra');
  await expect.poll(open).toEqual(['Do you sell zebra cups?']);
  await cancel.click();
  await expect.poll(open).toEqual([]);
  await find(page, 'zebra');
  await expect.poll(open).toEqual(['Do you sell zebra cups?']);

  // What was typed there is still there after another entry was chosen.
  const answer = page.getByLabel(en.faq.answer, { exact: true });
  await answer.fill('Soon.');
  await find(page, 'yak');
  await page.getByText(en.common.leaveTitle).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: en.common.cancel, exact: true }).click();
  expect(await open()).toEqual(['Do you sell zebra cups?']);
  expect(await answer.inputValue()).toBe('Soon.');
  await find(page, 'yak');
  await page.getByRole('button', { name: en.common.leaveConfirm, exact: true }).click();
  await expect.poll(open).toHaveLength(2);
  expect(await answer.evaluateAll((all) => all.map((el) => (el as HTMLTextAreaElement).value))).toContain(
    'Soon.',
  );
  expect(problems).toEqual([]);
  await page.context().close();
});

/** Answers of the server for pages that need a model or visitors first. */
const mock = (page: Page, path: string, answer: (url: URL) => unknown) =>
  page.route(
    (url) => url.pathname === `/admin/api/sites/demo/${path}`,
    (route) => route.fulfill({ json: answer(new URL(route.request().url())) }),
  );

const question = (i: number, answer?: string): PrepItem => ({
  id: `q${i}`,
  question: `Question ${i}?`,
  topic: '',
  status: answer ? 'unsure' : 'missing',
  importance: 2,
  asked: 0,
  origin: 'document',
  reason: 'The text does not say.',
  options: answer ? [{ answer, evidence: [] }] : [],
  faqId: null,
  updatedAt: 0,
});

/** Prep with these questions waiting for the owner. */
async function mockPrep(page: Page, items: PrepItem[], status: PrepRun['status'] = 'done'): Promise<void> {
  const done = { done: 1, total: 1 };
  const run = (): PrepRun => ({
    ...{ id: 'r', status, trigger: 'owner', stage: 'finished', documents: done, questions: done },
    ...{ published: 0, needsYou: items.length, withdrawn: 0, tokens: 0, error: null },
    ...{ startedAt: 0, finishedAt: 0 },
  });
  await mock(page, 'prep', (): PrepStatus => {
    const coverage = { answered: 0, total: 40 };
    return {
      ...{ blocked: null, run: run(), coverage, topics: [{ topic: '', ...coverage }] },
      ...{ needsYou: items.length, sources: [], unread: 0, tokensToday: 0, model: 'none' },
    };
  });
  await mock(page, 'prep/items', ({ searchParams: query }) => {
    const [offset, limit] = [Number(query.get('offset')), Number(query.get('limit'))];
    const all = query.get('status') === 'open' ? items : [];
    return { items: all.slice(offset, offset + limit), total: all.length };
  });
  await mock(page, 'prep/map', (): PrepMap => {
    const questions = items.map(({ id, question }) => ({
      ...{ id, question, answered: false, faqId: null, hits: 0 },
    }));
    return { topics: [{ topic: '', questions }] };
  });
}

it('takes the number on a button from anywhere on the page, for the question that was open', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const items = [question(1, 'It takes two days.'), question(2, 'Yes.')];
  const settled: string[] = [];
  await mockPrep(page, items, 'running');
  await page.route('**/admin/api/prep/items/*/settle', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    settled.push(`${id} ${route.request().postData()}`);
    items.splice(0, items.length, ...items.filter((item) => item.id !== id));
    return route.fulfill({ json: { ok: true } });
  });
  await go(page, '#/sites/demo/prep');
  const open = () => page.locator('.ask-head[aria-expanded=true] strong').allInnerTexts();
  await expect.poll(open).toEqual(['Question 1?']);
  // The run goes on and finds something that matters more.
  items.unshift(question(0, 'No.'));
  await page.getByText('Question 0?').first().waitFor();
  expect(await open()).toEqual(['Question 1?']);

  // Somebody who types a number means the number. The dialog is there before the next key can arrive.
  const isOpenAtOnce = await page.evaluate(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await new Promise((resolve) => queueMicrotask(() => queueMicrotask(() => resolve(null))));
    return !!document.querySelector('dialog[open]');
  });
  expect(isOpenAtOnce).toBe(true);
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+k');
  await page.keyboard.type('1');
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await page.locator('.ask.is-open').getByRole('button', { name: en.prep.edit }).click();
  await page.locator('.ask.is-open .ask-head').focus();
  await page.keyboard.press('1');
  expect(settled).toEqual([]);

  // The key works from the moment its number is on the screen.
  await page.addInitScript(() => {
    const seen = new MutationObserver(() => {
      if (!document.querySelector('.ask.is-open kbd')) return;
      seen.disconnect();
      // Nothing in the question has the focus yet.
      if (document.activeElement?.closest('.ask')) return;
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    });
    seen.observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.reload();
  await expect.poll(() => settled).toEqual(['q0 {"option":0}']);
  expect(problems).toEqual([]);
  await page.context().close();
});

it('opens the question behind a square of the map', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  await mockPrep(
    page,
    Array.from({ length: 40 }, (_, i) => question(i)),
  );
  await go(page, '#/sites/demo/prep');
  const open = () => page.locator('.ask-head[aria-expanded=true] strong').allInnerTexts();
  const square = (n: number) => page.locator('.map-cells button').nth(n);
  await expect.poll(open).toEqual(['Question 0?']);
  // The last run read one page. The figure says how many have been read in all.
  expect(await page.locator('.flow strong').first().innerText()).not.toBe('1');
  await square(3).click();
  await expect.poll(open).toEqual(['Question 3?']);
  await page.getByRole('button', { name: 'Question 3?' }).first().click();
  await expect.poll(open).toEqual([]);
  await square(3).click();
  await expect.poll(open).toEqual(['Question 3?']);
  // The list shows only the first 30.
  await square(36).click();
  await expect.poll(open).toEqual(['Question 36?']);
  const isInView = () =>
    page.locator('.ask.is-open').evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    });
  await expect.poll(isInView).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  await square(36).click();
  await expect.poll(isInView).toBe(true);
  expect(problems).toEqual([]);
  await page.context().close();
});

it('opens the unanswered question in the address, also when the list is there already', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const gap = (id: string): AdminGap => ({
    ...{ id, question: `Question ${id}?`, count: 1, lastAt: 0, pageUrl: null, status: 'open' },
  });
  await mock(page, 'gaps', ({ searchParams }) =>
    searchParams.get('status') === 'open' ? [gap('one'), gap('two')] : [],
  );
  await go(page, '#/sites/demo/gaps');
  await page.getByText('Question two?').waitFor();
  const forms = page.locator('.gap-form');
  expect(await forms.count()).toBe(0);
  for (let round = 0; round < 2; round++) {
    await page.getByText(en.gaps.resolved, { exact: true }).click();
    await page.getByText(en.gaps.emptyResolved).waitFor();
    await go(page, '#/sites/demo/gaps/two');
    await page.getByRole('textbox', { name: 'Question two?' }).waitFor();
    expect(await forms.count()).toBe(1);
    await page.getByRole('button', { name: en.common.cancel, exact: true }).click();
    await go(page, '#/sites/demo/gaps');
  }
  expect(problems).toEqual([]);
  await page.context().close();
});

/** What a program gets that holds the key. */
const withKey = (secret: string, path: string, method = 'GET', body?: unknown) =>
  fetch(`${base}/admin/api/${path}`, {
    method,
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Fills in the dialog and returns the key that it shows. */
async function createKey(page: Page, name: string): Promise<string> {
  const k = en.keys;
  await go(page, '#/keys');
  await page.getByRole('button', { name: k.create, exact: true }).click();
  await page.getByLabel(k.name, { exact: true }).fill(name);
  await page.getByLabel(en.team.ownPassword, { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: k.run, exact: true }).click();
  await page.getByText(k.once).waitFor();
  return page.locator('dialog .snippet code').innerText();
}

it('shows a new API key once, and lets it work until it is revoked', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  const k = en.keys;
  const dialog = page.getByRole('dialog');
  const button = (name: string) => dialog.last().getByRole('button', { name, exact: true });
  const secret = await createKey(page, 'Night shift');
  expect(secret).toMatch(/^popbell_\w{40,}$/);
  const handover = await page.locator('.key-handover').innerText();
  expect(handover).toContain(`${base}/agent.md`);
  expect(handover).toContain('POPBELL_API_KEY');
  expect(handover).not.toContain(secret);

  // Neither a slip of the hand nor the back button takes the key away.
  for (const leave of [
    () => page.keyboard.press('Escape'),
    () => page.mouse.click(5, 5),
    () => page.evaluate(() => history.back()),
  ]) {
    await leave();
    await page.getByText(k.closeTitle).waitFor();
    await button(en.common.cancel).click();
    await page.getByText(k.closeTitle).waitFor({ state: 'detached' });
    expect(await page.locator('dialog .snippet code').innerText()).toBe(secret);
  }
  await button(k.saved).click();
  await expect.poll(() => dialog.count()).toBe(0);
  const traces = () =>
    page.evaluate(() =>
      [
        document.documentElement.outerHTML,
        location.href,
        JSON.stringify([localStorage, sessionStorage]),
      ].join(),
    );
  expect(await traces()).not.toContain(secret);

  const question = 'Do you sell quagga cups?';
  const made = await withKey(secret, 'sites/demo/faqs', 'POST', { question, answer: 'Not at the moment.' });
  expect(made.ok).toBe(true);
  expect((await withKey(secret, `faqs/${(await made.json()).id}`, 'DELETE')).status).toBe(200);

  await page.reload();
  const row = page.locator('table.keys tbody tr');
  await row.waitFor();
  expect(await traces()).not.toContain(secret);
  expect(await row.innerText()).toContain(k.hint(secret.slice(-4)));
  expect(await row.innerText()).toContain(k.from('127.0.0.1'));

  // From now on only from elsewhere.
  await page.getByRole('button', { name: k.manage('Night shift') }).click();
  const addresses = page.getByLabel(k.addresses);
  await addresses.fill('203.0.113.*');
  await page.getByLabel(en.team.ownPassword, { exact: true }).fill('not my password');
  await button(en.common.save).click();
  await page.getByText(k.addressWrong('203.0.113.*')).waitFor();
  await addresses.fill('203.0.113.0/24, 2001:db8::/32');
  await button(en.common.save).click();
  await page.getByText(en.errors.unauthorized).waitFor();
  expect((await withKey(secret, 'me')).status).toBe(200);
  await page.getByLabel(en.team.ownPassword, { exact: true }).fill(PASSWORD);
  await button(en.common.save).click();
  await expect.poll(() => row.innerText()).toContain('203.0.113.0/24');
  const refused = await withKey(secret, 'me');
  expect([refused.status, (await refused.json()).error.code]).toEqual([403, 'address_not_allowed']);

  await page.getByRole('button', { name: k.manage('Night shift') }).click();
  await button(k.revoke).click();
  await page.getByText(k.revokeTitle('Night shift')).waitFor();
  await button(k.revoke).click();
  await page.getByText(k.empty).waitFor();
  expect((await withKey(secret, 'me')).status).toBe(401);

  await go(page, '#/team');
  const lines = page.locator('.activity li p');
  await lines.first().waitFor();
  const by = en.team.byKey('Night shift').trim();
  const { actions } = en.team;
  expect((await lines.allInnerTexts()).slice(0, 6)).toEqual([
    `admin ${actions['key.delete']} Night shift`,
    `${en.team.someone} ${actions['key.refused']} Night shift (127.0.0.1)`,
    `admin ${actions['key.update']} Night shift`,
    `admin ${by} ${actions['faq.delete']} ${question}`,
    `admin ${by} ${actions['faq.create']} ${question}`,
    `admin ${actions['key.create']} Night shift`,
  ]);
  // The browser reports the wrong password.
  expect(problems.filter((problem) => !problem.includes('401'))).toEqual([]);
  await page.context().close();
});

// Without https the browser has no clipboard for the page, and that is how many first installations run.
it.skipIf(BROWSER === 'webkit')('copies a new API key on a page without https as well', async () => {
  const { page } = await signIn(1440, 'en-US', undefined, base.replace('127.0.0.1', 'shop.example.test'));
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  const secret = await createKey(page, 'No https');
  await page.getByRole('button', { name: en.keys.copyKey, exact: true }).click();
  await page.getByText(en.common.copied, { exact: true }).waitFor();
  await page.getByRole('button', { name: en.keys.saved, exact: true }).click();
  await page.getByRole('button', { name: en.keys.create, exact: true }).click();
  const field = page.getByLabel(en.keys.addresses);
  const paste = async () => {
    // The dialog puts the focus into its first field when it opens, and that can come after this one.
    await field.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+v');
    return field.inputValue();
  };
  await expect.poll(paste).toBe(secret);
  await page.context().close();
});

it('asks about a new API key even if somebody leaves at the very moment it appears', async () => {
  const { page, problems } = await signIn(1440, 'en-US');
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('dialog .key-handover')) return;
      observer.disconnect();
      document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    }).observe(document.body, { childList: true, subtree: true });
  });
  const secret = await createKey(page, 'In a hurry');
  await page.getByText(en.keys.closeTitle).waitFor();
  await page.getByRole('dialog').last().getByRole('button', { name: en.common.cancel, exact: true }).click();
  expect(await page.locator('dialog .snippet code').innerText()).toBe(secret);
  expect(problems).toEqual([]);
});

it('shows the page for API keys to owners only', async () => {
  for (const role of ['editor', 'agent'] as const) {
    const { page, problems } = await signInAs(role, 'en-US');
    expect(await page.locator('a[href="#/keys"]').count()).toBe(0);
    await go(page, '#/keys');
    await page.waitForURL(/#\/sites\/[^/]+\/overview$/);
    await page.locator('main h1').waitFor();
    await page.keyboard.press('Control+k');
    await finder(page).fill('API key');
    expect(await page.getByRole('option').filter({ hasNotText: en.shell.tryHint }).count()).toBe(0);
    expect(problems).toEqual([]);
    await page.context().close();
  }
});
