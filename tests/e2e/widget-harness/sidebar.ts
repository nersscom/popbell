import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, expect } from 'vitest';
import { launchBrowser } from '../browser.ts';
import { type Harness, startHarness } from './server.ts';

export const WIDE = { width: 1440, height: 900 };

/** For the tests of the sidebar. Importing this starts a server and a browser. */
export let harness: Harness;
let browser: Browser;

beforeAll(async () => {
  harness = await startHarness();
  harness.pace = 3;
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
  await harness?.close();
});

export const layout = (name: string) => `/layout/${encodeURIComponent(name)}`;

/** The tests run side by side, so each has a visitor of its own. */
export async function visitor(
  path: string,
  run: (page: Page) => Promise<void>,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<void> {
  const context = await browser.newContext({ viewport: WIDE, ...options });
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
  });
  const problems: string[] = [];
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => /Popbell/.test(message.text()) && problems.push(message.text()));
  try {
    await page.goto(harness.site + path);
    await page.locator('.launch').waitFor();
    await run(page);
    expect(problems).toEqual([]);
  } finally {
    await context.close();
  }
}

export async function choose(page: Page, name: 'Small window' | 'Large window' | 'Sidebar'): Promise<void> {
  if (!(await page.locator('.panel').isVisible())) await page.locator('.launch').click();
  // The size button leads to the other window, and from the sidebar back to the small one.
  const button = page.getByRole('button', { name, exact: true });
  if (name === 'Sidebar') {
    if ((await button.getAttribute('aria-pressed')) === 'false') await button.click();
  } else {
    if (name === 'Large window' && !(await button.isVisible()))
      await page.getByRole('button', { name: 'Small window' }).click();
    if (await button.isVisible()) await button.click();
  }
  await still(page);
}

/** The panel has arrived where it belongs. */
export const still = (page: Page) =>
  page
    .locator('.panel')
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));

export const place = (page: Page, selector = '#t') =>
  page.locator(selector).evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return [Math.round(left), Math.round(right)] as const;
  });

export const panel = async (page: Page) => (await page.locator('.panel').boundingBox())!;

/** Everything about the page that the sidebar may touch. */
export const traces = (page: Page) =>
  page.evaluate(() => {
    const all = [document.documentElement, ...Array.from(document.querySelectorAll('body, body *'))];
    return all
      .filter((el) => !el.shadowRoot)
      .map((el) => {
        const { left, right } = el.getBoundingClientRect();
        return [el.tagName, left, right, el.getAttribute('style'), el.getAttributeNames().join()].join('|');
      });
  });
