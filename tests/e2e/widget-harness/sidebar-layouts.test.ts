import { describe, it } from 'vitest';
import { COMPARED } from './layouts.ts';
import { choose, layout, panel, place, traces, visitor, WIDE } from './sidebar.ts';

describe.concurrent('the page beside the sidebar', () => {
  it.for(COMPARED)('is laid out as in a narrower window: %s', (name, { expect }) =>
    visitor(
      layout(name),
      async (page) => {
        const before = await traces(page);
        await page.setViewportSize({ width: 1037, height: WIDE.height });
        const [goalLeft, goalRight] = await place(page);
        await page.setViewportSize(WIDE);
        expect(await traces(page)).toEqual(before);

        await choose(page, 'Sidebar');
        const { x, width, y, height } = await panel(page);
        expect([Math.round(x), x + width, y, height]).toEqual([1037, WIDE.width, 0, WIDE.height]);
        const [left, right] = await place(page);
        // The sidebar is 403.2px wide, so there is some rounding.
        expect(Math.abs(left - goalLeft), `left ${left}, not ${goalLeft}`).toBeLessThanOrEqual(1);
        expect(Math.abs(right - goalRight), `right ${right}, not ${goalRight}`).toBeLessThanOrEqual(1);

        await choose(page, 'Small window');
        await expect.poll(() => traces(page)).toEqual(before);
      },
      { reducedMotion: 'reduce' },
    ),
  );
});
