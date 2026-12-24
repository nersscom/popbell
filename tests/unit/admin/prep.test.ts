import './browser.ts';
import { describe, expect, it } from 'vitest';
import type { PrepRun } from '../../../src/shared/api.ts';

const { current, progress, underWay } = await import('../../../src/admin/lib/prep.ts');
const { passageUrl } = await import('../../../src/admin/lib/address.ts');

const run = (over: Partial<PrepRun>): PrepRun => ({
  id: 'r1',
  status: 'running',
  trigger: 'owner',
  stage: 'reading',
  documents: { done: 0, total: 0 },
  questions: { done: 0, total: 0 },
  published: 0,
  needsYou: 0,
  withdrawn: 0,
  tokens: 0,
  error: null,
  startedAt: 0,
  finishedAt: null,
  ...over,
});

describe('progress of a run', () => {
  it('fills one step after the other', () => {
    expect(progress(run({ stage: 'collecting' }))).toEqual([null, 0, 0]);
    expect(progress(run({ documents: { done: 19, total: 38 } }))).toEqual([0.5, 0, 0]);
    expect(progress(run({ stage: 'sorting' }))).toEqual([1, null, 0]);
    expect(progress(run({ stage: 'answering', questions: { done: 13, total: 52 } }))).toEqual([1, 1, 0.25]);
    expect(progress(run({ stage: 'finished' }))).toEqual([1, 1, 1]);
  });

  it('stays within its bounds when the counts are not there yet or have moved on', () => {
    expect(progress(run({ documents: { done: 0, total: 0 } }))).toEqual([0, 0, 0]);
    expect(progress(run({ documents: { done: 40, total: 38 } }))).toEqual([1, 0, 0]);
    expect(current({ done: 0, total: 38 })).toBe(1);
    expect(current({ done: 38, total: 38 })).toBe(38);
  });

  it('counts a paused run as under way, and no run as not', () => {
    expect(underWay(run({ status: 'paused' }))).toBe(true);
    expect(underWay(run({ status: 'cancelled' }))).toBe(false);
    expect(underWay(null)).toBe(false);
  });
});

describe('links to a passage', () => {
  it('points at the quoted text, also behind an existing anchor', () => {
    expect(passageUrl('https://a.example/p', '满 ¥299 包邮')).toBe(
      `https://a.example/p#:~:text=${encodeURIComponent('满 ¥299 包邮')}`,
    );
    expect(passageUrl('https://a.example/p#faq', 'x')).toBe('https://a.example/p#faq:~:text=x');
  });

  it('escapes what has a meaning in this syntax', () => {
    expect(passageUrl('https://a.example/', 'a-b, c&text=d')).toBe(
      'https://a.example/#:~:text=a%2Db%2C%20c%26text%3Dd',
    );
  });

  it('falls back to the page for quotes that cannot be found', () => {
    expect(passageUrl('https://a.example/p', '  ')).toBe('https://a.example/p');
    expect(passageUrl('https://a.example/p', 'x'.repeat(400))).toBe('https://a.example/p');
    expect(passageUrl('not a url', 'x')).toBe('not a url');
    // Cut in the middle of an emoji.
    expect(passageUrl('https://a.example/p', '好\ud83d')).toBe(
      `https://a.example/p#:~:text=${encodeURIComponent('好')}`,
    );
  });
});
