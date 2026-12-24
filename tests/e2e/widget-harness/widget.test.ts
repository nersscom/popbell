import { setTimeout as wait } from 'node:timers/promises';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BROWSER, launchBrowser } from '../browser.ts';
import { type Harness, startHarness } from './server.ts';

/** What the tests put on the host page's window. */
interface TestWindow {
  globalsBefore: string[];
  seen: unknown[];
  keys: number;
  Popbell: unknown[];
}

let harness: Harness;
let browser: Browser;
let context: BrowserContext;
let problems: string[];

beforeAll(async () => {
  harness = await startHarness();
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
  await harness?.close();
});
beforeEach(async () => {
  harness.calls.length = 0;
  harness.pace = 3;
  harness.appearance = {};
  harness.handoff = {};
  harness.wary = false;
  harness.staff.online = false;
  harness.down = false;
  harness.elsewhere = '';
  problems = [];
  await newContext({ viewport: { width: 1440, height: 900 } });
});
afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});

async function newContext(options: Parameters<Browser['newContext']>[0]) {
  await context?.close();
  context = await browser.newContext(options);
  // Tests look inside; visitors and host scripts cannot.
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
    (window as unknown as TestWindow).globalsBefore = Object.keys(window);
  });
}

async function visit(path: string, host = '127.0.0.1'): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // What a browser itself reports about a failed request, or an icon the host page's own policy blocks.
    const expected = /Failed to load resource|CORS request did not succeed|favicon\.ico/;
    if (message.type() === 'error' && !expected.test(message.text())) problems.push(message.text());
  });
  await page.goto(harness.site.replace('127.0.0.1', host) + path);
  return page;
}

const calls = (path: string) => harness.calls.filter((call) => call.path === path);
const launcher = (page: Page) => page.getByRole('button', { name: 'Ask a question' });
const input = (page: Page) => page.locator('.panel textarea');
const answers = (page: Page) => page.locator('.a');
const finished = (page: Page, count = 1) =>
  page.waitForFunction((n) => {
    const host = Array.from(document.querySelectorAll('[data-popbell-ignore]')).find((el) => el.shadowRoot);
    return host?.shadowRoot?.querySelectorAll('.a .acts').length === n;
  }, count);

async function openPanel(page: Page) {
  await launcher(page).click();
  await input(page).waitFor();
}

async function ask(page: Page, text: string) {
  await input(page).fill(text);
  await input(page).press('Enter');
}

/** The name of what has the keyboard in the widget. */
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.getAttribute('aria-label') ?? '');

describe('conversation', () => {
  it('answers, cites and keeps the conversation on the next page', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    expect(await answers(page).locator('.md').innerText()).toContain('Yes, you can switch at any time');
    expect(await answers(page).locator('.cite').allInnerTexts()).toEqual(['1', '2']);

    await page.getByRole('link', { name: 'Refund policy', exact: true }).click();
    await page.waitForURL('**/refunds');
    await page.locator('.q', { hasText: 'Can I change plans later?' }).waitFor();
    expect(await page.locator('.now').innerText()).toContain('Refund policy');
    expect(calls('session')).toHaveLength(1);
    expect(calls('boot')).toHaveLength(2);
  });

  it('shows the open panel on the next page without waiting for the server', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/v1/boot', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${harness.site}/en/docs/refunds`);
    await answers(page).waitFor({ timeout: 3000 });
    expect(await page.locator('.panel').evaluate((el) => el.getAnimations().length)).toBe(0);
    release();
  });

  it('continues a running answer after navigation', async () => {
    harness.pace = 12;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await page.locator('.md li').nth(1).waitFor();
    await page.goto(`${harness.site}/en/docs/refunds`);
    await finished(page);
    expect(calls('ask')).toHaveLength(1);
    expect(calls('resume').length).toBeGreaterThan(0);
    expect(await page.locator('.md li').count()).toBe(12);
  });

  it('resumes after a broken connection', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'drop the line, then tell me the details');
    await finished(page);
    expect(calls('resume')).toHaveLength(1);
    expect(await answers(page).locator('.md').innerText()).toContain('unused months are refunded');
  });

  it('creates one session for two tabs that ask at the same moment, and shows both questions in both', async () => {
    const [a, b] = [await visit('/en/pricing'), await visit('/en/docs/refunds')];
    await openPanel(a);
    await openPanel(b);
    // Slow enough that both have asked before either has a conversation, also on a busy machine.
    await context.route('**/v1/session', async (route) => {
      await wait(1000);
      await route.continue().catch(() => {});
    });
    await Promise.all([ask(a, 'compare from tab one'), ask(b, 'install from tab two')]);
    await a.bringToFront();
    for (const page of [a, b]) {
      await page.locator('.q').nth(1).waitFor();
      await finished(page, 2);
    }
    expect(calls('session')).toHaveLength(1);
  });

  it('stops an answer and keeps what was visible', async () => {
    harness.pace = 20;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await page.locator('.md li').first().waitFor();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByText('Stopped').waitFor();
    const text = await page.locator('.md').innerText();
    await page.waitForTimeout(400);
    expect(await page.locator('.md').innerText()).toBe(text);
    expect(calls('stop')).toHaveLength(1);
  });

  it('shows the rest of an answer at once when the visitor asks the next question', async () => {
    harness.pace = 0;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await page.locator('.md.live').waitFor();
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    await ask(page, 'long explanation once more');
    await page.locator('.q').nth(1).waitFor();
    expect(await page.locator('.a').first().locator('.md.live').count()).toBe(0);
    expect(await page.locator('.a').first().locator('.acts').count()).toBe(1);
  });

  it('starts over after a confirmation, also on the server', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Delete and start over' }).click();
    await page.getByText('What would you like to know?').waitFor();
    expect(calls('reset')).toHaveLength(1);
    await ask(page, 'compare');
    await finished(page);
    expect(calls('session')).toHaveLength(2);
  });

  describe('that ends before the first question could be sent', () => {
    /** Asks while the server takes its time to create the conversation. */
    async function askEarly(): Promise<Page> {
      await context.route('**/v1/session', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        await route.continue();
      });
      const page = await visit('/en/pricing');
      await openPanel(page);
      await ask(page, 'Can I change plans later?');
      return page;
    }

    async function startOver(page: Page) {
      await page.getByRole('button', { name: 'More options' }).click();
      await page.getByRole('menuitem', { name: 'New conversation' }).click();
      await page.getByRole('button', { name: 'Delete and start over' }).click();
      await page.getByText('What would you like to know?').waitFor();
    }

    /** Only the next question is asked. */
    async function onlyNext(page: Page) {
      await expect.poll(() => calls('session')).toHaveLength(1);
      await ask(page, 'compare');
      await finished(page);
      expect(await page.locator('.q').count()).toBe(1);
      expect(calls('ask').map(({ body }) => body.text)).toEqual(['compare']);
    }

    it('leaves the question behind', async () => {
      const page = await askEarly();
      await startOver(page);
      await onlyNext(page);
    });

    it('leaves a question behind that was stopped', async () => {
      const page = await askEarly();
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await startOver(page);
      await onlyNext(page);
    });

    it('leaves the question behind when the visitor signs out', async () => {
      const page = await askEarly();
      const identify = (jwt: string | null) =>
        page.evaluate((value) => (window as unknown as TestWindow).Popbell.push(['identify', value]), jwt);
      await identify(`h.${Buffer.from('{"sub":"user-1"}').toString('base64url')}.s`);
      await identify(null);
      await page.getByText('What would you like to know?').waitFor();
      await onlyNext(page);
      expect(calls('identify')).toEqual([]);
    });
  });
});

describe('an app that shows another page while the widget starts', () => {
  /** What the router of an app does. */
  const goOn = (page: Page, path: string, title: string) =>
    page.evaluate(
      ([url, name]) => {
        history.pushState(null, '', url);
        document.title = name!;
        document.querySelector('main')!.innerHTML = `<h1>${name}</h1><p>Beans, roasted in small batches.</p>`;
      },
      [path, title],
    );
  const slowly = () =>
    context.route('**/v1/boot', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
  const started = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          (window as unknown as TestWindow).Popbell.push(['on', 'ready', () => resolve()]);
        }),
    );

  it('stays hidden where the owner wants no assistant', async () => {
    await slowly();
    const page = await visit('/en/pricing');
    await goOn(page, '/en/checkout', 'Checkout | Northwind');
    await started(page);
    expect(await launcher(page).isVisible()).toBe(false);
    await page.waitForTimeout(600);
    expect(await launcher(page).isVisible()).toBe(false);
  });

  it('knows which page the visitor is on', async () => {
    await slowly();
    const page = await visit('/en/pricing');
    await goOn(page, '/en/docs/refunds', 'Refund policy | Northwind');
    await started(page);
    await openPanel(page);
    expect(await page.locator('.now').innerText()).toContain('Refund policy');
    await page.getByRole('button', { name: 'How long does a refund take?' }).waitFor();
    expect(await page.getByRole('button', { name: 'Can I change plans later?' }).count()).toBe(0);
  });

  it('also knows it in a panel that was open before', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await slowly();
    await page.reload();
    await goOn(page, '/en/docs/refunds', 'Refund policy | Northwind');
    await started(page);
    expect(await page.locator('.now').innerText()).toContain('Refund policy');
    await page.getByRole('button', { name: 'How long does a refund take?' }).waitFor();
  });
});

describe.skipIf(BROWSER === 'webkit')('plain http', () => {
  it('creates one session for two tabs although Web Locks are missing', async () => {
    const [a, b] = [
      await visit('/en/pricing', 'www.example.test'),
      await visit('/en/pricing', 'www.example.test'),
    ];
    expect(await a.evaluate(() => isSecureContext)).toBe(false);
    await openPanel(a);
    await openPanel(b);
    await Promise.all([ask(a, 'compare from tab one'), ask(b, 'install from tab two')]);
    await finished(a, 2);
    await finished(b, 2);
    expect(calls('session')).toHaveLength(1);
  });

  it('shares the conversation between subdomains when data-domain is set', async () => {
    const docs = await visit('/en/pricing?domain=example.test', 'docs.example.test');
    await openPanel(docs);
    await ask(docs, 'Can I change plans later?');
    await finished(docs);
    const shop = await visit('/en/docs/refunds?domain=example.test', 'shop.example.test');
    await openPanel(shop);
    await shop.locator('.q', { hasText: 'Can I change plans later?' }).waitFor();
    expect(calls('session')).toHaveLength(1);
  });
});

describe('the window', () => {
  const box = async (page: Page) => (await page.locator('.panel').boundingBox())!;

  it('stays closed until somebody opens it, and is a small one in the corner then', async () => {
    const page = await visit('/en/pricing');
    await launcher(page).waitFor();
    expect(await page.locator('.panel').isVisible()).toBe(false);
    await openPanel(page);
    await expect.poll(() => box(page)).toEqual({ x: 1004, y: 256, width: 412, height: 620 });
  });

  it('grows and moves to the edge of the page with the buttons in its head, and comes back', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    const width = async () => (await box(page)).width;
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Large window').click();
    await expect.poll(width).toBeCloseTo(760, 0);
    await button('Small window').click();
    await expect.poll(width).toBeCloseTo(412, 0);
    await button('Sidebar').click();
    await expect.poll(async () => (await box(page)).height).toBe(900);
    expect(await button('Sidebar').getAttribute('aria-pressed')).toBe('true');
    await button('Sidebar').click();
    await expect.poll(() => box(page)).toEqual({ x: 1004, y: 256, width: 412, height: 620 });
    expect(await button('Sidebar').getAttribute('aria-pressed')).toBe('false');
  });

  it('opens the way the website asks for', async () => {
    const page = await visit('/en/pricing');
    await launcher(page).waitFor();
    const open = (view?: unknown) =>
      page.evaluate((how) => (window as unknown as TestWindow).Popbell.push(['open', how]), view);
    await open('side');
    await expect.poll(async () => (await box(page)).height).toBe(900);
    await open('wide');
    await expect.poll(async () => (await box(page)).width).toBeCloseTo(760, 0);
    // An event handler passes the event.
    await open({ type: 'click' });
    await expect.poll(async () => (await box(page)).width).toBeCloseTo(760, 0);
  });

  it('gives way to the passage it has marked, until it is used again', async () => {
    await newContext({ viewport: { width: 760, height: 800 } });
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const passage = () =>
      page.evaluate(() => {
        const [range] = Array.from(CSS.highlights.get('popbell-passage') ?? []);
        return (range as Range).getBoundingClientRect().toJSON() as DOMRect;
      });
    const isCovered = async () => {
      const [text, panel] = [await passage(), await box(page)];
      return (
        text.x + text.width > panel.x && text.y + text.height > panel.y && text.y < panel.y + panel.height
      );
    };
    await page.locator('.src a').first().click();
    await expect.poll(async () => (await box(page)).height).toBeLessThan(600);
    await expect.poll(isCovered).toBe(false);
    expect((await box(page)).height).toBeGreaterThanOrEqual(210);
    await input(page).click();
    await expect.poll(async () => (await box(page)).height).toBe(620);
  });

  it('starts with the greeting where the suggestions do not fit', async () => {
    await newContext({ viewport: { width: 700, height: 400 } });
    const page = await visit('/en/pricing');
    await openPanel(page);
    const list = page.locator('.list');
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(50);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
  });

  it('shows the answer, and no button over it, in the few lines that are left', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await finished(page);
    const isShown = () => page.locator('.jump').isVisible();
    await expect.poll(isShown).toBe(true);
    await page.setViewportSize({ width: 1440, height: 300 });
    await expect.poll(isShown).toBe(false);
    const below = () =>
      page.locator('.list').evaluate((list) => {
        const answer = Array.from(list.querySelectorAll('.a')).pop()!;
        return answer.getBoundingClientRect().top - list.getBoundingClientRect().top;
      });
    await expect.poll(below).toBeLessThan(30);
  });

  it('types an answer that arrives all at once', async () => {
    harness.pace = 0;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.evaluate(() => {
      const root = Array.from(document.querySelectorAll('[data-popbell-ignore]')).find(
        (el) => el.shadowRoot,
      )!;
      const seen: number[] = [];
      (window as unknown as TestWindow).seen = seen;
      const look = () => {
        const length = root.shadowRoot!.querySelector('.a .md')?.textContent?.length ?? 0;
        if (length !== (seen[seen.length - 1] ?? 0)) seen.push(length);
        requestAnimationFrame(look);
      };
      look();
    });
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const seen = (await page.evaluate(() => (window as unknown as TestWindow).seen)) as number[];
    // Without a graphics card, WebKit paints only a few times a second. The size of a step below counts there too.
    if (process.env.POPBELL_BROWSER !== 'webkit') expect(seen.length).toBeGreaterThan(5);
    expect(Math.max(...seen.map((n, i) => n - (seen[i - 1] ?? 0)))).toBeLessThan(120);
  });
});

describe('what the owner has set', () => {
  it('opens the panel that way until the visitor chooses another one', async () => {
    harness.appearance = { view: 'wide' };
    const page = await visit('/en/pricing');
    await openPanel(page);
    const width = async () => (await page.locator('.panel').boundingBox())!.width;
    await expect.poll(width).toBeCloseTo(760, 1);
    await page.getByRole('button', { name: 'Small window' }).click();
    await expect.poll(width).toBeCloseTo(412, 1);
    await page.reload();
    await input(page).waitFor();
    await expect.poll(width).toBeCloseTo(412, 1);
  });

  it('has room beside the page for a sidebar, or opens a window', async () => {
    harness.appearance = { view: 'side' };
    const page = await visit('/en/pricing');
    await openPanel(page);
    expect(await page.locator('.panel.side').count()).toBe(1);
    await newContext({ viewport: { width: 900, height: 800 } });
    const narrow = await visit('/en/pricing');
    await openPanel(narrow);
    expect(await narrow.locator('.panel.side').count()).toBe(0);
  });

  it.each([
    ['en', 'Written by AI, can be wrong', 'Do not enter passwords'],
    ['zh', '内容由 AI 生成，可能有误', '请勿填写密码、证件号'],
  ])('says in one line that AI writes the answers (%s)', async (lang, notice, advice) => {
    await newContext({ viewport: { width: 360, height: 700 } });
    let page = await visit(`/${lang}/pricing`);
    await page.locator('.launch').click();
    let fine = page.locator('.fine');
    expect(await fine.innerText()).toContain(notice);
    expect(await fine.evaluate((el) => el.clientHeight)).toBe(16);
    await input(page).fill('abc');
    expect(await fine.innerText()).toContain(advice);
    expect(await fine.evaluate((el) => el.clientHeight)).toBe(16);

    harness.appearance = { disclosure: '示例模型 A1' };
    await newContext({ viewport: { width: 360, height: 700 } });
    page = await visit(`/${lang}/pricing`);
    await page.locator('.launch').click();
    await input(page).fill('abc');
    fine = page.locator('.fine');
    expect(await fine.innerText()).toContain(`${notice} · 示例模型 A1`);
    expect(await fine.innerText()).not.toContain(advice);
  });

  it.skipIf(BROWSER !== 'chrome')('says so in copied answers as well', async () => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    await page.getByRole('button', { name: 'Copy answer' }).click();
    const copied = () => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(copied).toMatch(/^Yes, you can switch[\s\S]*\n\(Written by AI\)$/);
  });

  it('shows the check mark for a moment, also after a double click', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const copy = page.getByRole('button', { name: 'Copy answer' });
    const before = await copy.innerHTML();
    await copy.dblclick();
    await expect.poll(() => copy.innerHTML()).not.toBe(before);
    await expect.poll(() => copy.innerHTML()).toBe(before);
  });
});

describe('trouble', () => {
  it('stays invisible and silent when the server cannot be reached', async () => {
    const page = await visit('/en/pricing');
    await launcher(page).waitFor();
    await page.route('**/v1/**', (route) => route.abort());
    await page.reload();
    await page.waitForTimeout(500);
    expect(await launcher(page).count()).toBe(0);
  });

  it('counts down after rate limiting and then lets the visitor try again', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'limit me');
    await page.getByText(/You can ask again in \d+ s/).waitFor();
    expect(await page.getByRole('button', { name: 'Try again' }).isDisabled()).toBe(true);
    await page.waitForFunction(
      () => {
        const host = Array.from(document.querySelectorAll('[data-popbell-ignore]')).find(
          (el) => el.shadowRoot,
        );
        return host!.shadowRoot!.querySelector<HTMLButtonElement>('.fail .btn')?.disabled === false;
      },
      undefined,
      { timeout: 20_000 },
    );
  });

  it('offers a retry when a question cannot be sent', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.route('**/v1/ask', (route) => route.abort());
    await ask(page, 'Can I change plans later?');
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    await page.unroute('**/v1/ask');
    await retry.click();
    await finished(page);
    expect(await page.locator('.q').count()).toBe(1);
  });

  it('shows the old rating again when the new one was not saved', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const pressed = () =>
      page.locator('.acts [aria-pressed]').evaluateAll((all) => all.map((el) => el.ariaPressed));
    const [good, bad] = ['Helpful', 'Not helpful'].map((name) =>
      page.getByRole('button', { name, exact: true }),
    );
    await good!.click();
    await expect.poll(() => calls('feedback')).toHaveLength(1);
    await page.route('**/v1/feedback', (route) => route.abort());
    await bad!.click();
    await page.getByText('Your feedback was not saved. Please try again.').waitFor();
    expect(await pressed()).toEqual(['true', 'false']);
    // Twice in a row: neither has arrived.
    await good!.click();
    await good!.click();
    await expect.poll(pressed).toEqual(['true', 'false']);
    await page.unroute('**/v1/feedback');
    await bad!.click();
    await expect.poll(() => calls('feedback')).toHaveLength(2);
    expect(await pressed()).toEqual(['false', 'true']);
  });

  it('takes contacts after the conversation was deleted', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'What is the price for 20 people?');
    await finished(page);
    harness.forget();
    const lead = page.locator('.card.lead');
    await lead.getByRole('textbox').fill('ada@example.com');
    await lead.getByRole('textbox').press('Enter');
    await lead.getByText('We will reach you at ada@example.com.').waitFor();
    // The new conversation does not know what this is about.
    expect(calls('contact').map(({ body }) => body.message)).toEqual([
      '',
      'What is the price for 20 people?',
    ]);

    harness.forget();
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'Leave a message' }).click();
    await page.getByLabel('Email or phone').fill('ada@example.com');
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByRole('heading', { name: 'Message sent' }).waitFor();
    // Both were sent twice, first with the token of a conversation that was gone.
    expect(new Set(calls('contact').map(({ body }) => body.token)).size).toBe(3);
    expect(calls('contact')).toHaveLength(4);
  });

  it('goes on by itself after the server was away while the page loaded', async () => {
    harness.pace = 20;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await page.locator('.md li').first().waitFor();
    // What a proxy says while its server is being restarted.
    await page.route('**/v1/**', (route) => route.fulfill({ status: 502, body: '<h1>Bad gateway</h1>' }));
    await page.goto(`${harness.site}/en/docs/refunds`);
    await page.locator('.md li').first().waitFor();
    await page.waitForTimeout(500);
    await page.unrouteAll();
    await finished(page);
    expect(await page.locator('.md li').count()).toBe(12);
    expect(calls('ask')).toHaveLength(1);
  });

  it('brings the rest of an answer as soon as there is a connection again', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.route('**/v1/resume', (route) => route.abort());
    await ask(page, 'drop the line, then tell me the details');
    await page.getByText('The connection was lost.').waitFor({ timeout: 15_000 });
    await page.unrouteAll();
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await finished(page);
    expect(await page.locator('.fail').count()).toBe(0);
    expect(calls('ask')).toHaveLength(1);
  });

  it('takes a message when there is no answer', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Do you deliver to Mars?');
    await page.locator('.card').getByRole('button', { name: 'Leave a message' }).click();
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByText('Please fill in this field.').waitFor();
    await page.getByLabel('Email or phone').fill('ada@example.com');
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByRole('heading', { name: 'Message sent' }).waitFor();
    // Nobody can be reached with a sentence, but the visitor may know better.
    await page.getByRole('button', { name: 'Back to the conversation' }).last().click();
    await page.locator('.card').getByRole('button', { name: 'Leave a message' }).click();
    await page.getByLabel('Email or phone').fill('Please call me about 10 roasters');
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByText('does not look like').waitFor();
    expect(calls('contact')).toHaveLength(1);
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByRole('heading', { name: 'Message sent' }).waitFor();
    expect(calls('contact')[0]!.body).toMatchObject({
      contact: 'ada@example.com',
      message: 'Do you deliver to Mars?',
    });
  });
});

describe('asking a possible buyer for a contact', () => {
  const lead = (page: Page) => page.locator('.card.lead');
  const field = (page: Page) => lead(page).getByRole('textbox');

  it('takes it in one line below the answer, and does not ask again', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'What is the price for 20 people?');
    await field(page).fill('ok');
    await field(page).press('Enter');
    await lead(page).getByRole('alert').getByText('does not look like').waitFor();
    await field(page).press('Enter');
    await field(page).fill('Please send me an offer by Friday');
    await field(page).press('Enter');
    await lead(page).getByRole('alert').waitFor();
    expect(calls('contact')).toEqual([]);
    const other = await visit('/en/pricing');
    await openPanel(other);
    await lead(other).waitFor();

    await field(page).fill(' ada@example.com ');
    await field(page).press('Enter');
    await lead(page).getByText('We will reach you at ada@example.com.').waitFor();
    expect(calls('contact').map(({ body }) => body)).toMatchObject([
      { contact: 'ada@example.com', message: '' },
    ]);
    expect(await page.locator('.card').count()).toBe(1);
    // The other tab knows, and so does the next page.
    await lead(other).waitFor({ state: 'detached' });
    await page.reload();
    await finished(page);
    expect(await lead(page).count()).toBe(0);
  });

  it('fills in what the visitor typed, sends nothing by itself and keeps it out of the storage', async () => {
    const page = await visit('/zh/pricing');
    await page.getByRole('button', { name: '提问' }).click();
    await ask(page, '我的电话是 13800138000');
    await lead(page).waitFor();
    expect(await field(page).inputValue()).toBe('13800138000');
    expect(calls('contact')).toEqual([]);
    await page.waitForTimeout(600);
    const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
    expect(stored).toContain('offerContact');
    expect(stored).not.toContain('"contact":"13800138000"');
  });

  it('stays filled in when it cannot be sent, and offers a person who is there', async () => {
    harness.staff.online = true;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'What is the price for 20 people?');
    await lead(page).getByRole('button', { name: 'Talk to a person' }).waitFor();
    await page.route('**/v1/contact', (route) => route.abort());
    await field(page).fill('ada@example.com');
    await lead(page).getByRole('button', { name: 'Send' }).click();
    await lead(page).getByRole('alert').getByText('connection was lost').waitFor();
    expect(await field(page).inputValue()).toBe('ada@example.com');
    await page.unroute('**/v1/contact');
    await lead(page).getByRole('button', { name: 'Send' }).click();
    await lead(page).getByText('Got it').waitFor();
  });
});

describe('talking to a person', () => {
  const strip = (page: Page) => page.locator('.strip');
  const unsent = (page: Page) => page.locator('.q .note:visible');
  const talk = (page: Page) => page.getByRole('button', { name: 'Talk to a person' });
  /** What is in the conversation, without the first question and its answer. */
  const said = (page: Page) => page.locator('.q ~ .event, .event ~ .q, .p-t').allInnerTexts();
  const hide = (page: Page, hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);

  beforeEach(() => {
    harness.staff.online = true;
    harness.staff.ahead = 0;
  });

  /** A visitor who got no answer and asked for a person. */
  async function request(page: Page) {
    await openPanel(page);
    await ask(page, 'Do you deliver to Mars?');
    await talk(page).click();
    await page.getByRole('button', { name: 'Cancel' }).waitFor();
  }
  async function join(page: Page) {
    await request(page);
    harness.staff.join('Li');
    await page.getByRole('button', { name: 'End conversation' }).waitFor();
  }

  it('waits in the queue, talks, and goes back to the assistant', async () => {
    harness.staff.ahead = 2;
    const page = await visit('/en/pricing');
    await request(page);
    expect(await strip(page).innerText()).toContain('2 ahead of you');
    expect(await page.locator('.a .card').count()).toBe(0);
    await ask(page, 'I would like it by Friday');
    harness.staff.advance(0);
    await expect.poll(() => strip(page).innerText()).not.toContain('ahead');

    harness.staff.join('Li');
    await expect.poll(() => strip(page).innerText()).toContain('Li is talking with you');
    expect(await page.locator('.fine').innerText()).not.toContain('Written by AI');
    harness.staff.type();
    await expect.poll(() => strip(page).innerText()).toContain('Li is typing');
    const text = `<img src=x onerror=alert(1)> **2 * 3**\n${harness.site}/en/docs/refunds or https://evil.example/`;
    harness.staff.say(text);
    const reply = page.locator('.p');
    await reply.waitFor();
    expect(await reply.locator('.p-t').innerText()).toBe(text);
    expect(await reply.locator('.p-t *').evaluateAll((els) => els.map((el) => el.tagName))).toEqual(['A']);
    expect(await reply.locator('.src, .acts').count()).toBe(0);
    expect(await strip(page).innerText()).toContain('Li is talking with you');
    expect(calls('say').map((call) => call.body.text)).toEqual(['I would like it by Friday']);
    const live = page.locator('.panel .sr[role=status]');
    expect(await live.innerText()).toMatch(/Connecting you.*Li joined the conversation.*Li: <img/s);

    await page.getByRole('button', { name: 'End conversation' }).click();
    await page.locator('.event', { hasText: 'The assistant answers from here' }).waitFor();
    expect(await strip(page).isVisible()).toBe(false);
    expect(await page.locator('.fine').innerText()).toContain('Written by AI');
    await expect.poll(() => harness.staff.connections()).toBe(0);
    await ask(page, 'Can I change plans later?');
    await finished(page, 2);
  });

  it('shows at once that staff step in, although nobody asked for them', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I get a discount?');
    await finished(page, 1);
    await expect.poll(() => harness.staff.connections()).toBe(1);
    harness.staff.join('Li');
    harness.staff.say('Yes, 10 percent this week');
    await expect.poll(() => strip(page).innerText()).toContain('Li is talking with you');
    expect(await page.locator('.p-t').innerText()).toBe('Yes, 10 percent this week');
    expect(calls('human')).toEqual([]);
    // The assistant's answer is not repeated.
    expect(await page.locator('.q').count()).toBe(1);
  });

  it('offers the contact form, and no person, when nobody is there', async () => {
    harness.staff.online = false;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Do you deliver to Mars?');
    const card = page.locator('.a .card');
    await card.waitFor();
    expect(await card.getByRole('button').allInnerTexts()).toEqual(['Leave a message']);

    // The page is older than the change: only the server knows that everyone has left.
    harness.staff.online = true;
    await page.reload();
    await talk(page).waitFor();
    harness.staff.online = false;
    await talk(page).click();
    await page.getByText('Nobody is available right now').waitFor();
    await page.getByLabel('Email or phone').fill('ada@example.com');
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.getByRole('heading', { name: 'Message sent' }).waitFor();
    await page.locator('.done .btn').click();
    expect(await talk(page).count()).toBe(0);
  });

  it('opens the contact form with one click when nobody came', async () => {
    const page = await visit('/en/pricing');
    await request(page);
    harness.staff.miss();
    await page.locator('.event').getByRole('button', { name: 'Leave a message' }).click();
    expect(await page.getByLabel('Message').inputValue()).toBe('Do you deliver to Mars?');
  });

  it('offers a person who has come since the page was opened', async () => {
    harness.staff.online = false;
    const page = await visit('/en/pricing');
    const later = () =>
      page.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 61_000;
      });
    const isOffered = async () => {
      await page.getByRole('button', { name: 'More options' }).click();
      const isVisible = await page.getByRole('menuitem', { name: 'Talk to a person' }).isVisible();
      await page.keyboard.press('Escape');
      return isVisible;
    };
    await openPanel(page);
    expect(await isOffered()).toBe(false);
    harness.staff.online = true;
    await ask(page, 'Can I change plans later?');
    await finished(page);
    // The server has just been asked. Once a minute is enough.
    expect(calls('suggest')).toHaveLength(0);
    await later();
    await ask(page, 'And what does it cost?');
    await expect.poll(isOffered).toBe(true);
    await later();
    await ask(page, 'Do you deliver to Mars?');
    expect(calls('suggest')).toHaveLength(1);
  });

  it('does not offer a person when the owner has switched it off', async () => {
    harness.handoff = { live: false, url: 'https://help.example/' };
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Do you deliver to Mars?');
    await page.locator('.card').getByRole('link', { name: 'Contact us' }).waitFor();
    expect(await talk(page).count()).toBe(0);
    await page.getByRole('button', { name: 'More options' }).click();
    expect(await page.getByRole('menuitem', { name: 'Talk to a person' }).isVisible()).toBe(false);
  });

  it('continues on the next page and brings what was written on the way', async () => {
    const page = await visit('/en/pricing');
    await join(page);
    await page.route('**/v1/say', (route) => route.abort());
    await ask(page, 'sent while the line was down');
    await unsent(page).waitFor();
    await page.route('**/v1/live', (route) => route.abort());
    harness.staff.cut();
    harness.staff.say('said while the line was down');
    await page.unrouteAll();
    await page.goto(`${harness.site}/en/docs/refunds`);
    await page.locator('.p-t', { hasText: 'said while the line was down' }).waitFor();
    await expect.poll(() => unsent(page).count()).toBe(0);
    const texts = ['sent while the line was down', 'said while the line was down'];
    for (const text of texts) expect(await page.locator('.q, .p-t', { hasText: text }).count(), text).toBe(1);
    expect(new Set(calls('say').map((call) => call.body.clientId)).size).toBe(1);
    expect(await strip(page).innerText()).toContain('Li is talking with you');
  });

  it('comes back after the line was cut and shows everything once', async () => {
    const page = await visit('/en/pricing');
    await join(page);
    harness.staff.say('one');
    await page.getByText('one', { exact: true }).waitFor();
    harness.staff.cut();
    harness.staff.say('two');
    await page.getByText('two', { exact: true }).waitFor();
    harness.staff.say('three');
    await page.getByText('three', { exact: true }).waitFor();
    expect(await page.locator('.p-t').allInnerTexts()).toEqual(['one', 'two', 'three']);
    const [first, second] = calls('live').map((call) => call.body.after);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it('shows a message next to the launcher while the panel is closed, also on the next page', async () => {
    const page = await visit('/en/pricing');
    await join(page);
    await page.getByRole('button', { name: 'Close' }).click();
    harness.staff.say('Your order has left our house.');
    const tip = page.locator('.tip', { hasText: 'Your order has left' });
    await tip.waitFor();
    const news = page.getByRole('button', { name: 'Ask a question (New message)' });
    await news.waitFor();
    await page.goto(`${harness.site}/en/docs/refunds`);
    await tip.waitFor();
    await tip.getByRole('button', { name: 'Dismiss' }).click();
    expect(await tip.count()).toBe(0);
    await page.locator('.launch').click();
    await page.locator('.p-t', { hasText: 'Your order has left' }).waitFor();
    await page.getByRole('button', { name: 'Close' }).click();
    await launcher(page).waitFor();
    expect(await news.count()).toBe(0);
  });

  it('needs one connection for two tabs and tells the one in the background', async () => {
    const front = await visit('/en/pricing');
    const back = await visit('/en/docs/refunds');
    await launcher(back).waitFor();
    await hide(back, true);
    await join(front);
    harness.staff.say('hello from Li');
    await back.locator('.tip', { hasText: 'hello from Li' }).waitFor();
    expect(harness.staff.connections()).toBe(1);

    await hide(back, false);
    await expect.poll(() => harness.staff.connections()).toBe(2);
    await back.locator('.launch').click();
    await ask(back, 'written in the other tab');
    for (const page of [front, back]) {
      await page.locator('.q', { hasText: 'written in the other tab' }).waitFor();
      expect(await page.locator('.p-t').allInnerTexts()).toEqual(['hello from Li']);
      expect(await page.locator('.q').count()).toBe(2);
    }
  });

  it('sends a question to the person who has stepped in without being asked', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    harness.staff.join('Li');
    await ask(page, 'And what does it cost?');
    await expect.poll(() => strip(page).innerText()).toContain('Li is talking with you');
    expect(calls('say').map((call) => call.body.text)).toEqual(['And what does it cost?']);
    expect(await page.getByText('And what does it cost?').count()).toBe(1);
    expect(await page.locator('.fail').count()).toBe(0);
  });

  it('puts selected text into the message, because staff sees nothing else', async () => {
    const page = await visit('/en/docs/refunds');
    await join(page);
    await page.locator('main p').nth(1).click({ clickCount: 3 });
    await page.getByRole('button', { name: 'Ask about this' }).click();
    await ask(page, 'Does this include me?');
    await expect.poll(() => calls('say').length).toBe(1);
    expect(calls('say')[0]!.body.text).toMatch(/^“Every first payment .*”\nDoes this include me\?$/);
    expect(await page.locator('.clip').isVisible()).toBe(false);
  });

  it('solves the challenge when the server finds the pace suspicious', async () => {
    const page = await visit('/en/pricing');
    await join(page);
    harness.wary = true;
    await ask(page, 'One more thing');
    await expect.poll(() => calls('say').length).toBe(2);
    expect((await said(page)).at(-1)).toMatch(/One more thing$/);
    expect(await page.locator('.fail').count()).toBe(0);
  });

  it('ends the conversation before it starts over', async () => {
    const page = await visit('/en/pricing');
    await join(page);
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'New conversation' }).click();
    await page.getByRole('button', { name: 'Delete and start over' }).click();
    await page.getByText('What would you like to know?').waitFor();
    // The screen is empty at once, the server hears of it after that.
    await expect.poll(() => calls('reset').length).toBe(1);
    const order = harness.calls.map(({ path, body }) => (path === 'human' ? body.action : path));
    expect(order.indexOf('leave')).toBeGreaterThan(0);
    expect(order.indexOf('leave')).toBeLessThan(order.indexOf('reset'));
    expect(await strip(page).isVisible()).toBe(false);
    expect(await said(page)).toEqual([]);
  });

  it('can be started by the page, which hears what happens', async () => {
    await context.addInitScript(() => {
      const seen: unknown[] = [];
      Object.assign(window, { seen });
      (window as unknown as TestWindow).Popbell = [
        [
          'on',
          'human',
          (detail: { state: { stage: string } | null; unread: boolean }) =>
            seen.push([detail.state?.stage ?? null, detail.unread]),
        ],
        ['talkToHuman'],
      ];
    });
    const page = await visit('/en/pricing');
    await page.getByRole('button', { name: 'Cancel' }).waitFor();
    harness.staff.join('Li');
    await page.getByRole('button', { name: 'End conversation' }).waitFor();
    await page.getByRole('button', { name: 'Close' }).click();
    harness.staff.say('hello');
    await page.locator('.tip').waitFor();
    expect(await page.evaluate(() => (window as unknown as TestWindow).seen)).toEqual([
      ['waiting', false],
      ['active', false],
      ['active', true],
    ]);
  });
});

describe('before the visitor uses it', () => {
  const stored = async (page: Page) => [
    await page.evaluate(() => Object.keys({ ...sessionStorage, ...localStorage })),
    await context.cookies(),
  ];

  it('stores nothing in the browser', async () => {
    let page = await visit('/en/pricing');
    await launcher(page).hover();
    await page.locator('.tip').waitFor();
    expect(await stored(page)).toEqual([[], []]);
    await page.goto(`${harness.site}/en/docs/refunds`);
    await launcher(page).waitFor();
    // Longer than it takes to save something.
    await page.waitForTimeout(600);
    expect(await stored(page)).toEqual([[], []]);
    // Nor on the way out of a page.
    await page.reload();
    await launcher(page).waitFor();
    expect(await stored(page)).toEqual([[], []]);

    // From the first use on, everything is there on the next page.
    await openPanel(page);
    await input(page).fill('How long');
    await page.goto(`${harness.site}/en/pricing`);
    expect(await input(page).inputValue()).toBe('How long');

    // A question that was sent away stays away. That has to be remembered as well.
    page = await visit('/en/pricing');
    await page.locator('.tip').getByRole('button', { name: 'Dismiss' }).click();
    expect((await stored(page))[0]).toContain('popbell:demo:ui');
    await page.reload();
    await launcher(page).waitFor();
    await page.waitForTimeout(3000);
    expect(await page.locator('.tip').count()).toBe(0);
  });

  it('tells the server title and headings only where they are of use', async () => {
    const sent = () => harness.calls.map(({ path, body }) => [path, body.page.title, body.page.headings]);
    // The server has read this page and has questions about it.
    const page = await visit('/en/pricing');
    await page.locator('.tip').waitFor();
    expect(sent()).toEqual([['boot', '', undefined]]);
    // The assistant is hidden here.
    harness.calls.length = 0;
    await page.goto(`${harness.site}/en/checkout`);
    await expect.poll(() => calls('boot')).toHaveLength(1);
    await page.evaluate(() => history.pushState({}, '', '/en/checkout/done'));
    await expect.poll(() => calls('suggest')).toHaveLength(1);
    await page.waitForTimeout(500);
    expect(sent()).toEqual([
      ['boot', '', undefined],
      ['suggest', '', undefined],
    ]);
    // It has not read this one, so the question is made from the heading.
    harness.calls.length = 0;
    await page.goto(`${harness.site}/en/news`);
    await page.locator('.tip').getByText('Checkout').waitFor();
    expect(sent()).toEqual([
      ['boot', '', undefined],
      ['suggest', 'Checkout | Northwind', ['Checkout']],
    ]);
  });

  it.skipIf(BROWSER !== 'chrome').for([
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ])('moves nothing when the button and a question appear: $width px', async (viewport) => {
    await newContext({ viewport });
    const page = await visit('/en/pricing');
    await page.evaluate(() => {
      (window as unknown as TestWindow).seen = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) (window as unknown as TestWindow).seen.push(entry);
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.locator('.tip').waitFor();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as TestWindow).seen.length)).toBe(0);
  });
});

describe('page awareness', () => {
  it('sends the content around the question but nothing the visitor typed into the page', async () => {
    const page = await visit('/en/docs/refunds');
    await page.evaluate(() => {
      const form = document.createElement('div');
      form.innerHTML =
        '<input id="card" value="4111111111111111"><textarea>private draft</textarea><p data-popbell-ignore>Balance 1234</p>';
      document.querySelector('main')!.append(form);
    });
    await openPanel(page);
    await ask(page, 'How long does a refund take?');
    await finished(page);
    const { page: sent } = calls('ask')[0]!.body;
    expect(sent.title).toBe('Refund policy | Northwind');
    expect(sent.headings).toContain('Annual plans');
    expect(sent.excerpt).toContain('three to five days');
    expect(JSON.stringify(harness.calls)).not.toMatch(/4111111111111111|private draft|Balance/);
  });

  it('follows client-side navigation, hides where configured and comes back', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.getByText('Which plan fits a team of five?').waitFor();
    await page.evaluate(() => {
      history.pushState({}, '', '/en/docs/refunds');
      document.title = 'Refund policy | Northwind';
    });
    await page.getByText('Are annual plans refundable?').waitFor();
    expect(await page.locator('.now').innerText()).toContain('Refund policy');
    await page.evaluate(() => history.pushState({}, '', '/en/checkout'));
    await page.locator('.panel').waitFor({ state: 'hidden' });
    await page.goBack();
    await page.locator('.panel').waitFor({ state: 'visible' });
    expect(calls('boot')).toHaveLength(1);
  });

  it('survives a replaced body, as Turbo does it', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await finished(page);
    const before = await page.locator('.list').evaluate((el) => (el.scrollTop = 120));
    await page.waitForTimeout(100);
    await page.evaluate(() => {
      const body = document.createElement('body');
      body.innerHTML = '<main><h1>New page</h1></main>';
      document.body.replaceWith(body);
    });
    await expect.poll(() => page.locator('.list').evaluate((el) => el.scrollTop)).toBe(before);
    expect(await page.locator('.panel').evaluate((el) => el.getAnimations().length)).toBe(0);
  });

  it('tells two sections of the same name apart', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'When does a downgrade start?');
    await finished(page);
    const [first, second] = await page.locator('.src a span').allTextContents();
    expect(first).toMatch(/^Changing plans · You can switch plans at any time/);
    expect(second).toBe('Changing plans · A downgrade starts with the next billing period.');
  });

  it('shows the words of a source that this page no longer has', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    await page.evaluate(() => {
      for (const p of Array.from(document.querySelectorAll('p'))) p.textContent = 'New words.';
    });
    await page.locator('.src a').first().click();
    const card = page.locator('.pop');
    await card.waitFor();
    expect(await card.locator('mark').innerText()).toMatch(/^You can switch plans/);
    expect(await card.getByRole('button').count()).toBe(0);
  });

  it('marks the cited passage on this page and on another one', async () => {
    const marked = (page: Page) =>
      page.evaluate(() =>
        Array.from(CSS.highlights.get('popbell-passage') ?? [], (range) =>
          (range as Range).toString().replace(/\s+/g, ' '),
        ),
      );
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const html = await page.evaluate(() => document.querySelector('main')!.innerHTML);
    await page.locator('.cite').first().click();
    expect((await marked(page))[0]).toMatch(/^You can switch plans at any time.*rest of the month\.$/);
    expect(await page.evaluate(() => document.querySelector('main')!.innerHTML)).toBe(html);

    await page.locator('.src a').nth(1).click();
    await page.waitForURL('**/refunds');
    await expect
      .poll(() => marked(page))
      .toEqual([
        'Annual plans are refunded in full during the first 30 days. After that, we refund the unused months.',
      ]);
    expect(await page.locator('.panel').isVisible()).toBe(true);
  });

  it.skipIf(BROWSER === 'webkit')('unfolds the passage of another website, and opens it there', async () => {
    harness.elsewhere = harness.site.replace('127.0.0.1', 'docs.example.test');
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    await page.locator('.src button').first().click();
    expect(await page.locator('.quote:visible mark').innerText()).toContain('You can switch plans');
    const [tab] = await Promise.all([context.waitForEvent('page'), page.locator('.quote:visible a').click()]);
    expect(tab.url()).toContain(`${harness.elsewhere}/en/pricing#:~:text=You`);
    expect(page.url()).toContain('/en/pricing');
  });

  it('marks the passage with boxes of its own where the highlight API is missing', async () => {
    await context.addInitScript(() => Reflect.deleteProperty(window, 'Highlight'));
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const html = await page.evaluate(() => document.querySelector('main')!.innerHTML);
    await page.locator('.cite').first().click();
    await page.locator('.mark').first().waitFor();
    // Boxes follow the text while the page scrolls to it.
    await page.waitForTimeout(700);
    const boxes = await page
      .locator('.mark')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
    expect(boxes.length).toBeGreaterThan(1);
    const passage = await page.locator('main p', { hasText: 'You can switch plans' }).boundingBox();
    for (const top of boxes) {
      expect(top).toBeGreaterThanOrEqual(passage!.y - 4);
      expect(top).toBeLessThan(passage!.y + passage!.height);
    }
    expect(await page.evaluate(() => document.querySelector('main')!.innerHTML)).toBe(html);
  });

  it('asks about selected text', async () => {
    const page = await visit('/en/docs/refunds');
    await launcher(page).waitFor();
    await page.locator('main p').nth(1).click({ clickCount: 3 });
    await page.getByRole('button', { name: 'Ask about this' }).click();
    await page.locator('.clip', { hasText: 'Every first payment' }).waitFor();
    await ask(page, 'What does it mean?');
    await finished(page);
    expect(calls('ask')[0]!.body.page.selection).toContain('refunded within 14 days');
    expect(await page.locator('.clip').isVisible()).toBe(false);
  });
});

describe('living in someone else’s page', () => {
  const look = (page: Page) =>
    page.locator('.panel').evaluate((panel) => {
      const pick = (selector: string) => {
        const el = panel.querySelector(selector)!;
        const style = getComputedStyle(el);
        const { width, height } = el.getBoundingClientRect();
        return [
          selector,
          Math.round(width),
          Math.round(height),
          style.fontSize,
          style.fontStyle,
          style.display,
          style.letterSpacing,
          style.direction,
        ];
      };
      const box = panel.getBoundingClientRect();
      return {
        box: [box.left, box.top, box.width, box.height].map(Math.round),
        parts: ['h2', '.hello h3', '.row', '.row svg', 'textarea', '.go', '.fine'].map(pick),
      };
    });

  it('looks the same under any host CSS', async () => {
    const reference = await visit('/en/pricing');
    await openPanel(reference);
    // Until the window has opened, it is a little smaller.
    await expect.poll(async () => (await reference.locator('.panel').boundingBox())!.width).toBe(412);
    await reference.waitForTimeout(400);
    const expected = await look(reference);
    for (const variant of ['reset', 'huge', 'rtl', 'filter', 'csp']) {
      const page = await visit(`/${variant}/pricing`);
      await openPanel(page);
      await expect.poll(() => look(page), { message: variant, timeout: 5000 }).toEqual(expected);
    }
  });

  it('works under a strict content security policy with trusted types', async () => {
    const page = await visit('/csp/pricing');
    await openPanel(page);
    await ask(page, 'compare the plans');
    await finished(page);
    await page.locator('.cite').first().click();
    expect(await page.evaluate(() => CSS.highlights.has('popbell-passage'))).toBe(true);
  });

  it.each(['html-moved', 'html-contained'])('stays in the window when the page is %s', async (variant) => {
    const page = await visit(`/${variant}/pricing`);
    const place = async (selector: string) => {
      const { x, y, width } = (await page.locator(selector).boundingBox())!;
      return [x, y, width].map(Math.round);
    };
    await launcher(page).waitFor();
    await page.evaluate(() => scrollTo(0, 500));
    expect(await place('.launch')).toEqual([1362, 822, 54]);
    await openPanel(page);
    await expect.poll(() => place('.panel')).toEqual([1004, 256, 412]);
    await ask(page, 'Can I change plans later?');
    await finished(page);
  });

  it('comes back into the window when a menu moves the page', async () => {
    const page = await visit('/en/pricing');
    await launcher(page).waitFor();
    await page.evaluate(() => {
      document.documentElement.style.transform = 'translateX(-200px)';
      const open = document.createElement('button');
      open.id = 'help';
      open.textContent = 'Help';
      open.onclick = () => (window as unknown as TestWindow).Popbell.push(['open']);
      document.querySelector('h1')!.append(open);
    });
    await page.locator('#help').click();
    await expect.poll(async () => (await page.locator('.panel').boundingBox())!.x).toBe(1004);
  });

  it('lets go when something keeps taking it out of the page', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.getByRole('button', { name: 'Sidebar' }).click();
    const removals = await page.evaluate(async () => {
      let count = 0;
      const block = () => {
        const host = document.querySelector('[data-popbell-ignore]');
        if (!host) return;
        count++;
        host.remove();
      };
      new MutationObserver(block).observe(document, { childList: true, subtree: true });
      block();
      await new Promise((resolve) => setTimeout(resolve, 500));
      return count;
    });
    expect(removals).toBeLessThan(20);
    // The page has all of its width again.
    expect(await page.evaluate(() => document.body.getBoundingClientRect().right)).toBe(1440);
  });

  it.each(['moved', 'contained', 'zoomed'])('stays in the window when the body is %s', async (variant) => {
    const page = await visit(`/${variant}/pricing`);
    const { width, x, y } = (await launcher(page).boundingBox())!;
    await page.evaluate(() => scrollTo(0, 200));
    expect((await launcher(page).boundingBox())!.y).toBe(y);
    expect([width, x + width, y + width]).toEqual([54, 1416, 876]);
    await openPanel(page);
    await page.getByRole('button', { name: 'Sidebar' }).click();
    // The page ends where the sidebar begins.
    const edge = () => page.evaluate(() => Math.round(document.body.getBoundingClientRect().right));
    await expect.poll(edge).toBe(1037);
    await expect.poll(async () => Math.round((await page.locator('.panel').boundingBox())!.x)).toBe(1037);
  });

  it('answers in a sandboxed frame, which has no storage and no locks', async () => {
    const page = await visit('/en/pricing');
    await page.setContent(
      `<iframe sandbox="allow-scripts" src="${harness.site}/en/pricing" width="1000" height="700"></iframe>`,
    );
    const frame = page.frameLocator('iframe');
    await frame.getByRole('button', { name: 'Ask a question' }).click();
    await frame.locator('.panel textarea').fill('Can I change plans later?');
    await frame.locator('.panel textarea').press('Enter');
    await frame.locator('.acts').waitFor();
  });

  it('does not turn dark because a dialog dims the page', async () => {
    const page = await visit('/en/pricing');
    await launcher(page).waitFor();
    const theme = () => page.locator('.popbell').first().getAttribute('data-theme');
    for (const look of ['background: #000; opacity: .6', 'background: #000b']) {
      await page.evaluate((css) => {
        const veil = document.createElement('div');
        veil.style.cssText = `position: fixed; inset: 0; ${css}`;
        document.body.append(veil);
        document.body.className = 'open';
      }, look);
      await page.waitForTimeout(500);
      expect(await theme()).toBe('light');
      await page.evaluate(() => {
        document.body.className = '';
        document.body.lastElementChild!.remove();
      });
    }
  });

  it('adds one global, works when included twice and runs calls queued before it loaded', async () => {
    await context.addInitScript(() => {
      (window as unknown as TestWindow).seen = [];
      (window as unknown as TestWindow).Popbell = [
        ['on', 'open', () => (window as unknown as TestWindow).seen.push('open')],
        ['setContext', { sku: 'A-100' }],
        ['ask', 'Can I change plans later?'],
      ];
    });
    const page = await visit('/en/pricing?twice=1');
    await finished(page);
    expect(await page.locator('.panel').count()).toBe(1);
    expect(await page.evaluate(() => (window as unknown as TestWindow).seen)).toEqual(['open']);
    expect(calls('ask')[0]!.body.page.vars).toEqual({ sku: 'A-100' });
    const added = await page.evaluate(() => {
      const before = new Set([...(window as unknown as TestWindow).globalsBefore, 'globalsBefore', 'seen']);
      return Object.keys(window).filter((key) => !before.has(key));
    });
    expect(added).toEqual(['Popbell']);
  });

  it('keeps typing away from host shortcuts and never sends while composing', async () => {
    const page = await visit('/en/pricing');
    await page.evaluate(() => {
      (window as unknown as TestWindow).keys = 0;
      document.addEventListener('keydown', () => (window as unknown as TestWindow).keys++);
    });
    await openPanel(page);
    await input(page).pressSequentially('hi/');
    await input(page).press('Shift+Enter');
    const keys = () => page.evaluate(() => (window as unknown as TestWindow).keys);
    expect(await keys()).toBe(0);
    // Pressing K while holding Control: the host sees K, so its own search shortcut keeps working.
    await input(page).press('Control+KeyK');
    expect(await keys()).toBeGreaterThan(0);
    await input(page).evaluate((el) => {
      const enter = (init: KeyboardEventInit & { keyCode?: number }) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
        );
      enter({ isComposing: true });
      enter({ keyCode: 229 });
    });
    expect(calls('ask')).toHaveLength(0);
    expect(await input(page).inputValue()).toBe('hi/\n');
  });

  it('manages focus: into the field, out with Escape, back to the launcher', async () => {
    const page = await visit('/en/pricing');
    await launcher(page).focus();
    await page.keyboard.press('Enter');
    const focused = () =>
      page.evaluate(
        () =>
          document.activeElement?.shadowRoot?.activeElement?.className ||
          document.activeElement?.shadowRoot?.activeElement?.tagName,
      );
    await expect.poll(focused).toBe('TEXTAREA');
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('launch');
  });

  it('gives the keyboard back to the button of the page that has opened it', async () => {
    const page = await visit('/en/pricing?inline=1');
    await page.evaluate(() => {
      const open = document.createElement('button');
      open.id = 'help';
      open.textContent = 'Help';
      open.onclick = () => (window as unknown as TestWindow).Popbell.push(['open']);
      document.querySelector('h1')!.append(open);
    });
    await page.locator('#help').press('Enter');
    await input(page).waitFor();
    await expect.poll(() => focused(page)).toBe('Ask about this page or site');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('help');

    // An ask box cannot take it back as a whole.
    await page.locator('[data-popbell-ask] input').fill('What does it cost?');
    await page.keyboard.press('Enter');
    await finished(page);
    await page.keyboard.press('Escape');
    await expect.poll(() => focused(page)).toBe('Ask a question');
  });

  it('can be read with the keyboard alone, also when nothing in it is a button', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.keyboard.press('Shift+Tab');
    for (let i = 0; i < 12 && (await focused(page)) !== 'Questions and answers'; i++)
      await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toBe('Questions and answers');
  });

  it('runs each part of an answer the way of its language', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'هل يمكنني تغيير الخطة مع الشحن؟ شحن');
    await finished(page);
    const directions = (selector: string) =>
      page.locator(selector).evaluateAll((els) => els.map((el) => getComputedStyle(el).direction));
    expect(await directions('.q, .md > *')).toEqual(['rtl', 'rtl', 'rtl', 'ltr']);
    expect(await directions('.md li')).toEqual(['rtl', 'rtl']);
  });

  // WebKit has no forced colours.
  it.skipIf(BROWSER === 'webkit')('shows where the keyboard is in the colours of the visitor', async () => {
    await newContext({ forcedColors: 'active' });
    const page = await visit('/en/pricing');
    await openPanel(page);
    const { style, color } = await page.locator('.box').evaluate((el) => {
      const { outlineStyle, outlineColor } = getComputedStyle(el);
      return { style: outlineStyle, color: outlineColor };
    });
    expect(style).toBe('solid');
    expect(color).not.toBe('rgba(0, 0, 0, 0)');
  });

  it('keeps the keyboard when the button that was used is gone', async () => {
    harness.pace = 20;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'long explanation please');
    await page.locator('.md li').first().waitFor();
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('Stop');
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('Ask about this page or site');

    harness.pace = 1;
    await page.route('**/v1/ask', (route) => route.abort());
    await ask(page, 'Can I change plans later?');
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    await page.unroute('**/v1/ask');
    await retry.press('Enter');
    await expect.poll(() => focused(page)).toBe('Ask about this page or site');
    await page.getByRole('button', { name: 'Not helpful' }).press('Enter');
    await page.getByRole('button', { name: 'Out of date' }).press('Enter');
    await expect.poll(() => focused(page)).toBe('Not helpful');

    await page.getByRole('button', { name: 'More options' }).press('Enter');
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('Tab');
    await expect.poll(() => page.locator('.menu').isVisible()).toBe(false);
  });

  it('closes the card of a source with the first Escape, the window with the second', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await finished(page);
    const card = page.locator('.pop');
    for (let i = 0; i < 12 && !(await card.isVisible()); i++) await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toMatch(/^Source 2/);
    await page.keyboard.press('Escape');
    expect(await card.isVisible()).toBe(false);
    expect(await focused(page)).toMatch(/^Source 2/);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.panel').isVisible()).toBe(false);
  });

  it('announces what is going on and finished answers, but not every piece', async () => {
    harness.pace = 10;
    harness.staff.online = true;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await page.locator('.md').first().waitFor();
    const said = page.locator('.panel .sr[role=status]');
    // Between the question and the answer there can be many seconds.
    expect(await said.innerText()).toBe('Sending your question');
    await finished(page);
    await expect.poll(() => said.innerText()).toContain('Yes, you can switch at any time.');
    // Nothing is said from inside a window that is closed.
    await page.getByRole('button', { name: 'Close' }).click();
    harness.staff.join('Li');
    await page.locator('.popbell > .sr', { hasText: 'Li joined the conversation' }).waitFor();
  });

  it('keeps an unsent draft across pages', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await input(page).fill('half a thought');
    await page.goto(`${harness.site}/en/docs/refunds`);
    await expect.poll(() => input(page).inputValue()).toBe('half a thought');
  });

  it('follows the theme of the page, not of the system', async () => {
    await newContext({ colorScheme: 'dark' });
    const light = await visit('/en/pricing');
    await launcher(light).waitFor();
    expect(await light.locator('.popbell').getAttribute('data-theme')).toBe('light');
    const dark = await visit('/dark/pricing');
    await launcher(dark).waitFor();
    expect(await dark.locator('.popbell').getAttribute('data-theme')).toBe('dark');
  });
});

// Playwright emulates phones in Chrome and WebKit only, and sends real touch input in Chrome only.
describe.skipIf(BROWSER === 'firefox')('phone', () => {
  it.skipIf(BROWSER !== 'chrome')('does not scroll the page behind the panel', async () => {
    await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await visit('/en/pricing');
    const cdp = await context.newCDPSession(page);
    const swipe = async () => {
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] });
      await touch('touchStart', 600);
      for (let y = 580; y >= 260; y -= 20) await touch('touchMove', y);
      await touch('touchEnd');
      await page.waitForTimeout(200);
      return page.evaluate(() => scrollY);
    };
    await launcher(page).tap();
    await page.waitForTimeout(400);
    expect(await swipe()).toBe(0);
    await page.getByRole('button', { name: 'Close' }).tap();
    await page.locator('.panel').waitFor({ state: 'hidden' });
    expect(await swipe()).toBeGreaterThan(100);
  });

  it('leaves the ask box of the page free until it is out of sight or there is a conversation', async () => {
    await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await visit('/en/pricing?inline');
    const box = page.locator('[data-popbell-ask] input');
    await box.waitFor();
    // Longer than it takes until the launcher offers a question.
    await page.waitForTimeout(3000);
    expect(await launcher(page).isVisible()).toBe(false);
    expect(await page.locator('.tip').count()).toBe(0);

    await page.evaluate(() => {
      document.body.style.minHeight = '3000px';
      scrollTo(0, 1500);
    });
    await launcher(page).waitFor();
    await page.locator('.tip').waitFor();
    await page.evaluate(() => scrollTo(0, 0));
    await launcher(page).waitFor({ state: 'hidden' });
    expect(await page.locator('.tip').count()).toBe(0);

    await box.fill('What does it cost?');
    await box.press('Enter');
    await finished(page);
    await page.getByRole('button', { name: 'Close' }).tap();
    await launcher(page).waitFor();
  });

  it('fills the screen, does not open the keyboard by itself and keeps the page still', async () => {
    await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await visit('/en/pricing');
    await launcher(page).tap();
    await page.waitForTimeout(400);
    expect(await page.locator('.panel').boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    const active = () => page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.tagName);
    expect(await active()).toBe('SECTION');
    // Nor on the way back from the contact form.
    await page.getByRole('button', { name: 'More options' }).tap();
    await page.getByRole('menuitem', { name: 'Leave a message' }).tap();
    expect(await active()).toBe('INPUT');
    await page.getByRole('button', { name: 'Back to the conversation' }).tap();
    expect(await active()).toBe('SECTION');
    await page.locator('.row').first().tap();
    await finished(page);
    await page.locator('.cite').first().tap();
    await page.locator('.pop').waitFor();
    await page.locator('.pop button').tap();
    await page.locator('.panel').waitFor({ state: 'hidden' });
    expect(await page.evaluate(() => CSS.highlights.has('popbell-passage'))).toBe(true);
  });

  describe('with its keyboard', () => {
    /** Chrome cannot show one here, so this does what one does to the window. */
    const keyboard = (page: Page, height: number) =>
      page.evaluate((value) => {
        Object.defineProperty(visualViewport, 'height', { value, configurable: true });
        visualViewport!.dispatchEvent(new Event('resize'));
      }, height);
    const bottom = async (page: Page, selector: string) => {
      const { y, height } = (await page.locator(selector).last().boundingBox())!;
      return y + height;
    };
    const phone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

    it('keeps the question and every other field in sight', async () => {
      await newContext(phone);
      const page = await visit('/en/pricing');
      await launcher(page).tap();
      await input(page).tap();
      await keyboard(page, 480);
      expect(await bottom(page, '.fine')).toBeLessThanOrEqual(480);
      await keyboard(page, 844);

      // Following the answer must not take the field away again.
      await ask(page, 'What is the price for 20 people?');
      await finished(page);
      await page.locator('.lead input').tap();
      await keyboard(page, 480);
      await page.waitForTimeout(600);
      expect(await bottom(page, '.lead input')).toBeLessThan(await bottom(page, '.list'));
      await keyboard(page, 844);

      await page.getByRole('button', { name: 'More options' }).tap();
      await page.getByRole('menuitem', { name: 'Leave a message' }).tap();
      await page.getByLabel('Name').tap();
      await keyboard(page, 430);
      expect(await bottom(page, 'input[name=name]')).toBeLessThan(430);
    });

    it('fits on a phone whose page is zoomed', async () => {
      await newContext(phone);
      const page = await visit('/html-zoomed/pricing');
      await launcher(page).tap();
      await expect.poll(() => bottom(page, '.panel')).toBeCloseTo(844, 0);
    });
  });

  it.skipIf(BROWSER !== 'chrome')('scrolls what is under the finger, and never the page', async () => {
    await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await visit('/en/pricing');
    await launcher(page).tap();
    await ask(page, 'What is the part number?');
    await finished(page);
    await page.waitForTimeout(400);
    const cdp = await context.newCDPSession(page);
    const swipe = async (selector: string, dx: number, dy: number) => {
      const box = (await page.locator(selector).first().boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: at === undefined ? [] : [{ x: x + dx * at, y: y + dy * at }],
        });
      await touch('touchStart', 0);
      for (let i = 1; i <= 10; i++) await touch('touchMove', i / 10);
      await touch('touchEnd');
      await page.waitForTimeout(250);
      return page.evaluate(() => scrollY);
    };
    for (const part of ['.box textarea', '.fine', '.head', '.tw'])
      expect(await swipe(part, 0, -200), part).toBe(0);
    // The answer is short, so only the table can move.
    expect(await page.locator('.list').evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await swipe('.tw', -150, 0);
    expect(await page.locator('.tw').evaluate((el) => el.scrollLeft)).toBeGreaterThan(30);
    await page.getByRole('button', { name: 'More options' }).tap();
    await page.getByRole('menuitem', { name: 'New conversation' }).tap();
    expect(await swipe('.sheet', 0, -200)).toBe(0);
  });

  it('has room for wide things and large text on a narrow screen', async () => {
    await newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
    const page = await visit('/en/pricing');
    await launcher(page).tap();
    await ask(page, 'What is the part number?');
    await finished(page);
    /** Parts that reach over the edge and cannot be scrolled to. */
    const cut = () =>
      page.locator('.panel').evaluate((panel) => {
        const { left, right } = panel.getBoundingClientRect();
        return Array.from(panel.querySelectorAll('*'))
          .filter((el) => {
            const box = el.getBoundingClientRect();
            return box.width && (box.left < left - 1 || box.right > right + 1) && !el.closest('.tw,pre,.sr');
          })
          .map((el) => el.outerHTML.slice(0, 80));
      });
    expect(await cut()).toEqual([]);
    // As the text size of a phone does it: letters and the height of lines, nothing else.
    await page.locator('.panel').evaluate((panel) => {
      const all = Array.from(panel.querySelectorAll<HTMLElement>('*'), (el) => {
        const { fontSize, lineHeight } = getComputedStyle(el);
        return { el, size: Number.parseFloat(fontSize) * 2, line: Number.parseFloat(lineHeight) * 2 };
      });
      for (const { el, size, line } of all) {
        el.style.fontSize = `${size}px`;
        el.style.lineHeight = `${line}px`;
      }
    });
    expect(await cut()).toEqual([]);
    const field = await input(page).evaluate(
      (el) => el.clientHeight - Number.parseFloat(getComputedStyle(el).lineHeight),
    );
    expect(field).toBeGreaterThanOrEqual(24);
  });

  it.skipIf(BROWSER !== 'chrome')('goes back step by step with the Back button of Android', async () => {
    await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await visit('/en/pricing');
    // On a computer, Chrome takes Escape for it. Outside of the window nothing else listens to that key.
    const back = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press('Escape');
    };
    await launcher(page).tap();
    await page.getByRole('button', { name: 'More options' }).tap();
    await page.getByRole('menuitem', { name: 'Leave a message' }).tap();
    await back();
    await page.locator('.view').waitFor({ state: 'detached' });
    expect(await page.locator('.panel').isVisible()).toBe(true);
    await back();
    await page.locator('.panel').waitFor({ state: 'hidden' });
  });

  it('is a dialog of its own only as long as it covers the page', async () => {
    await newContext({ viewport: { width: 390, height: 844 } });
    const page = await visit('/en/pricing');
    await openPanel(page);
    const isModal = () => page.locator('.panel').getAttribute('aria-modal');
    expect(await isModal()).toBe('true');
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect.poll(isModal).toBe('false');
  });
});
