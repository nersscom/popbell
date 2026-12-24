import { beforeEach, expect, it, vi } from 'vitest';
import { type Paged, usePages } from '../../../src/admin/lib/pages.ts';

/** Enough of the hooks to run one component without a page: every change of its state renders it again. */
const hooks = vi.hoisted(() => {
  const cells: { value?: unknown; deps?: unknown[] }[] = [];
  let next = 0;
  let render = () => {};
  const cell = () => (cells[next++] ??= {});
  const remember = (make: () => unknown, deps: unknown[]) => {
    const own = cell();
    if (own.deps?.every((dep, i) => dep === deps[i])) return own.value;
    own.deps = deps;
    own.value = make();
    return own.value;
  };
  return {
    useState: (initial: unknown) => {
      const own = cell();
      if (!('value' in own)) own.value = initial;
      const set = (change: unknown) => {
        own.value = typeof change === 'function' ? change(own.value) : change;
        render();
      };
      return [own.value, set];
    },
    useRef: (current: unknown) => remember(() => ({ current }), []),
    useCallback: (callback: unknown, deps: unknown[]) => remember(() => callback, deps),
    useEffect: (effect: () => unknown, deps: unknown[]) => void remember(effect, deps),
    run(component: () => void) {
      cells.length = 0;
      render = () => {
        next = 0;
        component();
      };
      render();
    },
  };
});
vi.mock('preact/hooks', () => hooks);

interface Row {
  id: string;
}

let rows: Row[];
let asked: string[];
let list: Paged<Row>;
/** Runs after each answer of the server. */
let between = () => {};
const settled = () => vi.waitFor(() => expect(list.loading).toBe(false));

beforeEach(() => {
  rows = Array.from({ length: 700 }, (_, i) => ({ id: `r${i}` }));
  asked = [];
  between = () => {};
  // Like the server, which sends at most 200 rows whatever is asked for.
  const load = async (offset: number, limit: number) => {
    asked.push(`${offset}+${limit}`);
    const page = { items: rows.slice(offset, offset + Math.min(limit, 200)), total: rows.length };
    between();
    return page;
  };
  hooks.run(() => {
    list = usePages(load, []);
  });
});

async function open(count: number) {
  await settled();
  while (list.items!.length < count) {
    list.more!();
    await settled();
  }
}

it('keeps every row that was loaded when the list is refreshed', async () => {
  await open(450);
  asked = [];
  rows = [{ id: 'new' }, ...rows];
  list.reload();
  await settled();
  expect(list.items).toEqual(rows.slice(0, 450));
  expect(list.total).toBe(701);
  expect(asked).toEqual(['0+200', '200+200', '400+50']);
});

it('shows no row twice and stops at the end when the list changes while it is refreshed', async () => {
  await open(450);
  between = () => {
    rows = [{ id: `new${rows.length}` }, ...rows];
    between = () => {};
  };
  list.reload();
  await settled();
  const ids = list.items!.map(({ id }) => id);
  expect(ids).toHaveLength(449);
  expect(new Set(ids).size).toBe(449);

  between = () => {
    rows = rows.slice(0, 210);
  };
  list.reload();
  await settled();
  expect(list.items).toHaveLength(210);
  expect(list.more).toBeNull();
});
