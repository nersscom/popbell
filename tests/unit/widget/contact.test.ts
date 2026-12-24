import { describe, expect, it } from 'vitest';
import { seemsContact } from '../../../src/widget/ui/contact.ts';

describe('seemsContact', () => {
  it.each([
    'ada@example.com',
    '+49 30 1234-567',
    '13800138000',
    'roastking',
    'WeChat: roastking',
    'My WeChat is roastking',
    'you will find me as roast_king there',
    'Telegram @ada',
    '微信 abc123',
    '请加我微信 roaster88 谢谢',
  ])('lets pass: %s', (text) => expect(seemsContact(text)).toBe(true));

  it.each([
    'Please call me about 10 roasters',
    'Send me an offer by Friday',
    '请给我打电话',
    '我想买两台机器',
  ])('asks about: %s', (text) => expect(seemsContact(text)).toBe(false));
});
