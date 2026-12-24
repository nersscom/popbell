import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../../../src/admin/i18n/en.ts';
import { zh } from '../../../src/admin/i18n/zh.ts';
import { AUDIT_ACTIONS } from '../../../src/server/audit.ts';

function leaves(value: unknown, path = ''): [string, unknown][] {
  if (!value || typeof value !== 'object') return [[path, value]];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, `${path}.${key}`));
}

describe('interface texts', () => {
  it('has no empty text and no Chinese left in the English ones', () => {
    const named = /^\.(appearance\.langs|account)\./;
    for (const [path, value] of [...leaves(zh), ...leaves(en)]) {
      if (typeof value === 'string') expect(value.trim(), path).not.toBe('');
    }
    for (const [path, value] of leaves(en)) {
      if (!named.test(path)) expect(String(value), path).not.toMatch(/\p{Script=Han}/u);
    }
  });
});

describe('activity record', () => {
  it('has words for everything that the server records', () => {
    for (const { team } of [zh, en])
      expect(Object.keys(team.actions).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });
});

describe('appearance preview', () => {
  // It draws the widget's markup by hand, so a renamed class would silently break the picture.
  it('uses only classes that the widget still styles', () => {
    const read = (path: string) => readFileSync(new URL(`../../../src/${path}`, import.meta.url), 'utf8');
    const styled = new Set([...read('widget/styles.css').matchAll(/\.([a-z][\w-]*)/g)].map((m) => m[1]));
    const used = [...read('admin/ui/WidgetPreview.tsx').matchAll(/class: '([^']+)'/g)].flatMap((m) =>
      m[1]!.split(' '),
    );
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((name) => !styled.has(name))).toEqual([]);
  });
});
