import type { PageContext } from '../shared/api.ts';
import { isPrivateParam } from '../shared/private-params.ts';

const MAX_EXCERPT = 4000;
const MAX_HEADINGS = 12;
/** Enough for any real article; stops runaway pages. */
const MAX_WALK = 300_000;

const SKIP_TAGS = new Set(
  (
    'SCRIPT STYLE NOSCRIPT TEMPLATE SVG MATH IFRAME OBJECT CANVAS VIDEO AUDIO NAV FOOTER ASIDE DIALOG ' +
    'INPUT TEXTAREA SELECT OPTION BUTTON'
  ).split(' '),
);
const SKIP_ROLES = /^(navigation|banner|contentinfo|search|dialog|alertdialog|menu|menubar|tablist|toolbar)$/;
const INLINE = new Set(
  'A ABBR B BDI BDO CITE CODE DEL DFN EM FONT I INS KBD LABEL MARK Q S SAMP SMALL SPAN STRONG SUB SUP TIME U VAR'.split(
    ' ',
  ),
);
export interface Block {
  text: string;
  el: Element;
}

export interface PageText {
  blocks: Block[];
  headings: string[];
}

/** Text that is about something other than the page, or that a visitor may have typed. */
export function isSkipped(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (SKIP_TAGS.has(tag)) return true;
  if (tag === 'FORM') return !el.querySelector('main,article,h1');
  if (tag === 'HEADER') return !el.querySelector('h1');
  if (
    el.hasAttribute('data-popbell-ignore') ||
    el.hasAttribute('data-popbell-ask') ||
    el.hasAttribute('hidden')
  )
    return true;
  if (el.getAttribute('aria-hidden') === 'true' || SKIP_ROLES.test(el.getAttribute('role') ?? ''))
    return true;
  if (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false') return true;
  return /cookie|consent|gdpr/i.test(`${el.id} ${el.getAttribute('class') ?? ''}`);
}

export function readText(root: Element, isVisible: (el: Element) => boolean = () => true): PageText {
  const blocks: Block[] = [];
  const headings: string[] = [];
  let text = '';
  let total = 0;
  const flush = (el: Element) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    text = '';
    if (clean) blocks.push({ text: clean, el });
    return clean;
  };
  const walk = (el: Element) => {
    for (const node of Array.from(el.childNodes)) {
      if (total > MAX_WALK) return;
      if (node.nodeType === 3) {
        const value = node.textContent ?? '';
        total += value.length;
        text += value;
      } else if (node.nodeType === 1) {
        const child = node as Element;
        const tag = child.tagName.toUpperCase();
        if (tag === 'BR') text += ' ';
        if (isSkipped(child) || !isVisible(child)) continue;
        if (INLINE.has(tag)) {
          walk(child);
          continue;
        }
        flush(el);
        walk(child);
        const own = flush(child);
        if (/^H[1-3]$/.test(tag) && own && headings.length < MAX_HEADINGS) headings.push(own.slice(0, 120));
      }
    }
  };
  walk(root);
  flush(root);
  return { blocks, headings };
}

/** On a long page, keep the beginning (what it is about) and the part the visitor is looking at. */
export function pickExcerpt(texts: string[], focus: number, max = MAX_EXCERPT): string {
  const all = texts.join('\n');
  if (all.length <= max) return all;
  const lead = all.slice(0, Math.floor(max * 0.3));
  let offset = 0;
  for (let i = 0; i < focus; i++) offset += texts[i]!.length + 1;
  if (offset <= lead.length) return all.slice(0, max);
  const room = max - lead.length - 3;
  const start = Math.min(offset, all.length - room);
  return `${lead}\n…\n${all.slice(start, start + room)}`;
}

/** The address without fragment and without parameters that look like credentials. */
export function cleanUrl(href: string): string {
  const url = new URL(href);
  // Hash routers keep the page in the fragment.
  if (!/^#!?\//.test(url.hash)) url.hash = '';
  url.username = '';
  url.password = '';
  for (const [name, value] of Array.from(url.searchParams)) {
    if (isPrivateParam(name, value)) url.searchParams.delete(name);
  }
  return url.href;
}

function mainContent(): Element {
  const main = document.querySelector('main,[role=main]');
  if (main && (main.textContent ?? '').trim().length > 80) return main;
  const articles = document.querySelectorAll('article');
  return articles.length === 1 ? articles[0]! : document.body;
}

/** Page identity without its text: sent on boot and after navigation. */
export function describePage(vars?: Record<string, string>): PageContext {
  const { headings } = readText(mainContent());
  return {
    url: cleanUrl(location.href),
    title: (document.title || headings[0] || '').trim().slice(0, 200),
    headings,
    ...(vars && Object.keys(vars).length ? { vars } : {}),
  };
}

/** Everything the assistant may know about the page. Only sent together with a question. */
export function readPage(vars?: Record<string, string>, selection?: string): PageContext {
  const { blocks, headings } = readText(
    mainContent(),
    (el) => el.getClientRects().length > 0 || isContents(el),
  );
  const focus = blocks.findIndex((b) => b.el.getBoundingClientRect().bottom > 80);
  const page = describePage(vars);
  page.headings = headings;
  page.excerpt = pickExcerpt(
    blocks.map((b) => b.text),
    Math.max(0, focus),
  );
  if (selection) page.selection = selection.slice(0, 1000);
  return page;
}

const isContents = (el: Element) => getComputedStyle(el).display === 'contents';
