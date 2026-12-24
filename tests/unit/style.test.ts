import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../../src/admin/i18n/en.ts';
import { zh } from '../../src/admin/i18n/zh.ts';

/** The rules of docs/STYLE.md that a program can judge. */

const root = new URL('../../', import.meta.url).pathname;
const read = (path: string) => readFileSync(root + path, 'utf8');

const leaves = (value: unknown, path: string): [path: string, text: string][] =>
  value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => leaves(child, `${path}.${key}`))
    : // Texts with a number or a name in them are functions; their source holds the words.
      [[path, String(value)]];

const console_ = [...leaves(zh, 'zh'), ...leaves(en, 'en')];
const pages = globSync(
  [
    '*.md',
    'docs/**/*.md',
    'integrations/*/*.md',
    'demo/**/*.html',
    'website/*.html',
    'website/guides/*.md',
    'src/server/website.ts',
    'src/server/chat/phrases.ts',
    'src/server/chat/webhook.ts',
    'src/widget/i18n.ts',
  ],
  { cwd: root },
)
  .filter((path) => path !== 'docs/STYLE.md')
  .map((path) => [path, read(path)] as const);
const texts = [...console_, ...pages];

const found = (pattern: RegExp, from: readonly (readonly [string, string])[] = texts) =>
  from.flatMap(([path, text]) => [...text.matchAll(pattern)].map((match) => `${path}: ${match[0]}`));

describe('texts', () => {
  it('has something to look at', () => {
    expect(console_.length).toBeGreaterThan(500);
    expect(pages.length).toBeGreaterThan(8);
  });

  it('makes no empty promises', () => {
    expect(found(/无缝|赋能|一站式|新一代|极致|闭环|神器|解放双手|商机|潜客|会话令牌/g)).toEqual([]);
    expect(
      found(/\b(?:seamless|effortless|empower|unlock|supercharg|streamlin|all-in-one|next-gen|elevat)\w*/gi),
    ).toEqual([]);
  });

  it('uses no filler names, emoji or exclamation marks', () => {
    expect(found(/john doe|\bacme\b|lorem ipsum/gi)).toEqual([]);
    expect(found(/\p{Emoji_Presentation}/gu)).toEqual([]);
    // In code "!" means "not", so only an exclamation mark at the end of a word or sentence counts.
    expect(found(/！|\p{L}!(?=['"`\s<]|$)/gmu)).toEqual([]);
  });
});

describe('look of the console', () => {
  it('has three sizes of corners', () => {
    const allowed = /^(?:var\(--r(?:-s|-l)?\)|[023]px|0|50%|(?:(?:0|var\(--r(?:-s|-l)?\)|[248]px) ?){2,4})$/;
    const odd = globSync('src/admin/styles/*.css', { cwd: root }).flatMap((path) =>
      [...read(path).matchAll(/([^{}]*)\{[^{}]*?border(?:-\w+)*-radius: ([^;]+);/g)]
        .filter(([, selector, value]) => !allowed.test(value!) && !selector!.includes('.switch-track'))
        .map(([, selector, value]) => `${path}${selector!.trimEnd()}: ${value}`),
    );
    expect(odd).toEqual([]);
  });

  it('keeps website corners within 8px', () => {
    const allowed = /^[0-8]px$/;
    const odd = [...read('website/style.css').matchAll(/border(?:-\w+)*-radius:\s*([^;]+);/g)]
      .filter(([, value]) => !allowed.test(value!.trim()))
      .map(([, value]) => `website/style.css: ${value!.trim()}`);
    expect(odd).toEqual([]);
  });
});
