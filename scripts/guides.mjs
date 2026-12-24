/**
 * The guides of the website: website/guides/<name>.md in English and <name>.zh.md in Chinese become pages with the
 * header and the footer of website/details.html, with one page per language that lists them all.
 *
 * A guide begins with lines between two "---": title, description, group (one of GROUPS), order (within the group),
 * updated (YYYY-MM-DD), and `heading` if the page should be headed by something other than its title.
 */
import { appendFileSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { escapeHtml, frontMatter, inline, render } from './markdown.mjs';
import { sizeOf } from './webp.mjs';

const HOME = 'https://popbell.dev';

const TEXTS = {
  en: {
    locale: 'en',
    template: 'details.html',
    index: 'index.html',
    title: 'Guides to Popbell: setup, integration and daily use',
    heading: 'Guides',
    description:
      'How to install Popbell, add it to a website, app or WeChat mini program, build its knowledge base, and decide whether it fits your business.',
    all: 'All guides',
    contents: 'On this page',
    updated: 'Last checked: ',
    next: 'More on this subject',
    front: 'index.html',
    services: 'services.html',
    groups: {
      choose: 'Before you decide',
      start: 'Installation',
      connect: 'Websites and apps',
      knowledge: 'The knowledge base',
      daily: 'Leads and daily work',
      safety: 'Data, costs and abuse',
    },
  },
  zh: {
    locale: 'zh-CN',
    template: 'details.zh.html',
    index: 'index.zh.html',
    title: 'Popbell 使用指南：安装、接入和日常使用',
    heading: '使用指南',
    description: '怎么安装 Popbell，怎么接到网站、App 和微信小程序，怎么建知识库，以及它适不适合你的业务。',
    all: '全部指南',
    contents: '本页目录',
    updated: '核对日期：',
    next: '同类指南',
    front: 'zh.html',
    services: 'services.zh.html',
    groups: {
      choose: '决定之前',
      start: '安装',
      connect: '网站和 App 接入',
      knowledge: '知识库',
      daily: '线索和日常工作',
      safety: '数据、费用和防滥用',
    },
  },
};
export const GROUPS = Object.keys(TEXTS.en.groups);
const FIELDS = ['title', 'description', 'group', 'order', 'updated'];

/** All guides of a folder, in the order of the list. */
export function readGuides(dir) {
  const guides = globSync('*.md', { cwd: dir }).map((file) => {
    const slug = basename(file, '.md').replace(/\.zh$/, '');
    try {
      const { data, body } = frontMatter(readFileSync(join(dir, file), 'utf8'));
      const missing = FIELDS.filter((name) => !data[name]);
      if (missing.length) throw new Error(`Missing: ${missing.join(', ')}`);
      if (!GROUPS.includes(data.group)) throw new Error(`There is no group "${data.group}"`);
      if (!/^\d{4}-\d\d-\d\d$/.test(data.updated)) throw new Error('"updated" is not a date');
      if (!/^[a-z0-9-]+$/.test(slug) || slug === 'index') throw new Error('This name cannot be an address');
      const { title = '', description = '', group, updated, heading = title } = data;
      const lang = file.endsWith('.zh.md') ? 'zh' : 'en';
      return { title, description, group, updated, heading, order: Number(data.order), body, slug, lang };
    } catch (error) {
      throw new Error(`${dir}/${file}: ${error.message}`, { cause: error });
    }
  });
  const place = ({ group, order }) => GROUPS.indexOf(group) * 1000 + order;
  return guides.sort((a, b) => place(a) - place(b) || a.slug.localeCompare(b.slug));
}

const fileOf = (slug, lang) => (lang === 'zh' ? `${slug}.zh.html` : `${slug}.html`);
const addressOf = (file) => `${HOME}/guides/${file === 'index.html' ? '' : file}`;

function replaceOnce(text, pattern, replacement) {
  if (!pattern.test(text)) throw new Error(`The page that lends its header has nothing like ${pattern}`);
  return text.replace(pattern, () => replacement);
}

/**
 * What a chat or a social network shows when somebody passes the address on. The picture is the one of the front page.
 */
const shareTags = ({ lang, file, title, description, article }) =>
  [
    ['og:type', article ? 'article' : 'website'],
    ['og:title', title],
    ['og:description', description],
    ['og:image', `${HOME}/images/${lang}/share.png`],
    ['og:url', addressOf(file)],
  ]
    .map(([name, content]) => `<meta property="${name}" content="${escapeHtml(content)}">\n`)
    .join('')
    .concat('<meta name="twitter:card" content="summary_large_image">');

/** Puts `main` between the header and the footer of a page one folder up. `other`: the same in the other language. */
function page(template, { lang, file, other, title, description, main, data }) {
  const link = (language, target) =>
    `<link rel="alternate" hreflang="${language}" href="${addressOf(target)}">`;
  const otherLang = lang === 'zh' ? 'en' : 'zh';
  const alternates = other.same ? `${link(lang, file)}\n${link(otherLang, other.file)}\n` : '';
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  let html = template
    .replace(/<link rel="alternate"[^>]*>\n/g, '')
    // The page that lends its header describes itself to those who share it. A guide says its own.
    .replace(/<meta (property="og:|name="twitter:)[^>]*>\n/g, '')
    .replaceAll(' aria-current="page"', '')
    .replace(/(href|src)="(?![a-z]+:|\/|#)(?:\.\/)?([^"]*)"/g, '$1="../$2"');
  html = replaceOnce(html, /<title>.*<\/title>/, `<title>${escapeHtml(title)}</title>`);
  html = replaceOnce(
    html,
    /<meta name="description"[^>]*>/,
    `<meta name="description" content="${escapeHtml(description)}">`,
  );
  html = replaceOnce(
    html,
    /<link rel="canonical"[^>]*>/,
    `${alternates}<link rel="canonical" href="${addressOf(file)}">\n${shareTags({ lang, file, title, description, article: data['@type'] === 'TechArticle' })}\n<script type="application/ld+json">${json}</script>`,
  );
  html = replaceOnce(
    html,
    /<a href="[^"]*" lang="\w+" hreflang="\w+">/,
    `<a href="${other.file}" lang="${otherLang}" hreflang="${otherLang}">`,
  );
  html = html.replace(
    /<a href="\.\.\/guides\/[^>]*/,
    (tag) => `${tag} aria-current="${data['@type'] === 'CollectionPage' ? 'page' : 'true'}"`,
  );
  return replaceOnce(html, /<main[\s\S]*<\/main>/, main);
}

const listOf = (guides) =>
  `<ul class="guides">\n${guides
    .map(
      ({ slug, lang, title, description }) =>
        `<li><a href="${fileOf(slug, lang)}">${escapeHtml(title)}</a><p>${escapeHtml(description)}</p></li>`,
    )
    .join('\n')}\n</ul>`;

/** A list of one place leads nowhere, so there is none. */
const contents = (label, items) =>
  items.length > 1
    ? `<nav class="page-nav" aria-label="${label}">${items.map(({ id, text }) => `<a href="#${id}">${inline(text)}</a>`).join('')}</nav>`
    : '';

/** One piece of a page that others write, so that its words stay in one place. */
function borrow(html, pattern, from) {
  const found = pattern.exec(html);
  if (!found) throw new Error(`${from} has nothing like ${pattern}`);
  return found[1].replace(/<[^>]+>/g, '');
}

/**
 * The end of every guide: the ask box of the assistant, which answers from the guides too and marks the sentence it
 * read, and the three ways on. The words are those of the menu, of the front page and of the page about services.
 */
function onward(website, texts, template) {
  const front = readFileSync(join(website, texts.front), 'utf8');
  const services = readFileSync(join(website, texts.services), 'utf8');
  const home = texts.front === 'index.html' ? '../' : `../${texts.front}`;
  const title = (place) =>
    borrow(template, new RegExp(`href="[^"]*#${place}" title="([^"]+)"`), texts.template);
  const placeholder = borrow(front, /data-popbell-ask data-placeholder="([^"]+)"/, texts.front);
  const links = [
    [`${home}#try`, title('try')],
    [`${home}#install`, title('install')],
    [`../${texts.services}`, borrow(services, /<h1>(.*?)<\/h1>/, texts.services)],
  ];
  return `<aside class="onward">
<div data-popbell-ask data-placeholder="${placeholder}" data-suggestions="off"></div>
<p class="more">${links.map(([href, text]) => `<a href="${href}">${text}</a>`).join('')}</p>
</aside>`;
}

/** Writes the pages to `out`/guides and adds them to the sitemap and to llms.txt there. */
export function buildGuides(website, out) {
  const guides = readGuides(join(website, 'guides'));
  if (!guides.length) return;
  mkdirSync(join(out, 'guides'), { recursive: true });
  const addresses = [];
  const write = (file, html) => {
    writeFileSync(join(out, 'guides', file), html);
    addresses.push(addressOf(file));
  };

  for (const [lang, texts] of Object.entries(TEXTS)) {
    const mine = guides.filter((guide) => guide.lang === lang);
    const otherIndex = TEXTS[lang === 'zh' ? 'en' : 'zh'].index;
    const template = readFileSync(join(website, texts.template), 'utf8');
    const groups = GROUPS.map((id) => ({
      id,
      text: texts.groups[id],
      guides: mine.filter(({ group }) => group === id),
    })).filter((group) => group.guides.length);

    const end = onward(website, texts, template);
    const indexHref = texts.index === 'index.html' ? './' : texts.index;

    write(
      texts.index,
      page(template, {
        lang,
        file: texts.index,
        other: { file: otherIndex, same: true },
        title: texts.title,
        description: texts.description,
        data: {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: texts.title,
          inLanguage: texts.locale,
        },
        // The assistant leaves the list out. A question about DeepSeek has to find the guide and not the line about it.
        main: `<main id="main" class="wrap page">
<div class="page-top">
<h1>${texts.heading}</h1>
<p>${escapeHtml(texts.description)}</p>
</div>
${contents(texts.contents, groups)}
<div class="text shelf" data-popbell-ignore>
${groups.map((group) => `<section id="${group.id}">\n<h2>${group.text}</h2>\n${listOf(group.guides)}\n</section>`).join('\n')}
</div>
</main>`,
      }),
    );

    for (const guide of mine) {
      const file = fileOf(guide.slug, lang);
      const twin = guides.some(({ slug, lang: language }) => slug === guide.slug && language !== lang);
      const picture = (src, alt) => {
        const { width, height } = sizeOf(readFileSync(join(website, src)));
        // A screenshot has two pixels for each one of the page. On a phone it is too small to read: the link opens it
        // alone, where it can be enlarged.
        return `<figure class="shot"><a href="../${src}"><img src="../${src}" width="${width / 2}" height="${height / 2}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"></a></figure>`;
      };
      let body;
      try {
        body = render(guide.body, { picture });
      } catch (error) {
        throw new Error(`${website}/guides/${guide.slug} (${lang}): ${error.message}`, { cause: error });
      }
      const more = mine.filter((it) => it.group === guide.group && it !== guide);
      write(
        file,
        page(template, {
          lang,
          file,
          other: {
            file: twin ? fileOf(guide.slug, lang === 'zh' ? 'en' : 'zh') : otherIndex,
            same: twin,
          },
          title: `${guide.title} · Popbell`,
          description: guide.description,
          data: {
            '@context': 'https://schema.org',
            '@type': 'TechArticle',
            headline: guide.title,
            description: guide.description,
            dateModified: guide.updated,
            inLanguage: texts.locale,
            mainEntityOfPage: addressOf(file),
            publisher: { '@type': 'Organization', name: 'Popbell', url: `${HOME}/` },
          },
          // The other guides and the ways on are asides: the assistant reads a guide without them, so it never
          // gives the sentence about another guide as a source on this one.
          main: `<main id="main" class="wrap page">
<div class="page-top">
<p class="trail"><a href="${indexHref}">${texts.all}</a><a href="${indexHref}#${guide.group}">${texts.groups[guide.group]}</a></p>
<h1>${escapeHtml(guide.heading)}</h1>
<p>${escapeHtml(guide.description)}</p>
</div>
${contents(texts.contents, body.headings)}
<article class="text guide">
${body.html}
<p class="checked">${texts.updated}<time datetime="${guide.updated}">${guide.updated}</time></p>
${more.length ? `<aside class="shelf">\n<h2>${texts.next}</h2>\n${listOf(more)}\n</aside>` : ''}
${end}
</article>
</main>`,
        }),
      );
    }
  }

  const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
  const entries = addresses.map((address) => `<url><loc>${address}</loc></url>\n`).join('');
  writeFileSync(join(out, 'sitemap.xml'), sitemap.replace('</urlset>', `${entries}</urlset>`));

  // For AI agents that look for a summary of the website, see https://llmstxt.org.
  const lists = Object.entries(TEXTS).map(([lang, texts]) => {
    const lines = guides
      .filter((guide) => guide.lang === lang)
      .map((it) => `- [${it.title}](${addressOf(fileOf(it.slug, lang))}): ${it.description}\n`);
    return `\n## ${texts.heading}\n\n${lines.join('')}`;
  });
  appendFileSync(join(out, 'llms.txt'), lists.join(''));
}
