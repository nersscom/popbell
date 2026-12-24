import { parseHeading, sizeOf } from './chunk.ts';
import { type El, find, holding, isBlock, parseHtml, textOf, walk } from './dom.ts';
import { parseWebUrl } from './url.ts';

export interface Extracted {
  title: string;
  description: string;
  /** Markdown whose lines are the page's own text. */
  content: string;
  headings: string[];
  /** Absolute URL, or null. */
  canonical: string | null;
  lang: string;
  noindex: boolean;
  nofollow: boolean;
  /** Absolute http(s) links of the whole page, navigation included. */
  links: Link[];
}

export interface Link {
  url: string;
  /** What the page calls it, on one line. Can be empty. */
  text: string;
}

const MAX_CONTENT = 400_000;
const MAX_LINKS = 2000;
/** The same address again is no new link, but it takes time as well. */
const MAX_LINKS_READ = 20_000;
const MAX_LINK_TEXT = 100;
/** Characters and elements in which the name of a link, or a question in a list, has to end. */
const MAX_SHORT = 1000;

const isHeading = (el: El) => /^h[1-6]$/.test(el.tag);

const BOILERPLATE_TAG = new Set(['nav', 'aside', 'footer', 'dialog', 'button', 'label', 'option']);
const BOILERPLATE_ROLE =
  /^(navigation|banner|contentinfo|complementary|search|dialog|alertdialog|alert|menu|menubar|toolbar|tooltip|status)$/;
const BOILERPLATE_NAME =
  /(^|[\s_-])(cookies?|consent|gdpr|breadcrumbs?|pagination|pager|share|sharing|social|newsletter|subscribe|skip-?(link|nav|to-content)|sr-only|visually-hidden|screen-reader-text|modal|popup|toast|advert(isement)?|ads?|sidebar|side-?nav|site-?(header|footer|nav)|navbar|toc|table-of-contents|related-(posts|articles)|comments?|back-?to-?top|copyright)($|[\s_-])/i;
const INVISIBLE = /display\s*:\s*none|visibility\s*:\s*hidden/i;

export function extractHtml(html: string, url?: string): Extracted {
  const { root, jsonLd } = parseHtml(html);
  const meta = readMeta(root, url);
  const links = readLinks(root, meta.base);
  dropIgnored(root);

  const h1 = find(root, (el) => el.tag === 'h1' && !isHidden(el));
  const heading = h1 ? inline(textOf(h1)) : '';
  const panels = controlledPanels(root);
  const body = find(root, (el) => el.tag === 'body') ?? root;
  const content = render(pickMain(body, panels), panels, jsonLd);
  const title = pageTitle(meta.title, heading, meta.siteName) || url || '';

  return {
    title: title.slice(0, 200),
    description: meta.description,
    // A page rendered by scripts has little text of its own: its description is better than nothing.
    content: content.length < 200 && meta.description ? `${meta.description}\n\n${content}`.trim() : content,
    headings: headingsOf(content),
    canonical: meta.canonical,
    lang: meta.lang,
    noindex: meta.noindex,
    nofollow: meta.nofollow,
    links,
  };
}

/** Headings of a Markdown text without the markers, at most 60. */
export function headingsOf(markdown: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const heading = fence ? null : parseHeading(line);
    if (heading) out.push(heading.text.slice(0, 200));
    if (out.length === 60) break;
  }
  return out;
}

// ------------------------------------------------------------- metadata

function readMeta(root: El, url: string | undefined) {
  const names = new Map<string, string>();
  let title = '';
  let lang = '';
  let canonical = '';
  let base = url;
  walk(root, (el) => {
    const { attrs } = el;
    if (el.tag === 'html') lang ||= attrs.lang ?? '';
    else if (el.tag === 'title') title ||= inline(textOf(el));
    else if (el.tag === 'base' && url && attrs.href) base = parseWebUrl(attrs.href, url)?.href ?? url;
    else if (el.tag === 'link' && attrs.rel?.toLowerCase() === 'canonical') canonical ||= attrs.href ?? '';
    else if (el.tag === 'meta') {
      const name = (attrs.name ?? attrs.property ?? '').toLowerCase();
      // Several robots tags add up.
      if (name === 'robots' || name === 'popbell') {
        names.set('robots', `${names.get('robots') ?? ''},${attrs.content ?? ''}`);
      } else if (name && !names.has(name)) names.set(name, inline(attrs.content ?? ''));
    }
    // Only the head may describe the page: a canonical link inside the body can come from user content.
    return el.tag !== 'body';
  });
  const robots = parseRobotsRules(names.get('robots') ?? '');
  return {
    title: names.get('og:title') && !title ? names.get('og:title')! : title,
    siteName: names.get('og:site_name') ?? '',
    description: (names.get('description') ?? names.get('og:description') ?? '').slice(0, 500),
    canonical: canonical && url ? (parseWebUrl(canonical, url)?.href ?? null) : null,
    lang: lang.toLowerCase(),
    base,
    ...robots,
  };
}

/** Value of a robots meta tag or an X-Robots-Tag header. */
export function parseRobotsRules(value: string): { noindex: boolean; nofollow: boolean } {
  const rules = value.toLowerCase().split(/[\s,;]+/);
  return {
    noindex: rules.includes('noindex') || rules.includes('none'),
    nofollow: rules.includes('nofollow') || rules.includes('none'),
  };
}

function readLinks(root: El, base: string | undefined): Link[] {
  const links = new Map<string, string>();
  if (!base) return [];
  let read = 0;
  walk(root, (el) => {
    if (links.size >= MAX_LINKS || read >= MAX_LINKS_READ) return false;
    const { href, rel } = el.attrs;
    if ((el.tag !== 'a' && el.tag !== 'area') || !href || /\b(nofollow|ugc|sponsored)\b/i.test(rel ?? ''))
      return;
    read++;
    const link = parseWebUrl(href, base);
    if (link) {
      link.hash = '';
      const text =
        links.get(link.href) || inline(textOf(el, MAX_SHORT)) || inline(el.attrs['aria-label'] ?? '');
      links.set(link.href, text.slice(0, MAX_LINK_TEXT));
    }
  });
  return [...links].map(([url, text]) => ({ url, text }));
}

/** "Refund policy - Shop" is "Refund policy" when the page or its heading says so. */
function pageTitle(title: string, heading: string, siteName: string): string {
  if (!title || (heading && title === siteName)) return heading;
  const parts = title
    .split(/\s+[|\-–—·»«:]\s+|\s*[|_｜]\s*|(?<=\p{Script=Han})\s*[-–—]\s*(?=\p{Script=Han})/u)
    .filter(Boolean);
  if (parts.length < 2) return title;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (heading && parts.some((part) => same(part, heading))) return heading;
  const rest = parts.filter((part) => !same(part, siteName));
  return siteName && rest.length > 0 && rest.length < parts.length ? rest.join(' - ') : title;
}

// ------------------------------------------------------------- main content

/** What the owner has marked is not read, by the widget in the browser as little as here. */
function dropIgnored(root: El): void {
  walk(root, (el) => {
    el.children = el.children.filter(
      (child) => typeof child === 'string' || !('data-popbell-ignore' in child.attrs),
    );
  });
}

function isHidden(el: El): boolean {
  const { attrs } = el;
  return (
    ('hidden' in attrs && attrs.hidden !== 'until-found') ||
    attrs['aria-hidden'] === 'true' ||
    (attrs.style !== undefined && INVISIBLE.test(attrs.style))
  );
}

/** Collapsed accordion and tab panels are hidden, yet a click away: ids that a control on the page points to. */
function controlledPanels(root: El): Set<string> {
  const ids = new Set<string>();
  walk(root, (el) => {
    const { role, 'aria-controls': target, 'aria-haspopup': popup } = el.attrs;
    if (el.tag === 'nav' || el.tag === 'header') return false;
    if (target && !popup && (role === 'tab' || 'aria-expanded' in el.attrs)) ids.add(target);
  });
  return ids;
}

/** `headed`: the elements that hold a heading. */
function isBoilerplate(el: El, panels: Set<string>, headed: Set<El>): boolean {
  const { tag, attrs } = el;
  if (BOILERPLATE_TAG.has(tag) || (attrs.role && BOILERPLATE_ROLE.test(attrs.role))) return true;
  if (isHidden(el) && !panels.has(attrs.id ?? '')) return true;
  return tag === 'header' && !headed.has(el);
}

interface Size {
  text: number;
  linked: number;
  /** Number of links. */
  links: number;
}

/** <main>, else the only <article>, else the body without the parts that look like navigation. */
function pickMain(body: El, panels: Set<string>): El {
  const sizes = new Map<El, Size>();
  const total = measure(body, panels, holding(body, isHeading), sizes);
  const candidates: El[] = [];
  const articles: El[] = [];
  walk(body, (el) => {
    if (!sizes.has(el)) return false;
    if (el.tag === 'main' || el.attrs.role === 'main') candidates.push(el);
    if (el.tag === 'article') {
      articles.push(el);
      return false;
    }
  });
  if (articles.length === 1) candidates.push(articles[0]!);
  const main = candidates.find((el) => sizes.get(el)!.text >= Math.max(80, total.text * 0.3));
  const root = main ?? body;
  const limit = sizes.get(root)?.text ?? 0;

  walk(root, (el) => {
    if (el.tag === 'pre') {
      // Highlighters wrap identifiers in buttons. Only one directly in the block is a "copy" button.
      el.children = el.children.filter((child) => typeof child === 'string' || child.tag !== 'button');
      return false;
    }
    el.children = el.children.filter((child) => {
      if (typeof child === 'string') return true;
      const size = sizes.get(child);
      if (!size) return child.tag === 'br' || child.tag === 'hr';
      const name = `${child.attrs.class ?? ''} ${child.attrs.id ?? ''}`;
      // The name alone is weak evidence: "has-sidebar" may well sit on the wrapper of everything.
      if (isBlock(child.tag) && size.text < limit * 0.4 && BOILERPLATE_NAME.test(name)) return false;
      if (main || !isBlock(child.tag) || isHeading(child)) return true;
      const linkList = size.linked > size.text * 0.7 && size.links >= 4 && size.text < limit * 0.5;
      return !linkList && !(child.tag === 'header' && size.text < limit * 0.2 && size.links >= 3);
    });
  });
  return root;
}

/** Visible text and link text per element. Elements left out of the map are boilerplate. */
function measure(el: El, panels: Set<string>, headed: Set<El>, sizes: Map<El, Size>): Size {
  const size: Size = { text: 0, linked: 0, links: 0 };
  for (const child of el.children) {
    if (typeof child === 'string') size.text += child.trim().length;
    else if (!isBoilerplate(child, panels, headed) || isAccordionButton(child, el)) {
      const inner = measure(child, panels, headed, sizes);
      size.text += inner.text;
      size.linked += inner.linked;
      size.links += inner.links;
    }
  }
  if (el.tag === 'a') {
    size.linked = size.text;
    size.links++;
  }
  sizes.set(el, size);
  return size;
}

/** The question of an accordion is often a button. */
function isAccordionButton(el: El, parent: El): boolean {
  if (el.tag !== 'button' || isHidden(el)) return false;
  return (
    /^(h[1-6]|summary|dt)$/.test(parent.tag) || ('aria-expanded' in el.attrs && !el.attrs['aria-haspopup'])
  );
}

// ------------------------------------------------------------- Markdown

/** Text on one line. */
export function inline(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function render(root: El, panels: Set<string>, jsonLd: string[]): string {
  const blocks: string[] = [];
  let line = '';
  let length = 0;
  let level = 1;
  /** Number of blocks before each element that is open. */
  const starts: number[] = [];
  const headed = holding(root, isHeading);
  const tabled = holding(root, (el) => el.tag === 'table');

  /** A caption that waits for the first text below its heading. */
  let caption = '';

  const add = (block: string) => {
    // Responsive pages often carry the same block twice.
    if (!block || block === blocks.at(-1) || length >= MAX_CONTENT) return;
    if (caption && !block.startsWith('#')) {
      blocks.push(caption);
      caption = '';
    }
    blocks.push(block.slice(0, MAX_CONTENT - length));
    length += block.length;
  };
  const flush = (prefix = '') => {
    const text = line.split('\n').map(inline).filter(Boolean).join('\n');
    line = '';
    if (text) add(prefix + text);
  };

  const children = (el: El, list: string) => {
    for (const child of el.children) {
      if (typeof child === 'string') line += child.replace(/\s+/g, ' ');
      else visit(child, el, list);
    }
  };

  const heading = (el: El, depth: number) => {
    flush();
    const text = inline(textOf(el));
    level = depth;
    if (!text) return;
    // A caption above a heading belongs to what follows: the only text so far of a block that holds the heading too.
    const isFirst = starts.includes(blocks.length - 1) && !blocks.at(-2)?.startsWith('#');
    if (isFirst && isCaption(blocks.at(-1)!)) caption = blocks.pop()!;
    add(`${'#'.repeat(depth)} ${text.slice(0, 200)}`);
  };

  const visit = (el: El, parent: El, list: string) => {
    const { tag, attrs } = el;
    if (isAccordionButton(el, parent)) {
      const text = inline(textOf(el));
      if (text.length >= 4) add(`${'#'.repeat(Math.min(level + 1, 6))} ${text}`);
      return;
    }
    if (isBoilerplate(el, panels, headed) || tag === 'title') return;
    if (isHeading(el)) return heading(el, Number(tag[1]));
    if (tag === 'br') line += '\n';
    else if (tag === 'a') {
      children(el, list);
      // The address behind "Write to us" is what a visitor needs.
      const direct = /^(?:mailto|tel):([^?]+)/i.exec(attrs.href ?? '')?.[1];
      if (direct && !textOf(el, MAX_SHORT).includes(direct)) line += ` (${direct})`;
    } else if (tag === 'pre') {
      flush();
      const code = textOf(el).replace(/^\n+/, '').trimEnd();
      if (code) add(`\`\`\`\n${code.replace(/```/g, "'''")}\n\`\`\``);
    } else if (tag === 'table') {
      flush();
      // A table that holds headings or other tables is only used for layout.
      const rows = headed.has(el) || tabled.has(el) ? null : tableRows(el);
      const title = rows && find(el, (child) => child.tag === 'caption');
      if (title) add(inline(textOf(title)));
      if (rows) add(rows);
      else children(el, list);
      flush();
    } else if (tag === 'details') {
      flush();
      const summary = el.children.find((c): c is El => typeof c !== 'string' && c.tag === 'summary');
      const outer = level;
      if (summary) heading(summary, Math.min(outer + 1, 6));
      for (const child of el.children) {
        if (typeof child === 'string') line += child;
        else if (child !== summary) visit(child, el, list);
      }
      flush();
      level = outer;
    } else if (tag === 'ul' || tag === 'ol') {
      flush(list);
      let n = 1;
      const indent = list ? `${' '.repeat(Math.min(list.search(/\S|$/) + 2, 8))}` : '';
      for (const child of el.children) {
        if (typeof child === 'string') continue;
        const marker = `${indent}${tag === 'ol' ? `${n++}.` : '-'} `;
        visitItem(child, el, marker);
      }
    } else if (tag === 'dt') {
      flush();
      const question = inline(textOf(el, MAX_SHORT));
      if (/[?？]$/.test(question)) return add(`${'#'.repeat(Math.min(level + 1, 6))} ${question}`);
      children(el, '');
      line += '\n';
    } else if (tag === 'dd') {
      children(el, '');
      flush();
    } else if (isBlock(tag)) {
      flush(list);
      starts.push(blocks.length);
      children(el, list);
      flush(list);
      starts.pop();
    } else {
      children(el, list);
      if (/\binline-block\b|\b(tag|badge|label|chip)\b/i.test(attrs.class ?? '')) line += ' ';
    }
  };

  const visitItem = (el: El, parent: El, marker: string) => {
    if (el.tag !== 'li') return visit(el, parent, '');
    if (isBoilerplate(el, panels, headed)) return;
    // Items with headings are cards, not list entries.
    if (headed.has(el)) {
      flush();
      children(el, '');
      return flush();
    }
    children(el, marker);
    flush(marker);
  };

  children(root, '');
  flush();
  for (const { question, answer } of faqEntries(jsonLd)) {
    if (!blocks.some((block) => block.includes(question))) add(`## ${question}\n\n${answer}`);
  }
  return joinBlocks(blocks);
}

function isCaption(block: string): boolean {
  return !/^(#|```| *(-|\d+\.) )|\n|[。！？.!?:：;；]$/.test(block) && sizeOf(block) <= 20;
}

/** List items stay together, everything else is a paragraph of its own. */
function joinBlocks(blocks: string[]): string {
  const isItem = (block: string) => /^ *(-|\d+\.) /.test(block);
  return blocks
    .map((block, i) => (i === 0 ? '' : isItem(block) && isItem(blocks[i - 1]!) ? '\n' : '\n\n') + block)
    .join('');
}

/** One line per row, cells separated by " | ". Null for a table that has only one column. */
function tableRows(table: El): string | null {
  const rows: string[] = [];
  let widest = 0;
  walk(table, (el) => {
    if (el.tag !== 'tr') return true;
    const cells = el.children.filter(
      (c): c is El => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th'),
    );
    const texts = cells.map((cell) => inline(textOf(cell)));
    widest = Math.max(widest, texts.length);
    if (texts.some(Boolean)) rows.push(texts.join(' | '));
    return false;
  });
  return widest < 2 || rows.length === 0 ? null : rows.join('\n');
}

/** Question and answer pairs of schema.org FAQPage data. */
function faqEntries(jsonLd: string[]): { question: string; answer: string }[] {
  const out: { question: string; answer: string }[] = [];
  let budget = 5000;
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object' || out.length >= 100 || budget-- <= 0) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const {
      '@type': type,
      name,
      acceptedAnswer,
      '@graph': graph,
      mainEntity,
    } = node as Record<string, unknown>;
    if (type === 'Question' && typeof name === 'string') {
      const first = Array.isArray(acceptedAnswer) ? acceptedAnswer[0] : acceptedAnswer;
      const answer = (first as { text?: unknown } | undefined)?.text;
      if (typeof answer === 'string') {
        const { root } = parseHtml(answer.slice(0, 20_000));
        const entry = {
          question: inline(textOf(parseHtml(name).root)).slice(0, 200),
          answer: inline(textOf(root)),
        };
        if (entry.question && entry.answer) out.push(entry);
      }
    }
    visit(graph);
    visit(mainEntity);
  };
  for (const text of jsonLd.slice(0, 20)) {
    try {
      visit(JSON.parse(text));
    } catch {
      // Broken structured data is common and not worth a warning.
    }
  }
  return out;
}
