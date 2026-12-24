import { setTimeout as wait } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { choose, harness, layout, panel, place, still, traces, visitor, WIDE } from './sidebar.ts';

/** What a visitor would hit there: the element itself, not the panel on top of it. */
const reachable = (page: Page, selector = '#t') =>
  page.locator(selector).evaluate((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return (
      document.elementFromPoint(
        (left + right) / 2,
        (Math.max(0, top) + Math.min(innerHeight, bottom)) / 2,
      ) === el
    );
  });

const pageWidth = (page: Page) =>
  page.evaluate(() => Math.round(document.documentElement.getBoundingClientRect().width));

describe.concurrent('what happens while the sidebar is open', () => {
  it.for(['drawer', 'drawer, right'])('slides out beside it: %s', (name, { expect }) =>
    visitor(layout(name), async (page) => {
      await choose(page, 'Sidebar');
      for (let round = 0; round < 2; round++) {
        await page.locator('#b').click();
        await expect.poll(() => place(page)).toEqual([717, 1037]);
        expect(await reachable(page)).toBe(true);
        await page.locator('#b').click();
        // Closed again: outside the page, behind the sidebar or beyond it.
        await expect.poll(async () => (await place(page))[0]).toBeGreaterThanOrEqual(1037);
      }
      await page.locator('#b').click();
      await choose(page, 'Small window');
      await expect.poll(() => place(page)).toEqual([1120, 1440]);
    }),
  );

  it('fits what appears without a change in the DOM', ({ expect }) =>
    visitor(layout('checkbox'), async (page) => {
      await choose(page, 'Sidebar');
      await page.locator('#b').check();
      await expect.poll(() => place(page)).toEqual([0, 1037]);
    }));

  it('puts a new dialog in its place before it is painted', ({ expect }) =>
    visitor(layout('long'), async (page) => {
      await choose(page, 'Sidebar');
      await page.waitForTimeout(300);
      const lefts = await page.evaluate(async () => {
        const dialog = document.createElement('div');
        dialog.style.cssText =
          'position:fixed;left:50%;top:100px;width:400px;height:200px;margin-left:-200px';
        document.body.append(dialog);
        const seen: number[] = [];
        for (let i = 0; i < 5; i++) {
          await new Promise(requestAnimationFrame);
          seen.push(Math.round(dialog.getBoundingClientRect().left));
        }
        return seen;
      });
      expect(new Set(lefts)).toEqual(new Set([318]));
    }));

  it('keeps the place of the reader', ({ expect }) =>
    visitor(layout('long'), async (page) => {
      const top = () => page.locator('#h12').evaluate((el) => Math.round(el.getBoundingClientRect().top));
      await page.evaluate(() => {
        scrollTo(0, document.getElementById('h12')!.offsetTop - 200);
      });
      const before = await top();
      for (const view of ['Sidebar', 'Small window', 'Sidebar', 'Large window'] as const) {
        await choose(page, view);
        expect(Math.abs((await top()) - before), view).toBeLessThanOrEqual(2);
      }
      await page.evaluate(() => scrollTo(0, 0));
      await choose(page, 'Sidebar');
      expect(await page.evaluate(() => scrollY)).toBe(0);
    }));

  it('lets one scroll sideways to all of a page with a fixed width', ({ expect }) =>
    visitor(layout('fixed width'), async (page) => {
      await choose(page, 'Sidebar');
      expect(await reachable(page)).toBe(false);
      await page.evaluate(() => scrollTo(9999, 0));
      expect(await reachable(page)).toBe(true);
      expect((await place(page))[1]).toBeGreaterThan(1020);
      // A later check must not throw the visitor back.
      await page.evaluate(() => document.body.classList.add('changed'));
      await page.waitForTimeout(400);
      expect(await reachable(page)).toBe(true);
      await choose(page, 'Small window');
      expect(await page.evaluate(() => [scrollX, document.documentElement.scrollWidth])).toEqual([0, 1440]);
    }));

  it('gives the page its width back in a small window, and returns to the sidebar in a large one', ({
    expect,
  }) =>
    visitor(layout('long'), async (page) => {
      await choose(page, 'Sidebar');
      await page.setViewportSize({ width: 1200, height: 900 });
      await expect.poll(() => pageWidth(page)).toBe(840);
      await page.setViewportSize({ width: 960, height: 900 });
      await expect.poll(() => pageWidth(page)).toBe(960);
      await still(page);
      expect((await panel(page)).width).toBe(412);
      expect(await page.getByRole('button', { name: 'Sidebar' }).isVisible()).toBe(false);
      expect(await page.getByRole('button', { name: 'Large window' }).isVisible()).toBe(true);
      await page.setViewportSize(WIDE);
      await expect.poll(() => pageWidth(page)).toBe(1037);
      expect((await panel(page)).height).toBe(900);
    }));

  it('tells the page once per change that its width is another', ({ expect }) =>
    visitor(layout('long'), async (page) => {
      await page.evaluate(() => {
        (window as unknown as { widths: number[] }).widths = [];
        addEventListener('resize', () => {
          (window as unknown as { widths: number[] }).widths.push(Math.round(document.body.clientWidth + 16));
        });
      });
      await choose(page, 'Sidebar');
      await choose(page, 'Small window');
      expect(await page.evaluate(() => (window as unknown as { widths: number[] }).widths)).toEqual([
        1037, 1440,
      ]);
    }));

  it('also narrows for style rules that arrive later', ({ expect }) =>
    visitor(layout('long'), async (page) => {
      await choose(page, 'Sidebar');
      const width = (id: string) =>
        page.locator(id).evaluate((el) => Math.round(el.getBoundingClientRect().width));
      await page.evaluate(() => {
        const style = document.createElement('style');
        style.id = 'late';
        style.textContent = '@media (max-width: 1100px) { #h1 { width: 111px } }';
        document.head.append(style);
      });
      await expect.poll(() => width('#h1')).toBe(111);
      // As libraries do that write CSS in scripts: no trace in the DOM except the class.
      await page.evaluate(() => {
        document
          .querySelector<HTMLStyleElement>('#late')!
          .sheet!.insertRule('@media (max-width: 1100px) { .new { width: 222px } }');
        document.getElementById('h2')!.className = 'new';
      });
      await expect.poll(() => width('#h2')).toBe(222);
      await choose(page, 'Small window');
      expect([await width('#h1'), await width('#h2')]).toEqual([900, 900]);
      expect(
        await page.evaluate(() =>
          Array.from(
            document.querySelector<HTMLStyleElement>('#late')!.sheet!.cssRules,
            (r) => (r as CSSMediaRule).media.mediaText,
          ),
        ),
      ).toEqual(['(max-width: 1100px)', '(max-width: 1100px)']);
    }));

  it('prints with the rules for the full width', ({ expect }) =>
    visitor(layout('media queries'), async (page) => {
      await choose(page, 'Sidebar');
      expect(await place(page)).toEqual([8, 508]);
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
      expect(await place(page)).toEqual([8, 908]);
      await page.emulateMedia({ media: null });
      await page.evaluate(() => dispatchEvent(new Event('afterprint')));
      await expect.poll(() => place(page)).toEqual([8, 508]);
    }));

  it('does not touch the printed page', ({ expect }) =>
    visitor(layout('header, 100%'), async (page) => {
      await choose(page, 'Sidebar');
      await page.emulateMedia({ media: 'print' });
      expect(await place(page)).toEqual([0, 1440]);
    }));
});

describe.concurrent('the sidebar', () => {
  it('stays on the next page, which is narrow from the start', ({ expect }) =>
    visitor('/en/pricing', async (page) => {
      await choose(page, 'Sidebar');
      await page.goto(`${harness.site}/en/docs/refunds`);
      await page.locator('.panel.side').waitFor();
      expect(await page.locator('.panel').evaluate((el) => el.getAnimations().length)).toBe(0);
      expect(await pageWidth(page)).toBe(1037);
      await page.reload();
      await page.locator('.panel.side').waitFor();
      expect(await pageWidth(page)).toBe(1037);
    }));

  it('narrows the next page before anything can be asked about its points', ({ expect }) =>
    visitor('/en/pricing', async (page) => {
      // Chrome would lay out the wide page as if for painting, and count the change as a layout shift.
      await page.addInitScript(() => {
        const seen: (string | null)[] = [];
        Object.assign(window, { seen });
        const ask = document.elementFromPoint;
        Document.prototype.elementFromPoint = function (x, y) {
          seen.push(document.documentElement.getAttribute('data-popbell-dock'));
          return ask.call(this, x, y);
        };
      });
      await choose(page, 'Sidebar');
      await page.goto(`${harness.site}/en/docs/refunds`);
      const seen = () => page.evaluate(() => (window as unknown as { seen: (string | null)[] }).seen);
      await expect.poll(async () => (await seen()).length).toBeGreaterThan(0);
      expect(new Set(await seen())).toEqual(new Set(['right']));
    }));

  it.for(['Escape', 'button'])('gives everything back when it is closed: %s', (how, { expect }) =>
    visitor(layout('header, 100% and transitions'), async (page) => {
      const before = await traces(page);
      await choose(page, 'Sidebar');
      if (how === 'Escape') await page.keyboard.press('Escape');
      else await page.getByRole('button', { name: 'Close' }).click();
      // At once, not at the end of a transition of the page.
      expect(await traces(page)).toEqual(before);
      await page.locator('.panel').waitFor({ state: 'hidden' });
      await page.locator('.launch').click();
      await still(page);
      expect(await pageWidth(page)).toBe(1037);
    }),
  );

  it('survives being opened and closed quickly', ({ expect }) =>
    visitor(layout('header, 100%'), async (page) => {
      const before = await traces(page);
      await choose(page, 'Sidebar');
      const call = (method: string) =>
        page.evaluate(
          (m) => (window as unknown as { Popbell: Record<string, () => void> }).Popbell[m]!(),
          method,
        );
      for (let i = 0; i < 9; i++) await call('toggle');
      await page.locator('.panel').waitFor({ state: 'hidden' });
      expect(await traces(page)).toEqual(before);
      await call('toggle');
      await still(page);
      expect(await place(page)).toEqual([0, 1037]);
    }));

  it('works where the page has a strict policy, and moves along when <body> is replaced', ({ expect }) =>
    visitor('/csp/pricing', async (page) => {
      await choose(page, 'Sidebar');
      expect(await pageWidth(page)).toBe(1037);
      await page.evaluate(() => {
        const body = document.createElement('body');
        const bar = document.createElement('div');
        bar.id = 't';
        bar.style.cssText = 'position:fixed;left:0;right:0;top:0;height:50px';
        body.append(bar);
        document.documentElement.replaceChild(body, document.body);
      });
      await expect.poll(() => place(page)).toEqual([0, 1037]);
      expect((await panel(page)).height).toBe(900);
    }));

  it('stands beside a page with a transform on <html>', ({ expect }) =>
    visitor(layout('transformed'), async (page) => {
      const before = await traces(page);
      await choose(page, 'Sidebar');
      const { x, y, height } = await panel(page);
      expect([Math.round(x), y, height]).toEqual([1037, 0, 900]);
      expect((await place(page, 'body'))[1]).toBeLessThanOrEqual(1037);
      await choose(page, 'Small window');
      expect(await traces(page)).toEqual(before);
    }));

  it('stays a small window where the page cannot be narrowed', ({ expect }) =>
    visitor(layout('transformed, old browser'), async (page) => {
      const before = await traces(page);
      await choose(page, 'Sidebar');
      expect((await panel(page)).width).toBe(412);
      expect(await traces(page)).toEqual(before);
      expect(await page.getByRole('button', { name: 'Sidebar' }).isVisible()).toBe(false);
    }));

  it('is not offered when the website has switched it off', ({ expect }) =>
    visitor('/en/pricing?sidebar=off', async (page) => {
      await page.locator('.launch').click();
      await page.getByRole('button', { name: 'Large window' }).waitFor();
      expect(await page.getByRole('button', { name: 'Sidebar' }).isVisible()).toBe(false);
    }));

  it('follows what happened on another page when the browser goes back to this one', ({ expect }) =>
    visitor(layout('header, 100%'), async (page) => {
      const before = await traces(page);
      await choose(page, 'Sidebar');
      const back = (ui: object) =>
        page.evaluate((state) => {
          sessionStorage.setItem('popbell:demo:ui', JSON.stringify(state));
          dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        }, ui);
      await back({ open: false });
      await page.locator('.panel').waitFor({ state: 'hidden' });
      await page.locator('.launch').waitFor();
      expect(await traces(page)).toEqual(before);
      await back({ open: true, view: 'side' });
      await expect.poll(() => place(page)).toEqual([0, 1037]);
      await back({ open: true });
      await expect.poll(() => traces(page)).toEqual(before);
      expect((await panel(page)).width).toBe(412);
    }));

  it('comes back when the visitor leaves a page without the assistant while it is still closing', ({
    expect,
  }) =>
    visitor('/en/pricing', async (page) => {
      await choose(page, 'Sidebar');
      const go = (path: string) => page.evaluate((to) => history.pushState({}, '', to), path);
      // The answer comes just before the widget notices the next page.
      await page.route('**/v1/suggest', async (route) => {
        if (route.request().postData()!.includes('/checkout')) {
          await go('/en/pricing');
          await wait(290);
        }
        // The browser can be gone by then.
        await route.continue().catch(() => {});
      });
      await go('/en/checkout');
      await page.waitForTimeout(1000);
      expect(await page.locator('.panel').isVisible()).toBe(true);
      expect(await pageWidth(page)).toBe(1037);
    }));

  it('stays away from a page without the assistant when the browser goes back to it', ({ expect }) =>
    visitor('/en/pricing', async (page) => {
      await page.evaluate(() => history.pushState({}, '', '/en/checkout'));
      await page.locator('.launch').waitFor({ state: 'hidden' });
      const widths = await page.evaluate(async () => {
        sessionStorage.setItem('popbell:demo:ui', JSON.stringify({ open: true, view: 'side' }));
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        const seen: number[] = [];
        for (let i = 0; i < 30; i++) {
          seen.push(Math.round(document.documentElement.getBoundingClientRect().width));
          await new Promise(requestAnimationFrame);
        }
        return seen;
      });
      expect(new Set(widths)).toEqual(new Set([1440]));
    }));

  it('leaves the page the style sheets that it has switched itself', ({ expect }) =>
    visitor(layout('long'), async (page) => {
      const width = () => page.locator('#h1').evaluate((el) => Math.round(el.getBoundingClientRect().width));
      await page.evaluate(() => {
        const style = document.createElement('style');
        style.id = 'compact';
        style.media = '(max-width: 600px)';
        style.textContent = '#h1 { width: 111px }';
        document.head.append(style);
      });
      await choose(page, 'Sidebar');
      expect(await width()).not.toBe(111);
      // The page has a button for its compact look.
      await page.evaluate(() => {
        document.querySelector<HTMLStyleElement>('#compact')!.media = 'all';
      });
      expect(await width()).toBe(111);
      await choose(page, 'Small window');
      expect(await width()).toBe(111);
    }));

  it('leaves nothing on copies that the page has made of its elements', ({ expect }) =>
    visitor(layout('header, 100%'), async (page) => {
      await choose(page, 'Sidebar');
      expect(await place(page)).toEqual([0, 1037]);
      await page.evaluate(() => {
        const copy = document.getElementById('t')!.cloneNode(true) as HTMLElement;
        copy.id = 'copy';
        copy.style.cssText = 'position:static;width:200px';
        document.body.append(copy);
      });
      await page.waitForTimeout(300);
      expect(await page.locator('#copy').evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(200);
      await choose(page, 'Small window');
      expect(await page.locator('#copy').evaluate((el) => el.getAttributeNames())).toEqual(['id', 'style']);
    }));

  it('leaves the visitor where they are when it was opened with a button of the page', ({ expect }) =>
    visitor(layout('long'), async (page) => {
      await choose(page, 'Sidebar');
      await page.keyboard.press('Escape');
      await page.goto(`${harness.site}${layout('long')}?hidden=true`, { waitUntil: 'networkidle' });
      await page.evaluate(() => {
        const button = document.createElement('button');
        button.id = 'help';
        button.textContent = 'Help';
        button.onclick = () => (window as unknown as { Popbell: { open(): void } }).Popbell.open();
        document.body.prepend(button);
      });
      await page.locator('#help').click();
      await still(page);
      expect(await pageWidth(page)).toBe(1037);
      await page.evaluate(() => scrollTo(0, 1500));
      await page.getByRole('button', { name: 'Close' }).click();
      await page.locator('.panel').waitFor({ state: 'hidden' });
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(1000);
      expect(await page.evaluate(() => document.activeElement!.id)).toBe('help');
    }));

  it('works where the page has a function of its own called scrollTo', ({ expect }) =>
    visitor(layout('fixed width'), async (page) => {
      await choose(page, 'Sidebar');
      await page.evaluate(() => {
        document.scrollingElement!.scrollLeft = 9999;
        const mine = (id: string) => document.getElementById(id)!.scrollIntoView();
        Object.assign(window, { scrollTo: mine });
      });
      expect(await reachable(page)).toBe(true);
      await page.evaluate(() => document.body.classList.add('changed'));
      await page.waitForTimeout(400);
      expect(await reachable(page)).toBe(true);
    }));
});

describe('at the left', () => {
  it('moves the page to the right', async () => {
    harness.appearance = { position: 'left' };
    try {
      for (const [name, goal] of [
        ['header, left and right', [403, 1440]],
        ['header, 100%', [403, 1440]],
        ['header, 100vw', [403, 1440]],
        ['button in the corner', [1368, 1416]],
        ['dialog, moved by half', [622, 1222]],
        ['full width, calc', [403, 1440]],
        ['absolute at the right', [1210, 1410]],
      ] as const)
        await visitor(
          layout(name),
          async (page) => {
            const before = await traces(page);
            await choose(page, 'Sidebar');
            expect((await panel(page)).x).toBe(0);
            expect(await place(page), name).toEqual(goal);
            await choose(page, 'Small window');
            expect(await traces(page)).toEqual(before);
          },
          { reducedMotion: 'reduce' },
        );
    } finally {
      harness.appearance = {};
    }
  });
});
