import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildGuides, readGuides } from '../../scripts/guides.mjs';
import { frontMatter, render } from '../../scripts/markdown.mjs';
import { extractHtml } from '../../src/server/knowledge/extract.ts';

const picture = (src: string, alt: string) => `<img src="${src}" alt="${alt}">`;
const html = (markdown: string): string => render(markdown, { picture }).html;

describe('Markdown of the guides', () => {
  it('turns every kind of block into markup', () => {
    expect(html('One\ntwo\n\n- a\n- b\n  c\n\n1. x\n2. y')).toBe(
      '<p>One two</p>\n<ul><li>a</li><li>b c</li></ul>\n<ol><li>x</li><li>y</li></ol>',
    );
    expect(html('| A | B |\n|---|---|\n| 1 | `2` |')).toContain('<tr><td>1</td><td><code>2</code></td></tr>');
    expect(html('> Mind\n> this')).toBe('<p class="note">Mind this</p>');
    expect(html('![A shop](images/a.webp)')).toBe('<img src="images/a.webp" alt="A shop">');
    expect(html('**b** and [c](d.html)')).toBe('<p><b>b</b> and <a href="d.html">c</a></p>');
  });

  it('names the places of headings in both languages', () => {
    expect(render('## What does it cost?\n\n### Why\n\n## 要花多少钱？', { picture }).headings).toEqual([
      { id: 'what-does-it-cost', text: 'What does it cost?' },
      { id: '要花多少钱', text: '要花多少钱？' },
    ]);
  });

  it('escapes markup, and leaves code as it is written', () => {
    expect(html('<b>x</b> `**<i>**`')).toBe('<p>&lt;b&gt;x&lt;/b&gt; <code>**&lt;i&gt;**</code></p>');
    expect(html('[`<a>` and more](b.html)')).toBe(
      '<p><a href="b.html"><code>&lt;a&gt;</code> and more</a></p>',
    );
    expect(html('```html\n## <p>\n\n- a\n```')).toContain('<code>## &lt;p&gt;\n\n- a</code>');
  });

  it('ends with lines that only look like a block, and refuses code without an end', () => {
    expect(html('#### Four\n![no picture\n```not a fence```')).toContain('Four');
    expect(() => html('```\ncode')).toThrow('no end');
    expect(() => frontMatter('No title')).toThrow('missing');
  });

  it('reads a title with a colon in it, which has to stand in quotation marks, without the marks', () => {
    expect(frontMatter('---\ntitle: "Kiosk: a screen"\ndescription: The "best" one\n---\nText').data).toEqual(
      {
        title: 'Kiosk: a screen',
        description: 'The "best" one',
      },
    );
  });
});

describe('guides of the website', () => {
  let out: string;
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'popbell-guides-'));
    cpSync('website', out, { recursive: true });
    buildGuides('website', out);
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it('lead only to pages, pictures and places that exist', () => {
    const lost: string[] = [];
    for (const file of globSync('guides/*.html', { cwd: out })) {
      const text = readFileSync(join(out, file), 'utf8');
      for (const [, link] of text.matchAll(/(?:href|src)="(?![a-z]+:|\/)([^"]*)"/g)) {
        const [path, place] = link!.split('#');
        let target = path ? normalize(join(dirname(file), path)) : file;
        if (path && /(^|\/)$|(^|\/)\.\.?\/?$/.test(path)) target = join(target, 'index.html');
        // The server adds the demo shop to the website.
        const root = target.startsWith('demo') ? '.' : out;
        const there =
          existsSync(join(root, target)) &&
          (!place || readFileSync(join(out, target), 'utf8').includes(`id="${place}"`));
        if (!there) lost.push(`${file}: ${link}`);
      }
    }
    expect(lost).toEqual([]);
  });

  it('have titles and descriptions that search results show in full', () => {
    const wide = (text: string) => [...text].reduce((sum, char) => sum + (char > 'ÿ' ? 2 : 1), 0);
    const guides = readGuides('website/guides');
    expect(guides.length).toBeGreaterThan(0);
    const long = guides.filter(({ title, description }) => wide(title) > 65 || wide(description) > 170);
    expect(long.map(({ slug, lang }) => `${slug} (${lang})`)).toEqual([]);
    expect(guides.map(({ title }) => title).filter((title) => title.startsWith('"'))).toEqual([]);
    for (const lang of ['en', 'zh']) {
      const titles = guides.filter((guide) => guide.lang === lang).map(({ title }) => title);
      expect(new Set(titles).size).toBe(titles.length);
    }
  });

  it('say what they are when their address is passed on, and so does every other page of text', () => {
    const one = (text: string, pattern: RegExp) => {
      const found = [...text.matchAll(pattern)].map((match) => match[1]);
      // Exactly one: the page that lends its header to the guides has such lines of its own.
      expect(found).toHaveLength(1);
      return found[0];
    };
    const pages = [
      ...globSync('guides/*.html', { cwd: out }),
      ...globSync('{index,zh,details,services,privacy}*.html', { cwd: out }),
    ];
    expect(pages.length).toBeGreaterThan(11);
    for (const file of pages) {
      const text = readFileSync(join(out, file), 'utf8');
      expect([file, one(text, /<meta property="og:url" content="([^"]*)">/g)]).toEqual([
        file,
        one(text, /<link rel="canonical" href="([^"]*)">/g),
      ]);
      expect(one(text, /<meta property="og:title" content="([^"]*)">/g)).toBeTruthy();
      expect(one(text, /<meta property="og:description" content="([^"]*)">/g)).toBeTruthy();
      const picture = one(text, /<meta property="og:image" content="https:\/\/popbell\.dev\/([^"]*)">/g)!;
      expect(existsSync(join(out, picture))).toBe(true);
      expect(picture).toContain(/lang="zh/.test(text.slice(0, 40)) ? '/zh/' : '/en/');
      if (file.startsWith('guides/')) {
        expect(one(text, /<meta property="og:title" content="([^"]*)">/g)).toBe(
          one(text, /<title>(.*)<\/title>/g),
        );
        expect(one(text, /<meta property="og:description" content="([^"]*)">/g)).toBe(
          one(text, /<meta name="description" content="([^"]*)">/g),
        );
      }
    }
  });

  it('end with the ask box and three ways on, in the words of the menu and of the page about services', () => {
    for (const [file, front, services] of [
      ['add-ai-chat-to-your-website.html', '../', 'services.html'],
      ['add-ai-chat-to-your-website.zh.html', '../zh.html', 'services.zh.html'],
    ]) {
      const text = readFileSync(join(out, 'guides', file!), 'utf8');
      const end = /<aside class="onward">([\s\S]*?)<\/aside>/.exec(text)![1]!;
      expect(end).toContain('data-popbell-ask');
      const links = [...end.matchAll(/<a href="([^"]*)">([^<]+)<\/a>/g)].map(([, href, words]) => [
        href,
        words,
      ]);
      expect(links.map(([href]) => href)).toEqual([`${front}#try`, `${front}#install`, `../${services}`]);
      // The words are read from the pages, so a change of the menu reaches the guides.
      const menu = /<nav aria-label="[^"]*">(.*?)<\/nav>/.exec(text)![1]!;
      expect(menu).toContain(`title="${links[0]![1]}"`);
      expect(menu).toContain(`title="${links[1]![1]}"`);
      const heading = /<h1>(.*?)<\/h1>/.exec(readFileSync(join(out, services!), 'utf8'))![1]!;
      expect(links[2]![1]).toBe(heading.replace(/<[^>]+>/g, ''));
      // The path at the top leads to the group of the guide in the list.
      expect(text).toMatch(
        /<p class="trail"><a href="[^"#]+">[^<]+<\/a><a href="[^"]+#connect">[^<]+<\/a><\/p>/,
      );
    }
  });

  it('leave no Markdown behind', () => {
    const left = globSync(join(out, 'guides/*.html')).flatMap((file) => {
      const text = readFileSync(file, 'utf8').replace(/<(pre|script)\b[\s\S]*?<\/\1>|<code>.*?<\/code>/g, '');
      return text.match(/.{0,30}(\]\(|\*\*|`|\uE000).{0,30}/g) ?? [];
    });
    expect(left).toEqual([]);
  });

  it('are found by the assistant themselves, and not by their line in the list', () => {
    const read = (file: string) =>
      extractHtml(
        readFileSync(join(out, 'guides', file), 'utf8'),
        `https://popbell.example.com/guides/${file}`,
      ).content;
    for (const file of ['index.html', 'index.zh.html']) expect(read(file)).not.toMatch(/DeepSeek|WordPress/);
    expect(read('wordpress-ai-chatbot.html')).toContain('WPCode');
  });

  it('are in the sitemap', () => {
    const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
    for (const file of globSync('guides/*.html', { cwd: out }))
      expect(sitemap).toContain(`/${file.replace(/\/index\.html$/, '/')}</loc>`);
  });

  it('are in llms.txt, which leads only to pages that exist', () => {
    const text = readFileSync(join(out, 'llms.txt'), 'utf8');
    const links = [...text.matchAll(/\]\(https:\/\/popbell\.dev\/([^)]*)\)/g)].map(([, path]) => path!);
    for (const { slug, lang } of readGuides('website/guides'))
      expect(links).toContain(`guides/${slug}${lang === 'zh' ? '.zh' : ''}.html`);
    // The server has the guide for AI agents, whether or not it shows this website.
    const pages = links.filter((path) => !/^agent(\.zh)?\.md$/.test(path));
    expect(pages.filter((path) => !existsSync(join(out, path || 'index.html')))).toEqual([]);
  });

  it('say which file is wrong', () => {
    const dir = mkdtempSync(join(tmpdir(), 'popbell-guide-'));
    mkdirSync(join(dir, 'guides'));
    writeFileSync(join(dir, 'guides/a.md'), '---\ntitle: A\n---\nText');
    expect(() => readGuides(join(dir, 'guides'))).toThrow(/a\.md: Missing: description/);
    rmSync(dir, { recursive: true });
  });
});
