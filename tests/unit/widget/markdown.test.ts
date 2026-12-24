import { describe, expect, it } from 'vitest';
import {
  linkAddresses,
  type MdNode,
  parseMarkdown,
  plainText,
  safeLink,
} from '../../../src/widget/markdown.ts';
import { cpuTime } from '../cpu.ts';

const hosts = ['example.com', '*.docs.example.org', 'localhost:3000'];
const link = (url: string) => safeLink(url, 'https://example.com/pricing', hosts);
const parse = (text: string, live = false) =>
  parseMarkdown(text, { link, hasSource: (n) => n >= 1 && n <= 3, live });

/** Compact notation: tag(children). */
const show = (nodes: MdNode[]): string =>
  nodes
    .map((n) => {
      if (typeof n === 'string') return n;
      const attr = n.href ? `=${n.href}` : n.info ? `=${n.info}` : '';
      return `${n.tag}${attr}(${show(n.children)})`;
    })
    .join('');
const md = (text: string, live = false) => show(parse(text, live));

const all = (nodes: MdNode[]): Exclude<MdNode, string>[] =>
  nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...all(n.children)]));

describe('blocks', () => {
  it('parses the structures models use', () => {
    expect(md('# A\n\ntext **b** and *i* and `c`\n### B')).toBe(
      'h3(A)p(text strong(b) and em(i) and code(c))h4(B)',
    );
    expect(md('- a\n- b\n  - c\n  - d\n- e')).toBe('ul(li(a)li(bul(li(c)li(d)))li(e))');
    expect(md('3. a\n4. b\n\n5. c')).toBe('ol=3(li(a)li(b)li(c))');
    expect(md('1. step\n   ```sh\n   npm i\n   ```\n2. next')).toBe('ol=1(li(steppre=sh(npm i))li(next))');
    expect(md('> q1\n> q2\n\nafter')).toBe('blockquote(p(q1br()q2))p(after)');
    expect(md('a\n---\nb')).toBe('p(a)hr()p(b)');
    expect(md('| a | b |\n|---|:-:|\n| 1 | x \\| y |\n| 2 |')).toBe(
      'table(tr(th(a)th(b))tr(td(1)td(x | y))tr(td(2)td()))',
    );
  });

  it('keeps code verbatim', () => {
    expect(md('```js\nif (a < b) { **x** [1] }\n```')).toBe('pre=js(if (a < b) { **x** [1] })');
  });

  it('handles bold next to Chinese punctuation', () => {
    expect(md('**重点：**内容，见**表格**。')).toBe('p(strong(重点：)内容，见strong(表格)。)');
  });

  it('reads three stars as bold and italic, also when only one of them ends', () => {
    expect(md('***x*** y')).toBe('p(strong(em(x)) y)');
    expect(md('**a *b***')).toBe('p(strong(a em(b)))');
    expect(md('***x', true)).toBe('p(strong(em(x)))');
  });

  it('stays fast on text made to be slow', () => {
    const started = cpuTime();
    for (const piece of ['***a ', '*a **b ', '__a _b ', '[a](', '~~a *b ']) md(piece.repeat(4000), true);
    expect(cpuTime() - started).toBeLessThan(2000);
  });

  it('does not look for the end of each open mark again', () => {
    const started = cpuTime();
    for (const piece of ['*a ', '**a ', '_a ', '~~a ']) md(piece.repeat(20_000));
    expect(cpuTime() - started).toBeLessThan(1000);
  });

  it('does not turn a short text into a table of a million cells', () => {
    const wide = `${'|a'.repeat(1000)}\n-\n${'|\n'.repeat(1000)}`;
    expect(all(parse(wide)).length).toBeLessThan(5000);
  });

  it('leaves text that only looks like markup alone', () => {
    expect(md('2 * 3 * 4, snake_case_name, a ~ b')).toBe('p(2 * 3 * 4, snake_case_name, a ~ b)');
    expect(md('\\*literal\\*')).toBe('p(*literal*)');
  });
});

describe('citations', () => {
  it('turns known numbers into citations and keeps the rest as text', () => {
    expect(md('yes [1][2]. Also [2, 3]【1】 but arr[9]')).toBe(
      'p(yescite(1)cite(2). Alsocite(2)cite(3)cite(1) but arr[9])',
    );
  });
  it('drops them from plain text', () => {
    expect(plainText(parse('**Free** for 14 days [1].\n\n- a\n- b'))).toBe('Free for 14 days.\na\nb\n');
  });
});

describe('hostile input', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](java\nscript:alert(1))',
    '[x](data:text/html;base64,PHNjcmlwdD4=)',
    '[x](vbscript:msgbox)',
    '[x](//evil.com/a)',
    '[x](/\\evil.com/a)',
    '[x](https:\\\\evil.com)',
    '[x](https://example.com@evil.com/)',
    '[x](https://user:pw@example.com/)',
    '[x](https://example.com.evil.com/)',
    '[x](https://evil.com/?https://example.com/)',
    '[x](https://notdocs.example.org/)',
    '![x](https://evil.com/track.png)',
    '![x](https://example.com/track.png)',
    'https://evil.com/path',
    '<https://evil.com>',
    '[a](https://evil.com "onmouseover=alert(1)")',
    '```"><script>\nx\n```',
  ];
  for (const text of payloads) {
    it(`is inert: ${text.slice(0, 44).replace(/\n/g, ' ')}`, () => {
      const nodes = all(parse(text));
      expect(nodes.filter((n) => n.href)).toEqual([]);
      for (const n of nodes) expect(n.tag).toMatch(/^(p|pre|code|strong|em)$/);
    });
  }

  it('allows only listed hosts and returns the parsed URL', () => {
    expect(link('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c');
    expect(link('/docs/start')).toBe('https://example.com/docs/start');
    expect(link('https://a.docs.example.org/x')).toBe('https://a.docs.example.org/x');
    expect(link('http://localhost:3000/x')).toBe('http://localhost:3000/x');
    expect(link('http://localhost:4000/x')).toBeNull();
    expect(link('mailto:a@example.com')).toBeNull();
    expect(link('https://exаmple.com/')).toBeNull(); // Cyrillic a
    expect(md('see https://example.com/a. ok')).toBe(
      'p(see a=https://example.com/a(https://example.com/a). ok)',
    );
  });

  it('takes no time for long runs of spaces in a line', () => {
    const spaces = ' '.repeat(38_000);
    const start = cpuTime();
    for (const text of [`# a${spaces}b`, `a|b\n${spaces}x`, `a|b\n-${spaces}x`, `a|b\n|-|-${spaces}x`])
      for (const live of [false, true]) parse(text, live);
    expect(cpuTime() - start).toBeLessThan(500);
  });

  it('stays fast and shallow on pathological text', () => {
    const start = cpuTime();
    for (const unit of [
      '*',
      '**a',
      '[',
      '[a](',
      '> ',
      '`',
      '~~x',
      '_a_',
      '- ',
      '  - ',
      '|',
      '【',
      '```\n',
      '![',
    ]) {
      parse(unit.repeat(20_000));
      parse(unit.repeat(20_000), true);
    }
    expect(parse(`${'>'.repeat(5000)} x`).length).toBe(1);
    expect(cpuTime() - start).toBeLessThan(4000);
  });
});

describe('growing answers', () => {
  const answer =
    'Yes, **14 days** free [1].\n\n## Steps\n\n1. Open [Pricing](https://example.com/pricing)\n2. Choose `pro`\n\n' +
    '| Plan | Price |\n|---|---|\n| Pro | $20 |\n\n```js\nconst a = 1;\n```\n\nDone [2].';

  it('never flashes raw markers at any length', () => {
    for (let end = 1; end <= answer.length; end++) {
      const nodes = parse(answer.slice(0, end), true);
      const outsideCode = nodes.filter((n) => n.tag !== 'pre');
      const visible = plainText(outsideCode);
      expect(visible, JSON.stringify(answer.slice(0, end).slice(-30))).not.toMatch(
        /\*\*|\[|\]\(|\||`|##|https/,
      );
    }
  });

  it('ends equal to the finished rendering', () => {
    expect(md(answer, true)).toBe(md(answer));
  });

  it('shows a row of a table once it is complete', () => {
    const head = '| a | b |\n|---|---|\n';
    expect(md(`${head}| 1 | 2`, true)).toBe('table(tr(th(a)th(b)))');
    expect(md(`${head}| 1 | 2 |\n`, true)).toBe('table(tr(th(a)th(b))tr(td(1)td(2)))');
    // Also without marks at the edges, where a line could be taken for a paragraph.
    expect(md('a | b\n---|---\n1 | 2', true)).toBe('table(tr(th(a)th(b)))');
    expect(md(`${head}| 1 | 2`)).toBe('table(tr(th(a)th(b))tr(td(1)td(2)))');
  });
});

describe('linkAddresses', () => {
  const link = (url: string) => safeLink(url, 'https://shop.example/', ['shop.example']);

  it('leaves everything a person types as it is and links known addresses', () => {
    const text = '2 * 3 * 4 <b>_x_</b>\n# 1. [1] see https://shop.example/a_b?c=1. Thanks';
    expect(linkAddresses(text, link)).toEqual([
      '2 * 3 * 4 <b>_x_</b>\n# 1. [1] see ',
      { tag: 'a', children: ['https://shop.example/a_b?c=1'], href: 'https://shop.example/a_b?c=1' },
      '. Thanks',
    ]);
  });

  it('never links other hosts, schemes or disguised addresses', () => {
    for (const text of [
      'https://evil.example/shop.example',
      'https://shop.example@evil.example/',
      'https://shop.example.evil.example/',
      'javascript:alert(1)',
      '[shop](https://evil.example/)',
      'xhttps://shop.example/',
      '//shop.example/',
    ]) {
      expect(linkAddresses(text, link), text).toEqual([text]);
    }
  });
});
