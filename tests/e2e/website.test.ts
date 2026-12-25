/** The website of the project and the trial console, as POPBELL_WEBSITE=1 serves them, without a model. Needs `npm run build` first. */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { shellEn, shellZh } from '../../src/admin/i18n/sections/shell.ts';
import { launchBrowser } from './browser.ts';
import { freePort } from './port.ts';

let child: ChildProcess;
let dataDir: string;
let base: string;
let browser: Browser;

beforeAll(async () => {
  const port = await freePort();
  dataDir = mkdtempSync(join(tmpdir(), 'popbell-website-'));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server.js'], {
    env: {
      PATH: process.env.PATH,
      POPBELL_HOST: '127.0.0.1',
      POPBELL_PORT: String(port),
      POPBELL_DATA_DIR: dataDir,
      POPBELL_PUBLIC_URL: base,
      POPBELL_WEBSITE: '1',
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

it.each([
  ['/', 'What this website does with your data', 'DeepSeek'],
  ['/zh.html', '这个网站怎样处理你的数据', '深度求索'],
])('says from %s what happens to the data', async (path, link, provider) => {
  const page = await open(path, 390);
  await page.getByRole('link', { name: link }).click();
  await page.getByRole('heading', { level: 1, name: link }).waitFor();
  expect(await page.locator('main').innerText()).toContain(provider);
  const { scrollWidth, clientWidth } = await page.evaluate(() => document.documentElement);
  expect(scrollWidth).toBe(clientWidth);
  // The way back leads to the page in the same language.
  await page.locator('a.name').click();
  await page.waitForURL(base + path);
  await page.context().close();
});

it('leads on from a wrong address, and names the address that it has', async () => {
  const page = await open('/no-such-page', 390);
  expect(await page.locator('h1').textContent()).toBe('There is no page at this address');
  await page.locator('a.button').first().click();
  await page.waitForURL(`${base}/`);
  await page.context().close();
  const missing = await fetch(`${base}/no-such-page`, { headers: { accept: 'text/html' } });
  expect([missing.status, missing.headers.get('x-robots-tag')]).toEqual([404, 'noindex']);
  expect((await fetch(`${base}/no-such-page`)).headers.get('content-type')).toContain('json');

  for (const path of ['/', '/zh.html', '/sitemap.xml', '/robots.txt']) {
    const text = await (await fetch(base + path)).text();
    expect(text).toContain(base);
    expect(text).not.toContain('https://popbell.dev');
  }
});

async function open(path: string, width: number, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 844 }, ...options });
  // The widget keeps its shadow roots closed. The test has to look inside.
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
  });
  const page = await context.newPage();
  await page.goto(base + path);
  return page;
}

/** Resolves when the demonstration on the first screen has played to its end, and nothing in it slides or fades. */
const stageRests = (page: Page) =>
  page.waitForFunction(
    () => {
      const stage = document.querySelector('[data-stage]')!;
      return (
        !stage.hasAttribute('data-before') &&
        stage.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running')
      );
    },
    null,
    { timeout: 30_000 },
  );

/** What the demonstration on the first screen shows at this moment. */
function lookAtStage(page: Page) {
  return page.locator('[data-stage]').evaluate((stage) => {
    stage.scrollIntoView({ block: 'center' });
    const part = (selector: string) => stage.querySelector<HTMLElement>(selector)!;
    const mark = part('.st-mark');
    const view = part('.st-view').getBoundingClientRect();
    // Free means inside the picture and with nothing in front of it, at both ends and in the middle of each line.
    // The number right behind the sentence lights up for a moment and then touches its end.
    const isClear = (at: Element | null) => at === mark || at === mark.parentElement!.querySelector('.st-n');
    const isFree = (line: DOMRect) =>
      line.top >= view.top &&
      line.bottom <= view.bottom &&
      [line.left + 2, line.left + line.width / 2, line.right - 2].every((x) =>
        isClear(document.elementFromPoint(x, line.top + line.height / 2)),
      );
    const answer = part('.st-a');
    const firstWord = answer.getBoundingClientRect();
    return {
      playing: stage.hasAttribute('data-before'),
      marked: getComputedStyle(mark).backgroundColor,
      lines: mark.getClientRects().length,
      sentenceFree: Array.from(mark.getClientRects()).every(isFree),
      answerShown:
        answer.contains(document.elementFromPoint(firstWord.left + 8, firstWord.top + 8)) &&
        Array.from(answer.children).every((word) => getComputedStyle(word).opacity === '1'),
      typed: part('.st-in b').textContent,
      figure: stage.parentElement!.getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
}
const YELLOW = 'rgb(255, 224, 138)';

it('plays the demonstration of the first screen once, and again when asked', async () => {
  const page = await open('/', 1280);
  const start = await lookAtStage(page);
  expect(start).toMatchObject({ playing: true, marked: 'rgba(0, 0, 0, 0)', answerShown: false });
  await stageRests(page);
  const end = await lookAtStage(page);
  expect(end).toMatchObject({ playing: false, marked: YELLOW, sentenceFree: true, answerShown: true });
  expect(end.lines).toBeGreaterThan(1);
  // Nothing around the picture moves while it plays, also not when the button to play it again appears.
  expect(end.figure).toBe(start.figure);

  await page.locator('[data-replay]').click();
  expect(await lookAtStage(page)).toMatchObject({ playing: true, marked: 'rgba(0, 0, 0, 0)' });
  // The question is typed into the field before it is sent.
  await expect.poll(async () => (await lookAtStage(page)).typed).toMatch(/^How long/);
  await stageRests(page);
  expect(await lookAtStage(page)).toMatchObject({
    marked: YELLOW,
    sentenceFree: true,
    answerShown: true,
    typed: '',
  });
  await page.context().close();
});

it.each([
  ['/zh.html', 390],
  ['/', 1024],
  ['/zh.html', 768],
])('leaves the marked sentence of %s free at %i wide', async (path, width) => {
  const page = await open(path, width);
  await stageRests(page);
  // On a phone the assistant has closed. Elsewhere the sentence stands beside the window or above it.
  expect(await lookAtStage(page)).toMatchObject({ marked: YELLOW, sentenceFree: true, overflow: 0 });
  if (width > 600) expect((await lookAtStage(page)).answerShown).toBe(true);
  await page.context().close();
});

it.each([
  ['less motion', 1280, { reducedMotion: 'reduce' }],
  ['less motion', 390, { reducedMotion: 'reduce' }],
  ['no JavaScript', 1280, { javaScriptEnabled: false }],
  ['no JavaScript', 768, { javaScriptEnabled: false }],
] as const)(
  'shows the end of the demonstration as a still picture with %s at %i wide',
  async (_, width, options) => {
    const page = await open('/', width, options);
    const still = await lookAtStage(page);
    expect(still).toMatchObject({ playing: false, marked: YELLOW, sentenceFree: true, overflow: 0 });
    if (width > 600) expect(still.answerShown).toBe(true);
    // Nothing plays, so there is nothing to play again.
    expect(await page.locator('[data-replay]').isVisible()).toBe(false);
    await page.context().close();
  },
);

/** Which of the pictures of the small window, the large window and the sidebar can be seen. */
const roomShows = (page: Page) =>
  page
    .locator('[data-room] img')
    .evaluateAll((pictures) =>
      pictures
        .filter((picture) => getComputedStyle(picture).opacity === '1')
        .map((picture) => picture.className),
    );
/** Asked from here and not in the page, where nothing waits without JavaScript. */
async function roomTurnsTo(page: Page, picture: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await roomShows(page)).join() === picture) return;
    await page.waitForTimeout(100);
  }
  throw new Error(`The pictures never showed ${picture}`);
}

it('plays the change from the small window to the sidebar once, then leaves the choice to the visitor', async () => {
  const page = await open('/', 1280);
  const room = page.locator('[data-room]');
  await roomTurnsTo(page, 'room-a');
  await room.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // The pointer goes to the button for the sidebar, which the picture of the small window has in its upper right.
  const hand = room.locator('.room-hand');
  await page.waitForFunction(() => document.querySelector('.room-hand.tap'));
  const at = await hand.evaluate((el) => {
    const tip = el.getBoundingClientRect();
    const picture = el.parentElement!.getBoundingClientRect();
    return { x: (tip.left - picture.left) / picture.width, y: (tip.top - picture.top) / picture.height };
  });
  expect(at.x).toBeGreaterThan(0.8);
  expect(at.x).toBeLessThan(0.98);
  expect(at.y).toBeGreaterThan(0.03);
  expect(at.y).toBeLessThan(0.15);
  await roomTurnsTo(page, 'room-c');
  await page.getByText('Large window', { exact: true }).click();
  await roomTurnsTo(page, 'room-b');
  await page.getByText('Small window', { exact: true }).click();
  await roomTurnsTo(page, 'room-a');
  // It was played once. Nothing changes the picture behind the visitor's back.
  await page.waitForTimeout(3500);
  expect(await roomShows(page)).toEqual(['room-a']);
  await page.context().close();
});

it.each([
  ['less motion', { reducedMotion: 'reduce' }],
  ['no JavaScript', { javaScriptEnabled: false }],
] as const)(
  'shows the sidebar in that section with %s, and the other views on request',
  async (_, options) => {
    const page = await open('/zh.html', 1280, options);
    await page.locator('[data-room]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    expect(await roomShows(page)).toEqual(['room-c']);
    await page.getByText('小窗口', { exact: true }).click();
    await roomTurnsTo(page, 'room-a');
    await page.context().close();
  },
);

it('opens the assistant of the page as a sidebar from the button of that section', async () => {
  const page = await open('/', 1280);
  await page.locator('[data-open="side"]').click();
  const sidebar = page.getByRole('button', { name: 'Sidebar', exact: true });
  await sidebar.waitFor();
  expect(await sidebar.getAttribute('aria-pressed')).toBe('true');
  // A sidebar takes its room from the page.
  expect(
    await page.evaluate(() => document.querySelector('main')!.getBoundingClientRect().right),
  ).toBeLessThan(1280);
  await page.context().close();
});

it.each([
  ['/', 1280, 'How can I try it?', '/demo/'],
  ['/zh.html', 390, '怎么试用？', '/demo/zh/'],
])('answers about itself on %s, %i pixels wide', async (path, width, question, link) => {
  const page = await open(path, width);
  const box = page.locator('[data-popbell-ask] input');
  await box.fill(question);
  await box.press('Enter');
  await page.locator(`.a a[href$="${link}"]`).first().waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  const broken = await page.evaluate(async () => {
    const own = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .map(({ href }) => href.split('#')[0]!)
      .concat(Array.from(document.images, ({ src }) => src))
      .filter((href) => href.startsWith(location.origin));
    const answers = await Promise.all(
      [...new Set(own)].map(async (href) => [href, (await fetch(href)).status]),
    );
    return answers.filter(([, status]) => status !== 200);
  });
  expect(broken).toEqual([]);
  await page.context().close();
});

it.each([
  ['/', 'Details', 'Popbell in detail: installation, costs, data and limits'],
  ['/zh.html', '细节', 'Popbell 的细节：安装、费用、数据和限制'],
])('keeps the details of %s on a page of their own', async (path, link, title) => {
  const page = await open(path, 390);
  await page.locator('header nav').getByRole('link', { name: link, exact: true }).click();
  await page.getByRole('heading', { level: 1, name: title }).waitFor();
  const { scrollWidth, clientWidth } = await page.evaluate(() => document.documentElement);
  expect(scrollWidth).toBe(clientWidth);
  await page.locator('a.name').click();
  await page.waitForURL(base + path);
  await page.context().close();
});

it.each([
  ['/', 'Guides', '中文', '使用指南'],
  ['/zh.html', '指南', 'English', 'Guides'],
])(
  'leads from %s to the guides, and from there to the other language',
  async (path, link, other, heading) => {
    const page = await open(path, 390);
    await page.locator('header nav').getByRole('link', { name: link, exact: true }).click();
    await page.waitForURL(/\/guides\//);
    await page.locator('.guides a').first().click();
    await page.locator('.trail a').first().click();
    await page.locator('header nav').getByRole('link', { name: other, exact: true }).click();
    await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.context().close();
  },
);

it.each([
  ['/', 390],
  ['/', 412],
  ['/', 429],
  ['/zh.html', 390],
  ['/guides/', 360],
  ['/guides/index.zh.html', 320],
])('keeps the name and the menu of %s inside a window %i wide', async (path, width) => {
  const page = await open(path, width);
  const { name, menu, edge } = await page.evaluate(() => ({
    name: document.querySelector('.name')!.getBoundingClientRect().right,
    menu: document.querySelector('header nav')!.getBoundingClientRect(),
    edge: document.querySelector('.top .wrap')!.getBoundingClientRect().right,
  }));
  // The menu ends where the text below it ends, and does not run into the name.
  expect(menu.right).toBeLessThanOrEqual(edge + 0.5);
  expect(menu.left).toBeGreaterThanOrEqual(name + 8);
  await page.context().close();
});

it('folds the list of contents of a guide on a phone, copies its code, and marks the sentence that an answer rests on', async () => {
  const page = await open('/guides/add-ai-chat-to-your-website.html', 390, {
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const fold = page.locator('.page-nav-fold');
  const first = page.locator('.page-nav a').first();
  expect(await fold.textContent()).toBe('On this page');
  expect(await first.isVisible()).toBe(false);
  await fold.click();
  await first.click();
  // After the jump the list is out of the way again, and the place is the one that was asked for.
  expect([await fold.getAttribute('aria-expanded'), await first.isVisible()]).toEqual(['false', false]);
  expect(new URL(page.url()).hash).toBe(await first.getAttribute('href'));

  await page.locator('.copy').first().click();
  await page.locator('.copy[data-done]').waitFor();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    await page.locator('.guide pre').first().textContent(),
  );

  // The ask box at the end of the guide is the one of the assistant, and its answer leads back into the guide.
  expect(await page.locator('.onward .more a').count()).toBe(3);
  const box = page.locator('.onward [data-popbell-ask] input');
  await box.fill('Where does the line go in Shopify?');
  await box.press('Enter');
  await page.locator('a.cite').first().click();
  await page.waitForFunction(() => CSS.highlights.has('popbell-passage'));
  expect(new URL(page.url()).pathname).toBe('/guides/add-ai-chat-to-your-website.html');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.context().close();
});

it.each([
  ['/', 'Back to top', 1280],
  ['/zh.html', '回到顶部', 390],
  ['/details.html', 'Back to top', 390],
  ['/guides/install-on-your-server.zh.html', '回到顶部', 1280],
])('leads back up from far down %s with one click', async (path, name, width) => {
  const page = await open(path, width);
  const up = page.locator('.to-top');
  const top = () => page.evaluate(() => Math.round(scrollY));
  await page.locator('.launch').waitFor();
  expect(await up.isVisible()).toBe(false);
  // As far down as a jump from the menu to a part of the page leads.
  await page.evaluate(() => scrollTo({ top: 2600, behavior: 'instant' }));
  await page.getByRole('button', { name, exact: true }).waitFor();
  // It stands clear of the button of the assistant, and inside the window.
  const [mine, chat] = await Promise.all([up.boundingBox(), page.locator('.launch').boundingBox()]);
  expect(mine!.y + mine!.height).toBeLessThan(chat!.y - 4);
  expect(mine!.x + mine!.width / 2).toBeCloseTo(chat!.x + chat!.width / 2, 0);
  await up.click();
  await expect.poll(top, { timeout: 5000 }).toBe(0);
  await up.waitFor({ state: 'hidden' });
  expect(await page.evaluate(() => document.activeElement?.className)).toBe('name');
  await page.context().close();
});

it('says beside the text of a guide which part is being read', async () => {
  const page = await open('/guides/add-ai-chat-to-your-website.html', 1280);
  const current = () =>
    page.locator('.page-nav a[aria-current]').evaluateAll((links) => links.map((a) => a.textContent));
  expect(await current()).toEqual([]);
  await page
    .locator('.guide h2')
    .nth(2)
    .evaluate((heading) => heading.scrollIntoView());
  await expect.poll(current).toEqual([await page.locator('.guide h2').nth(2).textContent()]);
  await page.context().close();
});

it.each([
  ['/services.html', 1280, 3],
  ['/services.zh.html', 768, 2],
  ['/services.html', 320, 1],
])('draws what the setup covers on %s as boxes, %i wide', async (path, width, columns) => {
  const page = await open(path, width);
  const boxes = await page
    .locator('.scope li')
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().left));
  expect(boxes).toHaveLength(6);
  expect(new Set(boxes).size).toBe(columns);
  expect(await page.locator('.steps.down li').count()).toBe(4);
  // The way to a person stands at the top as well, so nobody has to read to the end for it.
  expect(await page.locator('.page-top [data-person]').isVisible()).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  await page.context().close();
});

it.each([320, 390, 768])('keeps every guide inside a window of %i pixels', async (width) => {
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  const page = await context.newPage();
  const lists = ['guides/', 'guides/index.zh.html'];
  const guides = [...lists];
  const wide: string[] = [];
  for (const path of guides) {
    await page.goto(new URL(path, `${base}/`).href, { waitUntil: 'domcontentloaded' });
    if (lists.includes(path)) {
      const links = await page
        .locator('.guides a')
        .evaluateAll((all) => all.map((link) => new URL((link as HTMLAnchorElement).href).pathname.slice(1)));
      guides.push(...links);
    }
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 0) wide.push(`${path}: ${over}`);
  }
  expect(guides.length).toBeGreaterThan(40);
  expect(wide).toEqual([]);
  await context.close();
});

it('offers both languages the same on the page for a wrong address', async () => {
  const page = await open('/guides/no-such-guide.html', 1280);
  const tops = await page
    .locator('.lost .go')
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top)));
  expect(tops[0]).toBe(tops[1]);
  await page.getByRole('link', { name: '使用指南' }).click();
  await page.getByRole('heading', { level: 1, name: '使用指南', exact: true }).waitFor();
  await page.context().close();
});

it.each([
  ['/', 1280],
  ['/zh.html', 1280],
  ['/', 1024],
  ['/zh.html', 768],
])('puts every numbered mark of %s next to its picture at %i wide', async (path, width) => {
  const page = await open(path, width);
  // scripts/pictures.mjs measures the places. A mark without one would be invisible. The marks stand outside
  // the pictures, so on a narrower screen they must not leave the window either.
  const marks = await page.locator('.dot').evaluateAll((dots) =>
    dots.map((dot) => {
      const box = dot.getBoundingClientRect();
      return {
        shown: getComputedStyle(dot).opacity === '1',
        inside: box.left >= 0 && box.right <= innerWidth,
      };
    }),
  );
  expect(marks.length).toBeGreaterThan(0);
  expect(marks.filter((mark) => !mark.shown || !mark.inside)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  await page.context().close();
});

it.each([
  ['en', 'demo-en', shellEn.trial, 'Export', 'Download'],
  ['zh', 'demo', shellZh.trial, '导出', '下载'],
])(
  'lets a guest look around the trial console, and says what it leaves out (%s)',
  async (lang, site, texts, ...names) => {
    const page = await open(`/try/?lang=${lang}#/sites/${site}/leads`, 1280);
    await page.locator('form button[type=submit]').click();
    await page.getByText(texts.note).waitFor();
    await page.getByRole('button', { name: names[0], exact: true }).click();
    await page.getByRole('button', { name: names[1], exact: true }).click();
    await page.getByText(texts.readOnly).waitFor();
    await page.goto(`${base}/try/?lang=${lang}#/sites/${site}/messages`);
    // Reading a message changes nothing, so there is nothing to refuse.
    const writes: string[] = [];
    page.on('request', (request) => request.method() !== 'GET' && writes.push(request.url()));
    await page.locator('.letter.is-unread button').first().click();
    await page.locator('.letter a[href^="mailto:"]').first().waitFor();
    await page.waitForLoadState('networkidle');
    expect(writes).toEqual([]);
    expect(await page.getByText(texts.readOnly).count()).toBe(0);
    await page.context().close();
  },
);
