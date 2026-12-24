import './browser.ts';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { findSections, isNamed } from '../../../src/admin/lib/sections.ts';

const places = (typed: string, lang: 'zh' | 'en') =>
  findSections(typed, lang).map(({ page, rest }) => [page, ...rest].join('/'));

it('finds a part of a page by its title or by a label in it, in both languages', () => {
  for (const lang of ['zh', 'en'] as const) {
    expect(places('privacy', lang)).toContain('settings/privacy');
    expect(places('隐私', lang)).toContain('settings/privacy');
    expect(places('token budget', lang)).toEqual(['settings/limits']);
    expect(places('时区', lang)).toEqual(['settings/answers']);
    expect(places('QR code', lang)).toEqual(['channels/page']);
    expect(places('Slack', lang)).toEqual(['settings/notify']);
    expect(places('Check the installation', lang)).toEqual(['channels/web/check']);
  }
});

it('shows what it found in the language of the console', () => {
  expect(findSections('time zone', 'zh')).toMatchObject([{ title: '回答', label: '时区' }]);
  expect(findSections('时区', 'en')).toMatchObject([{ title: 'Answers', label: 'Time zone' }]);
  expect(isNamed('settings', '设置')).toBe(true);
  expect(isNamed('settings', 'Sett')).toBe(true);
  expect(isNamed('settings', 'leads')).toBe(false);
});

it('finds nothing for a single letter', () => {
  expect(places('a', 'en')).toEqual([]);
});

it('leads to parts that exist', () => {
  const read = (name: string) => readFileSync(`src/admin/screens/${name}.tsx`, 'utf8');
  const shown = [...read('Settings').matchAll(/<Section id="(\w+)"/g)].map((m) => `settings/${m[1]}`);
  const list = /const PLACES = \{([\s\S]*?)\} satisfies/.exec(read('Channels'))![1]!;
  shown.push(...[...list.matchAll(/^ {2}(\w+):/gm)].map((m) => `channels/${m[1]}`), 'channels/web/check');
  // Every part has a title in one of these.
  const found = new Set([...'aeiou'].flatMap((vowel) => [...'nrlstcdbpgmh'].map((next) => vowel + next)));
  const all = new Set([...found].flatMap((typed) => places(typed, 'en')));
  expect([...all].sort()).toEqual(shown.sort());
});
