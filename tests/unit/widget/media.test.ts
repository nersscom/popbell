import { describe, expect, it } from 'vitest';
import { widenQuery } from '../../../src/widget/media.ts';

describe('widenQuery', () => {
  it.each([
    ['(min-width: 60em)', '(min-width: calc(60em + 9px))'],
    ['screen and (max-width: 99.98px)', 'screen and (max-width: calc(99.98px + 9px))'],
    ['(min-width: calc(1px + 2em))', '(min-width: calc(calc(1px + 2em) + 9px))'],
    ['(width >= 64rem)', '(width >= calc(64rem + 9px))'],
    ['(40em <= width < 60em)', '(calc(40em + 9px) <= width < calc(60em + 9px))'],
    ['(width: 5px), print', '(width: calc(5px + 9px)), print'],
    ['not ((min-width: 1px) or (hover: hover))', 'not ((min-width: calc(1px + 9px)) or (hover: hover))'],
  ])('%s', (query, wide) => expect(widenQuery(query, '9px')).toBe(wide));

  it.each([
    'print',
    '(orientation: landscape)',
    '(min-height: 400px)',
    '(height >= 400px)',
    '(min-device-width: 400px)',
    '(prefers-reduced-motion: reduce) and (hover)',
    '(min-aspect-ratio: 16/9)',
  ])('leaves %s alone', (query) => expect(widenQuery(query, '9px')).toBe(query));
});
