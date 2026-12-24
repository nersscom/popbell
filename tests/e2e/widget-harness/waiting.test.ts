/** What a visitor sees and hears while nothing comes: before the first word, in the middle of a text, on the way to staff. */
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { launchBrowser } from '../browser.ts';
import { type Harness, startHarness } from './server.ts';

const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };

let harness: Harness;
let browser: Browser;
let context: BrowserContext;
let problems: string[];
let releases: (() => void)[];

beforeAll(async () => {
  harness = await startHarness();
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
  await harness?.close();
});
beforeEach(() => {
  Object.assign(harness, { pace: 0, hold: {}, handoff: {}, down: false });
  harness.staff.online = false;
  harness.calls.length = 0;
  problems = [];
  releases = [];
});
afterEach(async () => {
  for (const release of releases) release();
  await context?.close();
  expect(problems).toEqual([]);
});

/** Holds the server back at one point. Returns what lets it go on. */
function hold(at: keyof Harness['hold']): () => void {
  let release = () => {};
  harness.hold[at] = new Promise((resolve) => {
    release = resolve;
  });
  releases.push(release);
  return release;
}

/** `clock`: the time of the page goes on only when the test says so, but for the real seconds that pass. */
async function open(path = '/en/pricing', { clock = false, ...options }: Options = {}): Promise<Page> {
  context = await browser.newContext({ ...DESKTOP, ...options });
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
  });
  if (clock) await context.clock.install();
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(harness.site + path);
  return page;
}
type Options = BrowserContextOptions & { clock?: boolean };

const field = (page: Page) => page.locator('.panel textarea');
const status = (page: Page) => page.locator('.status:visible');
const dots = (page: Page) => page.locator('.status .dots:visible');
const said = (page: Page) => page.locator('.panel .sr[role=status]');

async function ask(page: Page, text = 'Can I change plans later?') {
  if (!(await field(page).isVisible()))
    await page.getByRole('button', { name: /Ask a question|提问/ }).click();
  await field(page).fill(text);
  await field(page).press('Enter');
}

/** How many animations of these elements are running. */
const moving = (page: Page, selector: string) =>
  page
    .locator(selector)
    .evaluateAll(
      (els) =>
        els
          .flatMap((el) => el.getAnimations({ subtree: true }))
          .filter((animation) => animation.playState === 'running').length,
    );

describe('before the first word', () => {
  it('shows a moving sign in the frame after the question, before the server has said anything', async () => {
    const release = hold('ask');
    const page = await open();
    await page.getByRole('button', { name: 'Ask a question' }).click();
    await field(page).fill('Can I change plans later?');
    const text = await field(page).evaluate(async (input) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      await new Promise(requestAnimationFrame);
      const el = (input.getRootNode() as ShadowRoot).querySelector<HTMLElement>('.status:not([hidden])');
      return el?.getClientRects().length ? el.textContent : null;
    });
    expect(text).toBe('Sending your question');
    expect(await dots(page).count()).toBe(1);
    expect(await moving(page, '.status .dots')).toBe(3);
    release();
    await page.locator('.acts').waitFor();
    expect(await status(page).count()).toBe(0);
  });

  it('says what the server is doing', async () => {
    const [ask1, sources, text] = [hold('ask'), hold('sources'), hold('text')];
    const page = await open('/zh/pricing');
    await ask(page, '以后能换方案吗？');
    expect(await status(page).innerText()).toBe('正在发送问题');
    ask1();
    await expect.poll(() => status(page).innerText()).toBe('正在查找本站内容');
    sources();
    await expect.poll(() => status(page).innerText()).toBe('正在思考怎么回答');
    text();
    await page.locator('.acts').waitFor();
    expect(await status(page).count()).toBe(0);
  });

  it('says after a while that it takes long, then what else can be done, and reads each text out once', async () => {
    harness.handoff = { enabled: true };
    const release = hold('text');
    const page = await open('/en/pricing', { clock: true });
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    await page.clock.runFor(2000);
    expect(await said(page).innerText()).toMatch(/^Sending your question\s+Thinking about the answer$/);
    await page.clock.runFor(7000);
    expect(await status(page).innerText()).toBe('This is taking longer than usual.');
    await page.clock.runFor(2000);
    expect(await said(page).innerText()).toBe('This is taking longer than usual.');
    await page.clock.runFor(8000);
    expect(await said(page).innerText()).toBe('');
    await page.clock.runFor(3000);
    const words = 'Still working on the answer. You can wait, stop, or leave a message.';
    expect(await status(page).innerText()).toContain(words);
    expect(await said(page).innerText()).toBe(words);
    expect(await dots(page).count()).toBe(1);

    // The form does not end the answer.
    await status(page).getByRole('button', { name: 'Leave a message' }).click();
    await page.locator('.form').waitFor();
    release();
    await page.clock.runFor(3000);
    await expect.poll(() => page.locator('.acts').count()).toBe(1);
    expect(await status(page).count()).toBe(0);
  });

  it('offers no message where the site takes none', async () => {
    harness.handoff = { enabled: false };
    hold('text');
    const page = await open('/en/pricing', { clock: true });
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    await page.clock.runFor(21_000);
    expect(await status(page).innerText()).toBe(
      'Still working on the answer. You can wait, or stop and ask in other words.',
    );
    expect(await status(page).getByRole('button').count()).toBe(0);
  });

  it('goes when the visitor stops the answer, and the next question starts anew', async () => {
    hold('text');
    const page = await open('/en/pricing', { clock: true });
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    await page.clock.runFor(9000);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByText('Stopped').waitFor();
    expect(await status(page).count()).toBe(0);
    await page.clock.runFor(12_000);
    expect(await status(page).count()).toBe(0);
    expect(await said(page).innerText()).not.toContain('Still working');
    await ask(page, 'Can I get a refund?');
    expect(await status(page).innerText()).toBe('Sending your question');
  });

  it('goes when the answer fails', async () => {
    const release = hold('sources');
    const page = await open();
    await ask(page, 'upstream');
    await dots(page).waitFor();
    release();
    await page.locator('.fail').waitFor();
    expect(await status(page).count()).toBe(0);
  });

  it('says that the connection is lost, and not that the answer is being written', async () => {
    hold('text');
    const page = await open('/en/pricing', { clock: true });
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    await page.clock.runFor(21_000);
    harness.down = true;
    harness.cut();
    await expect
      .poll(async () => {
        await page.clock.runFor(200);
        return status(page).innerText();
      })
      .toBe('Connection lost, trying again');
    harness.down = false;
    await expect
      .poll(async () => {
        await page.clock.runFor(500);
        return status(page).innerText();
      })
      .toContain('Still working on the answer.');
  });

  it('does not count or speak while the window is closed, and is right when it opens again', async () => {
    hold('text');
    const page = await open('/en/pricing', { clock: true });
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => page.locator('.panel').isVisible()).toBe(false);
    await page.clock.runFor(10_000);
    expect(await page.locator('.popbell .sr[role=status]').allInnerTexts()).toEqual(['', '']);
    await page.getByRole('button', { name: 'Ask a question' }).click();
    expect(await status(page).innerText()).toBe('This is taking longer than usual.');
  });

  it('goes on after a change of page without a claim about what the server does', async () => {
    const release = hold('text');
    const page = await open();
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    await page.goto(`${harness.site}/en/docs/refunds`);
    await expect.poll(() => status(page).innerText()).toBe('Working on the answer');
    release();
    await page.locator('.acts').waitFor();
  });

  it('gives way to the text without a jump', async () => {
    const release = hold('text');
    const middle = hold('middle');
    const page = await open();
    await ask(page);
    await expect.poll(() => status(page).innerText()).toBe('Thinking about the answer');
    const line = (await status(page).boundingBox())!;
    release();
    await page.locator('.md:visible').waitFor();
    const text = (await page.locator('.md').boundingBox())!;
    expect(Math.abs(text.y - line.y)).toBeLessThan(1);
    expect(text.height).toBeGreaterThanOrEqual(line.height - 1);
    middle();
  });
});

describe('in the middle of a text', () => {
  const stalled = (page: Page) => page.locator('.md.stalled');

  it('shows that the answer goes on, until more of it comes', async () => {
    const release = hold('middle');
    const page = await open();
    await ask(page);
    await page.locator('.md:visible').waitFor();
    expect(await stalled(page).count()).toBe(0);
    await stalled(page).waitFor();
    expect(await moving(page, '.md')).toBe(1);
    expect(await status(page).count()).toBe(0);
    await expect.poll(() => said(page).innerText()).toContain('The answer is still being written');
    const before = (await page.locator('.md').boundingBox())!.height;
    release();
    await page.locator('.acts').waitFor();
    expect(await stalled(page).count()).toBe(0);
    expect((await page.locator('.md').boundingBox())!.height).toBeGreaterThanOrEqual(before);
  });

  it('ends with the answer when the visitor stops it', async () => {
    hold('middle');
    const page = await open();
    await ask(page);
    await stalled(page).waitFor();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByText('Stopped').waitFor();
    expect(await stalled(page).count()).toBe(0);
  });
});

describe('for people who see or use the page in their own way', () => {
  it('breathes instead of moving where less motion is wanted', async () => {
    hold('text');
    const page = await open('/en/pricing', { reducedMotion: 'reduce' });
    await ask(page);
    await dots(page).waitFor();
    const names = await page
      .locator('.status .dots i')
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName));
    expect(names).toEqual(['breathe', 'breathe', 'breathe']);
    expect(await moving(page, '.status .dots')).toBe(3);
  });

  it('can be seen in forced colours', async () => {
    hold('text');
    const page = await open('/en/pricing', { forcedColors: 'active' });
    await ask(page);
    await dots(page).waitFor();
    const [dot, back] = await page
      .locator('.status .dots i')
      .first()
      .evaluate((el) => {
        const root = (el.getRootNode() as ShadowRoot).querySelector('.panel')!;
        return [getComputedStyle(el).backgroundColor, getComputedStyle(root).backgroundColor];
      });
    expect(dot).not.toBe(back);
  });
});

describe('around the window', () => {
  it('shows the sign in the ask box of the page as well', async () => {
    const release = hold('text');
    const page = await open('/en/pricing?inline=1');
    const box = page.locator('[data-popbell-ask] .box').first();
    await box.locator('input').fill('Can I change plans later?');
    await box.locator('input').press('Enter');
    await box.locator('.go .dots').waitFor();
    expect(await moving(page, '[data-popbell-ask] .go')).toBe(3);
    await dots(page).waitFor();
    release();
    await box.locator('.go svg').waitFor();
    expect(await box.locator('.dots').count()).toBe(0);
  });

  it('shows that a message to a person is on its way, when that takes a while', async () => {
    harness.staff.online = true;
    const page = await open();
    await ask(page, 'Do you deliver to Mars?');
    await page.locator('.a').getByRole('button', { name: 'Talk to a person' }).click();
    await page.getByRole('button', { name: 'Cancel' }).waitFor();
    expect(await moving(page, '.strip .dots')).toBe(3);
    harness.staff.join('Li');
    await expect.poll(() => page.locator('.strip').innerText()).toContain('Li is talking with you');
    expect(await page.locator('.strip .dots:visible').count()).toBe(0);
    const release = hold('say');
    await ask(page, 'By Friday?');
    const message = page.locator('.q', { hasText: 'By Friday?' });
    await message.waitFor();
    expect(await message.locator('.dots:visible').count()).toBe(0);
    await message.locator('.dots:visible').waitFor();
    expect(await said(page).innerText()).toContain('Sending your message');
    const before = await message.boundingBox();
    release();
    await expect.poll(() => message.locator('.dots:visible').count()).toBe(0);
    expect(await message.boundingBox()).toEqual(before);
  });
});
