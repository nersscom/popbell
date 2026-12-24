import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { qrCode } from '../../../src/admin/lib/qr.ts';
import { parseRoute } from '../../../src/admin/lib/router.ts';
import { chatPageUrl, frameSnippet, tagManagerSnippet } from '../../../src/admin/lib/samples.ts';

const URL_ = 'https://kb.example.com/chat/site_1';

/** The seven modules of a corner square, seen along one line. */
const FINDER = [true, false, true, true, true, false, true];

describe('QR codes', () => {
  const digest = (text: string) => {
    const rows = qrCode(text)!.map((row) => row.map((dark) => (dark ? 1 : 0)).join(''));
    return `${rows.length} ${createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 16)}`;
  };

  // Both pictures were read back with an independent decoder when this was written.
  it('stay as they were when a scanner could read them', () => {
    expect([digest(URL_), digest(`${URL_}?title=${'订单'.repeat(12)}`)]).toMatchInlineSnapshot(`
      [
        "29 0779136dbf91eb7c",
        "45 4d87166859340784",
      ]
    `);
  });

  it('have the three corner squares at every size', () => {
    for (const length of [1, 20, 40, 60, 80, 105, 120, 150, 180, 213]) {
      const modules = qrCode('a'.repeat(length))!;
      const size = modules.length;
      expect(modules.every((row) => row.length === size)).toBe(true);
      expect(modules[3]!.slice(0, 7)).toEqual(FINDER);
      expect(modules[3]!.slice(size - 7)).toEqual(FINDER);
      expect(modules[size - 4]!.slice(0, 7)).toEqual(FINDER);
    }
  });

  it('counts bytes, not characters, and says when a text is too long', () => {
    expect(qrCode('a'.repeat(214))).toBeNull();
    expect(qrCode('烘'.repeat(71))).not.toBeNull();
    expect(qrCode('烘'.repeat(72))).toBeNull();
  });
});

describe('code to copy', () => {
  it('sets the site number in a way that tag managers keep', () => {
    const code = tagManagerSnippet('https://kb.example.com', 'site_1');
    expect(code).toContain(`setAttribute('data-site', 'site_1')`);
    expect(code).toContain(`popbell.src = 'https://kb.example.com/popbell.js'`);
  });

  it('builds the address of the chat page', () => {
    expect(chatPageUrl('https://kb.example.com', 'site_1')).toBe(URL_);
    expect(chatPageUrl('https://kb.example.com', 'site_1', { title: '订单 & 详情' })).toBe(
      `${URL_}?title=%E8%AE%A2%E5%8D%95+%26+%E8%AF%A6%E6%83%85`,
    );
  });

  it('keeps a quote in the name of a site inside the attribute', () => {
    expect(frameSnippet('https://kb.example.com', 'site_1', 'A "B" & C')).toContain(
      'title="A &quot;B&quot; &amp; C"',
    );
  });

  it('has an address for every way in', () => {
    expect(parseRoute('#/sites/s1/channels/wechat')).toEqual({
      page: 'channels',
      siteId: 's1',
      rest: ['wechat'],
    });
  });
});
