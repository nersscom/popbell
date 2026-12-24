import type { Browser, BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BootResponse } from '../../../src/shared/api.ts';
import { launchBrowser } from '../browser.ts';
import { type Harness, startHarness } from './server.ts';

let harness: Harness;
let browser: Browser;
let context: BrowserContext;
let problems: string[];

const FRENCH: Pick<BootResponse, 'words' | 'languages'> = {
  words: {
    lang: 'fr',
    dir: 'ltr',
    texts: {
      open: 'Poser une question',
      greeting: 'Que souhaitez-vous savoir ?',
      send: 'Envoyer',
      menu: 'Options',
      language: 'Langue',
      translated: 'Traduction automatique',
      showOriginal: 'Voir l’original',
      moreSources: { one: '{n} autre', other: '{n} autres' },
    },
  },
};
const CHOICE = [
  { code: 'zh-Hans', name: '简体中文' },
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
];
const addOn = (tag: string) => ({ ...(tag.startsWith('fr') && FRENCH), languages: CHOICE });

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
  harness.pace = 1;
  harness.words = () => ({});
  harness.reply = {};
  harness.handoff = {};
  harness.staff.online = false;
  problems = [];
  await newContext();
});
afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});

async function newContext(options: Parameters<Browser['newContext']>[0] = {}) {
  await context?.close();
  context = await browser.newContext({ viewport: { width: 1200, height: 800 }, ...options });
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: 'open' });
    };
  });
}

async function visit(path: string): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(harness.site + path);
  return page;
}
const lastCall = (path: string) => harness.calls.filter((call) => call.path === path).pop()?.body;
const input = (page: Page) => page.locator('.panel textarea');
async function openPanel(page: Page, name = 'Ask a question') {
  await page.getByRole('button', { name }).click();
  await input(page).waitFor();
}
async function ask(page: Page, text: string, answers = 1) {
  await input(page).fill(text);
  await input(page).press('Enter');
  await page
    .locator('.a .acts')
    .nth(answers - 1)
    .waitFor();
}
/** What a screen reader has been told. */
const announced = async (page: Page) => (await page.locator('.sr[role=status]').allInnerTexts()).join('\n');
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.textContent ?? '');

describe('words from the server', () => {
  it('are there from the first moment the window is seen', async () => {
    harness.words = addOn;
    await context.addInitScript(() => {
      // Every text that the widget ever puts on the screen.
      const seen: string[] = [];
      Object.assign(window, { seen });
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) {
        const root = attach.call(this, init);
        const look = () => seen.push((root as unknown as HTMLElement).innerHTML);
        new MutationObserver(look).observe(root, { childList: true, subtree: true, characterData: true });
        return root;
      };
    });
    const page = await visit('/en/pricing?lang=fr');
    await openPanel(page, 'Poser une question');
    await page.getByText('Que souhaitez-vous savoir ?').waitFor();
    const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen.join());
    expect(seen).toContain('Poser une question');
    expect(seen).not.toContain('Ask a question');
    expect(await page.locator('.popbell').getAttribute('lang')).toBe('fr');
    // What the server has no word for is English.
    expect(await page.getByRole('button', { name: 'Close' }).count()).toBe(1);
    expect(lastCall('boot')?.lang).toBe('fr');
  });

  it('are shown again on the next page before the server has answered', async () => {
    harness.words = addOn;
    const page = await visit('/en/pricing?lang=fr');
    await openPanel(page, 'Poser une question');
    await ask(page, 'Can I change plans later?');
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/v1/boot', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${harness.site}/en/docs/refunds?lang=fr`);
    await page.getByRole('button', { name: 'Envoyer' }).waitFor({ timeout: 3000 });
    release();
  });

  it('are asked for with the language of the page, then that of the browser', async () => {
    await visit('/zh/pricing');
    await expect.poll(() => lastCall('boot')?.lang).toBe('zh-CN');
    // A page that says nothing about itself.
    await context.addInitScript(() =>
      Object.defineProperty(HTMLElement.prototype, 'lang', { get: () => '', set() {} }),
    );
    await visit('/zh/pricing');
    await expect.poll(() => lastCall('boot')?.lang).toBe('en-US');
  });
});

describe('the language menu', () => {
  it('is not there without languages', async () => {
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    await page.getByRole('button', { name: 'More options' }).click();
    expect(await page.getByRole('menuitem', { name: 'Language' }).count()).toBe(0);
  });

  it('works with the keyboard, changes the window, and is remembered', async () => {
    harness.words = addOn;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I change plans later?');
    expect(lastCall('ask')).toMatchObject({ lang: 'en', chosen: false });

    await page.getByRole('button', { name: 'More options' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('New conversation');
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => focused(page)).toBe('Language');
    await page.keyboard.press('Enter');
    await expect.poll(() => focused(page)).toBe('English');
    const items = page.getByRole('menuitemradio');
    expect(await items.allInnerTexts()).toEqual(['简体中文', 'English', 'Français']);
    expect(await items.evaluateAll((all) => all.map((x) => [x.getAttribute('lang'), x.ariaChecked]))).toEqual(
      [
        ['zh-Hans', 'false'],
        ['en', 'true'],
        ['fr', 'false'],
      ],
    );
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');

    await page.getByRole('button', { name: 'Envoyer' }).waitFor();
    // The conversation is still there, and the keyboard is in the field.
    expect(await page.locator('.q').count()).toBe(1);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.tagName))
      .toBe('TEXTAREA');
    await ask(page, 'Et le remboursement ?', 2);
    expect(lastCall('ask')).toMatchObject({ lang: 'fr', chosen: true });

    await page.goto(`${harness.site}/en/docs/refunds`);
    await page.getByRole('button', { name: 'Envoyer' }).waitFor();
    expect(lastCall('boot')?.lang).toBe('fr');
    // Another tab of the same visitor.
    const other = await visit('/en/pricing');
    await other.getByRole('button', { name: 'Poser une question' }).waitFor();
  });

  it('stays as it was when the server cannot be reached', async () => {
    harness.words = addOn;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.route('**/v1/boot', (route) => route.abort());
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'Language' }).click();
    await page.getByRole('menuitemradio', { name: 'Français' }).click();
    await page.getByText('Something went wrong on our side.').waitFor();
    expect(await page.getByRole('button', { name: 'Send', exact: true }).count()).toBe(1);
  });

  it('is not offered where the website has set the language', async () => {
    harness.words = addOn;
    const page = await visit('/en/pricing?lang=fr');
    await openPanel(page, 'Poser une question');
    await ask(page, 'Can I change plans later?');
    expect(lastCall('ask')).toMatchObject({ lang: 'fr', chosen: false });
    await page.getByRole('button', { name: 'Options' }).click();
    expect(await page.getByRole('menuitem', { name: 'Langue' }).count()).toBe(0);
  });

  it('also changes the ask box of the page', async () => {
    harness.words = (tag) => {
      const own = addOn(tag);
      return own.words
        ? { ...own, words: { ...own.words, texts: { ...own.words.texts, askButton: 'Demander' } } }
        : own;
    };
    const page = await visit('/en/pricing?inline&hidden');
    await page.getByRole('button', { name: 'Ask', exact: true }).waitFor();
    await page.locator('.inline input').first().click();
    await page.keyboard.type('Can I change plans later?');
    await page.keyboard.press('Enter');
    await page.locator('.a .acts').waitFor();
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'Language' }).click();
    await page.getByRole('menuitemradio', { name: 'Français' }).click();
    await page.getByRole('button', { name: 'Demander' }).waitFor();
    expect(await page.locator('.inline input').count()).toBe(1);
  });
});

describe('translations', () => {
  it('say so, lead to the original and back, and are copied as they are shown', async () => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    harness.reply = {
      text: 'Annual plans can be returned within 30 days.',
      mode: 'faq',
      lang: 'en',
      translation: { lang: 'zh-Hans', text: '年付方案 30 天内可以退款。', state: 'ok' },
    };
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I return it?');
    const answer = page.locator('.a');
    const md = answer.locator('.md');
    const copied = async () => {
      await answer.getByRole('button', { name: 'Copy answer' }).click();
      return page.evaluate(() => navigator.clipboard.readText());
    };
    expect(await answer.locator('.orig').innerText()).toBe('Translated automatically · Show original');
    expect(await md.getAttribute('lang')).toBe('en');
    expect(await page.locator('.fine').innerText()).toContain('Written by AI and translated automatically.');
    expect(await copied()).toBe('Annual plans can be returned within 30 days.');

    await answer.getByRole('button', { name: 'Show original' }).press('Enter');
    expect(await md.innerText()).toBe('年付方案 30 天内可以退款。');
    expect(await md.getAttribute('lang')).toBe('zh-Hans');
    expect(await announced(page)).toContain('年付方案 30 天内可以退款。');
    expect(await copied()).toBe('年付方案 30 天内可以退款。');
    await answer.getByRole('button', { name: 'Show translation' }).press('Enter');
    expect(await md.innerText()).toBe('Annual plans can be returned within 30 days.');
  });

  it('say so when there is none', async () => {
    harness.reply = {
      text: '年付方案 30 天内可以退款。',
      mode: 'faq',
      lang: 'zh-Hans',
      translation: { lang: 'en', text: '', state: 'failed' },
    };
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'Can I return it?');
    expect(await page.locator('.orig').innerText()).toBe(
      'This could not be translated, so it is shown in the original.',
    );
    expect(await page.locator('.fine').innerText()).toContain('Written by AI, can be wrong');
  });

  it('of a person can come after the message', async () => {
    harness.handoff = { enabled: true, live: true };
    harness.staff.online = true;
    const page = await visit('/en/pricing');
    await openPanel(page);
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'Talk to a person' }).click();
    await expect.poll(() => harness.staff.connections()).toBe(1);
    harness.staff.join('Lin');
    const said = harness.staff.say('你好，请讲。');
    const message = page.locator('.p', { hasText: 'Lin' });
    await message.getByText('你好，请讲。').waitFor();
    expect(await message.locator('.p-t').getAttribute('lang')).toBe('zh');
    expect(await message.locator('.orig').isVisible()).toBe(false);

    harness.staff.translate(said, { lang: 'en', text: 'Hello, go ahead.' });
    await message.getByText('Hello, go ahead.').waitFor();
    expect(await message.getByText('你好，请讲。').count()).toBe(0);
    expect(await message.locator('.p-t').getAttribute('lang')).toBe('en');
    expect(await announced(page)).toContain('Hello, go ahead.');
    await message.getByRole('button', { name: 'Show original' }).click();
    await message.getByText('你好，请讲。').waitFor();
    expect(await page.locator('.p', { hasText: 'Lin' }).count()).toBe(1);
  });

  it('keep numbers, code and links in order in a language that is written from the right', async () => {
    harness.reply = {
      text: 'اتصل بنا على +1 (555) 010-7788 أو اكتب `npm run build` في [الدليل](/en/docs/refunds).',
      lang: 'ar',
    };
    const page = await visit('/en/pricing');
    await openPanel(page);
    await ask(page, 'كيف أتصل بكم؟');
    const md = page.locator('.a .md');
    expect(await md.locator('bdi').allInnerTexts()).toEqual(['+1 (555) 010-7788']);
    expect(await md.locator('bdi').evaluate((el) => getComputedStyle(el).direction)).toBe('ltr');
    expect(await md.locator('p').evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
    expect(await md.locator('code').evaluate((el) => getComputedStyle(el).unicodeBidi)).toBe('isolate');
    expect(
      await page
        .locator('.q')
        .first()
        .evaluate((el) => getComputedStyle(el).direction),
    ).toBe('rtl');
    // The window itself stays as it is.
    expect(await page.locator('.panel').evaluate((el) => getComputedStyle(el).direction)).toBe('ltr');
  });
});
