import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contrast, mix, type Rgb } from '../../../src/widget/color.ts';
import { cpuTime } from '../cpu.ts';
import { type Any, put, startPhone } from './phone.ts';

let load: (path: string) => Any;
beforeEach(() => {
  load = startPhone(() => {}).require;
});
afterEach(() => void vi.unstubAllGlobals());

describe('decoding UTF-8 in pieces', () => {
  const text = '保修 3 年，é ☕ 😀 end';
  const whole = new TextEncoder().encode(text);

  it('gives the same text for every split into three pieces', () => {
    const { createDecoder } = load('lib/utf8');
    for (let a = 0; a <= whole.length; a++) {
      for (let b = a; b <= whole.length; b++) {
        const decode = createDecoder();
        const pieces = [whole.slice(0, a), whole.slice(a, b), whole.slice(b)];
        expect(pieces.map((piece) => decode(piece.buffer)).join('')).toBe(text);
      }
    }
  });

  it('never throws on broken bytes, and keeps the text around them', () => {
    const { createDecoder } = load('lib/utf8');
    for (let round = 0; round < 500; round++) {
      const noise = Uint8Array.from({ length: 12 }, () => Math.floor(Math.random() * 256));
      const out = createDecoder()(new Uint8Array([...noise, ...new TextEncoder().encode('\n好')]).buffer);
      expect(out.endsWith('\n好')).toBe(true);
    }
    // Longer than necessary, half a surrogate pair, and beyond the last character.
    for (const bad of [
      [0xc0, 0xaf],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
    ])
      expect(createDecoder()(new Uint8Array(bad).buffer)).toMatch(/^\ufffd+$/);
  });
});

describe('reading an event stream', () => {
  const stream =
    ': ping\n\nevent: x\ndata: {"a":1}\r\n\r\ndata:two\ndata: lines\n\nid: 1\n\ndata: {"t":"第一行\\n"}\n\ndata: cut';
  const payloads = ['{"a":1}', 'two\nlines', '{"t":"第一行\\n"}'];

  it('finds the same events wherever the text is cut', () => {
    const { createParser } = load('lib/sse');
    for (let at = 0; at <= stream.length; at++) {
      const parse = createParser();
      expect([...parse(stream.slice(0, at)), ...parse(stream.slice(at))]).toEqual(payloads);
    }
    const parse = createParser();
    expect([...stream].flatMap((char) => parse(char))).toEqual(payloads);
  });
});

describe('Markdown as rows', () => {
  const hosts = ['shop.example.com', '*.docs.example.org', 'localhost:3000'];
  const parse = (text: string, live = false): Any[] => {
    const { parseMarkdown, safeLink } = load('lib/markdown');
    const link = (url: string) => safeLink(url, hosts);
    return parseMarkdown(text, { link, sourceOf: (n: number) => [0, 1, 2, 3, 1][n] ?? 0, live });
  };
  const words = (spans: Any[]) =>
    spans.map(({ text, style }) => (style ? `<${style.replace(' ', '+')}>${text}</>` : text)).join('');
  /** One line per row: indent, mark, content. */
  const show = (text: string, live = false) =>
    parse(text, live).map((row) => {
      const place = `${'>'.repeat(row.quote)}${'-'.repeat(row.depth)}${row.mark && `(${row.mark})`}`;
      if (row.type === 'code') return `${place}code ${row.info}: ${row.code}`;
      if (row.type === 'table')
        return `${place}${row.cells.map((r: Any[]) => r.map((c) => words(c.spans)).join('|')).join('/')}`;
      return `${place}${row.type === 'p' ? '' : `${row.type} `}${words(row.spans)}`;
    });

  it('lays out what models write', () => {
    expect(show('# A\n\ntext **b** and *i* and `c`\n### B')).toEqual([
      'h A',
      'text <bold>b</> and <italic>i</> and <mono>c</>',
      'h B',
    ]);
    expect(show('- a\n- b\n  - c\n  - d\n- e')).toEqual(['-(•)a', '-(•)b', '--(•)c', '--(•)d', '-(•)e']);
    expect(show('3. a\n4. b\n\n5. c')).toEqual(['-(3.)a', '-(4.)b', '-(5.)c']);
    expect(show('1. step\n   ```sh\n   npm i\n   ```\n2. next')).toEqual([
      '-(1.)step',
      '-code sh: npm i',
      '-(2.)next',
    ]);
    expect(show('> q1\n> - q2\n\nafter\n\n---')).toEqual(['>q1', '>-(•)q2', 'after', 'hr ']);
    expect(show('| a | b |\n|---|:-:|\n| 1 | x \\| **y** |\n| 2 |')).toEqual(['a|b/1|x | <bold>y</>/2|']);
    expect(show('***both*** and **重点：**内容')).toEqual(['<bold+italic>both</> and <bold>重点：</>内容']);
    expect(show('2 * 3 * 4, snake_case_name, a ~ b')).toEqual(['2 * 3 * 4, snake_case_name, a ~ b']);
  });

  it('turns known numbers into citations', () => {
    expect(show('可以 [1][2]，也见【3】 but arr[9]')).toEqual([
      '可以<cite>1</><cite>2</>，也见<cite>3</> but arr[9]',
    ]);
    // Number 4 is another passage of source 1.
    expect(show('可以 [1][4]，也见 [2,4]')).toEqual(['可以<cite>1</>，也见<cite>2</><cite>1</>']);
  });

  it('makes links only to addresses the website allows', () => {
    const [row] = parse(
      '[保修](https://shop.example.com/w) https://a.docs.example.org/x。http://localhost:3000/',
    );
    expect(row.spans.filter((s: Any) => s.url).map((s: Any) => s.url)).toEqual([
      'https://shop.example.com/w',
      'https://a.docs.example.org/x',
      'http://localhost:3000/',
    ]);
    for (const bad of [
      'javascript:alert(1)',
      'https://evil.example/',
      'https://shop.example.com@evil.example/',
      'https://shop.example.com.evil.example/',
      'https://evil.example\\@shop.example.com/',
      '//shop.example.com/',
      'https://docs.example.org.evil.example/',
    ])
      expect(
        parse(`[x](${bad}) ${bad}`)
          .flatMap((r) => r.spans)
          .filter((s: Any) => s.url),
        bad,
      ).toEqual([]);
  });

  it('does not show half a marker while the answer grows', () => {
    const answer =
      '**适合**新手 [1]。\n\n| 项目 | G2 |\n|---|---|\n| 功率 | `1500` W |\n\n- 先看[说明](https://shop.example.com/a)\n';
    for (let at = 1; at <= answer.length; at++) {
      const seen = show(answer.slice(0, at), true).join('\n');
      expect(seen, answer.slice(0, at)).not.toMatch(/\*|\[|\]|\]\(|---|`/);
    }
  });

  it('copes with input made to be slow', () => {
    const start = cpuTime();
    for (const nasty of [
      '*'.repeat(40_000),
      '[1'.repeat(20_000),
      '> '.repeat(20_000),
      '**a '.repeat(10_000),
      '- '.repeat(20_000),
      '|'.repeat(40_000),
      'https://'.repeat(5_000),
    ])
      for (const live of [true, false]) parse(nasty, live);
    expect(cpuTime() - start).toBeLessThan(5000);
  });

  it('copies as plain text, with addresses in typed messages as links', () => {
    const { linkAddresses, plainText } = load('lib/markdown');
    expect(plainText(parse('**免费**试用 [1]。\n\n1. 甲\n   - 乙\n\n| a | b |\n|--|--|\n| 1 | 2 |'))).toBe(
      '免费试用。\n1. 甲\n  • 乙\na\tb\n1\t2',
    );
    const spans = linkAddresses('见 https://shop.example.com/a，**原样**', (url: string) => url);
    expect(spans.map((s: Any) => [s.text, s.url])).toEqual([
      ['见 ', ''],
      ['https://shop.example.com/a', 'https://shop.example.com/a'],
      ['，**原样**', ''],
    ]);
  });
});

describe('the quoted passage', () => {
  it('marks the sentences the answer took over', () => {
    const { markPassage } = load('lib/passage');
    const parts = markPassage(
      'G2 适合新手。整机保修 2 年，加热管 3 年。配件另购。',
      '整机保修 2 年，加热管 3 年 [1]。',
    );
    expect(parts.filter((p: Any) => p.on).map((p: Any) => p.text.trim())).toEqual([
      '整机保修 2 年，加热管 3 年。',
    ]);
    expect(markPassage('无关的一句话。', '别的').every((p: Any) => p.on)).toBe(true);
  });
});

describe('what the view is sent', () => {
  const random = (depth: number): Any => {
    const kind = Math.floor(Math.random() * (depth ? 4 : 2));
    if (kind === 0) return Math.floor(Math.random() * 3);
    if (kind === 1) return 'abc'[Math.floor(Math.random() * 3)];
    if (kind === 2) return Array.from({ length: Math.floor(Math.random() * 4) }, () => random(depth - 1));
    return { x: random(depth - 1), y: random(depth - 1) };
  };

  it('always leads to the new view', () => {
    const { changes } = load('lib/changes');
    for (let round = 0; round < 2000; round++) {
      const from = { a: random(3), b: random(3) };
      const to = { a: random(3), b: random(3) };
      const view = structuredClone(from);
      for (const [path, value] of Object.entries(changes(from, to))) put(view, path, structuredClone(value));
      expect(view).toEqual(to);
    }
  });

  it('is only the row that grew', () => {
    const { changes } = load('lib/changes');
    const rows = Array.from({ length: 50 }, (_, i) => ({ spans: [{ text: `Absatz ${i}` }] }));
    const grown = rows.map((row, i) => (i === 49 ? { spans: [{ text: 'Absatz 49, more' }] } : row));
    expect(changes({ rows }, { rows: grown })).toEqual({ 'rows[49].spans[0].text': 'Absatz 49, more' });
  });
});

describe('the words', () => {
  it('has the same texts in both languages', () => {
    const { wordsFor } = load('lib/words');
    const shape = (value: Any): Any =>
      value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, shape(value[key])]),
          )
        : typeof value;
    expect(shape(wordsFor('zh'))).toEqual(shape(wordsFor('en')));
  });
});

describe('the colours of a brand', () => {
  it('can be read on their own tint, in light and dark', () => {
    const { accentStyle } = load('lib/color');
    const steps = ['00', '33', '66', '99', 'cc', 'ff'];
    for (const [dark, surface] of [
      [false, [255, 255, 255]],
      [true, [28, 28, 29]],
    ] as [boolean, Rgb][]) {
      for (const r of steps)
        for (const g of steps)
          for (const b of steps) {
            const vars = Object.fromEntries(
              accentStyle(`#${r}${g}${b}`, dark)
                .split(';')
                .map((v: string) => v.split(':')),
            );
            const [ink, soft] = [vars['--pb-ai'], vars['--pb-as']].map((v) => v.match(/[\d.]+/g).map(Number));
            const chip = mix(surface, soft.slice(0, 3), soft[3]);
            expect(contrast(ink.slice(0, 3), chip), `#${r}${g}${b} ${dark}`).toBeGreaterThanOrEqual(4.5);
          }
    }
  });
});
