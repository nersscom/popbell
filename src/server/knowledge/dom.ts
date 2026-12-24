/**
 * A small HTML tree for text extraction. General parsers repair mis-nested markup in quadratic time: 250 kB of
 * unclosed <div> kept node-html-parser busy for 36 seconds, which is an outage when the page belongs to someone else.
 * This one makes a single pass, caps depth and size, and leaves out everything that is never text.
 */
import { decodeEntities } from './entities.ts';

export interface El {
  tag: string;
  attrs: Record<string, string>;
  children: (El | string)[];
  parent: El | null;
}

export interface Doc {
  root: El;
  /** Contents of <script type="application/ld+json">. */
  jsonLd: string[];
}

const MAX_INPUT = 5_000_000;
const MAX_NODES = 300_000;
const MAX_DEPTH = 200;

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
/** Their content is never parsed. Everything but the title is dropped as well. */
const RAW = new Set(
  'script style template noscript iframe object textarea svg canvas video audio select datalist math title'.split(
    ' ',
  ),
);
const BLOCK = new Set(
  `address article aside blockquote details dialog dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6
  header hr li main nav ol p pre section table ul`.split(/\s+/),
);
const TABLE = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);
/** Tags whose end tag may be left out: opening the key closes these, up to the nearest boundary. */
const CLOSES: Record<string, { close: string[]; within: string[] }> = {
  li: { close: ['li'], within: ['ul', 'ol', 'menu'] },
  dt: { close: ['dt', 'dd'], within: ['dl'] },
  dd: { close: ['dt', 'dd'], within: ['dl'] },
  tr: { close: ['tr', 'td', 'th'], within: ['table'] },
  td: { close: ['td', 'th'], within: ['tr', 'table'] },
  th: { close: ['td', 'th'], within: ['tr', 'table'] },
  tbody: { close: ['thead', 'tbody', 'tr'], within: ['table'] },
  tfoot: { close: ['thead', 'tbody', 'tr'], within: ['table'] },
};
const ATTRS =
  /^(data-popbell-ignore|id|class|role|href|rel|name|property|content|hidden|style|lang|charset|open|type|aria-[a-z]+)$/;

export function parseHtml(input: string): Doc {
  const html = input.length > MAX_INPUT ? input.slice(0, MAX_INPUT) : input;
  const root: El = { tag: '#root', attrs: {}, children: [], parent: null };
  const jsonLd: string[] = [];
  let current = root;
  let depth = 0;
  let nodes = 0;
  /** For each tag the depths of its open elements, outermost first. Looking them up saves a walk up for every tag. */
  const open = new Map<string, number[]>();

  const text = (value: string) => {
    if (value) current.children.push(decodeEntities(value));
    nodes++;
  };
  const pop = () => {
    open.get(current.tag)!.pop();
    current = current.parent!;
    depth--;
  };
  /** Closes the outermost open element named in `close`, without leaving an element named in `within`. */
  const closeWithin = (close: string[], within: string[], nearest = false) => {
    const border = Math.max(0, ...within.map((tag) => open.get(tag)?.at(-1) ?? 0));
    let target = 0;
    for (const tag of close) {
      const depths = open.get(tag) ?? [];
      for (let i = depths.length - 1; i >= 0 && depths[i]! > border; i--) {
        if (target === 0 || depths[i]! > target === nearest) target = depths[i]!;
        if (nearest) break;
      }
    }
    if (target > 0) while (depth >= target) pop();
  };

  let pos = 0;
  while (pos < html.length && nodes < MAX_NODES) {
    const lt = html.indexOf('<', pos);
    if (lt < 0) {
      text(html.slice(pos));
      break;
    }
    if (lt > pos) text(html.slice(pos, lt));
    const next = html[lt + 1] ?? '';

    if (next === '!' || next === '?') {
      const comment = html.startsWith('<!--', lt);
      const end = html.indexOf(comment ? '-->' : '>', lt + 2);
      if (end < 0) break;
      pos = end + (comment ? 3 : 1);
      continue;
    }
    if (next === '/') {
      const end = html.indexOf('>', lt);
      if (end < 0) break;
      const tag = html
        .slice(lt + 2, Math.min(end, lt + 40))
        .trim()
        .toLowerCase();
      if (tag === 'br' || tag === 'p') current.children.push('\n');
      if (open.get(tag)?.length) closeWithin([tag], TABLE.has(tag) ? [] : ['td', 'th'], true);
      pos = end + 1;
      continue;
    }
    if (!/[a-z]/i.test(next)) {
      text('<');
      pos = lt + 1;
      continue;
    }

    const { tag, attrs, end, selfClosed } = readTag(html, lt + 1);
    pos = end;
    nodes++;
    const el: El = { tag, attrs, children: [], parent: current };

    if (RAW.has(tag)) {
      if (selfClosed && tag !== 'script' && tag !== 'title') continue;
      const closing = new RegExp(`</${tag}\\b`, 'gi');
      closing.lastIndex = pos;
      const stop = closing.exec(html)?.index ?? html.length;
      const raw = html.slice(pos, stop);
      const gt = html.indexOf('>', stop);
      pos = gt < 0 ? html.length : gt + 1;
      if (tag === 'script' && /ld\+json/i.test(attrs.type ?? '')) jsonLd.push(raw);
      if (tag === 'title') {
        el.children.push(decodeEntities(raw));
        current.children.push(el);
      }
      continue;
    }
    if (BLOCK.has(tag) && open.get('p')?.length)
      closeWithin(['p'], ['td', 'th', 'button', 'li', 'div', 'section', 'dd']);
    const rule = CLOSES[tag];
    if (rule) closeWithin(rule.close, rule.within);
    el.parent = current;
    current.children.push(el);
    // Past the depth cap elements become siblings: their text is still read.
    if (VOID.has(tag) || depth >= MAX_DEPTH) continue;
    current = el;
    depth++;
    const depths = open.get(tag);
    if (depths) depths.push(depth);
    else open.set(tag, [depth]);
  }
  return { root, jsonLd };
}

/** Reads the tag whose name begins at `start`. Attributes that `keep` does not match are left out. */
export function readTag(html: string, start: number, keep = ATTRS, maxValue = 4096) {
  const nameEnd = scan(html, start, (c) => c === '>' || c === '/' || c <= ' ');
  const tag = html.slice(start, Math.min(nameEnd, start + 40)).toLowerCase();
  const attrs: Record<string, string> = {};
  let pos = nameEnd;
  for (;;) {
    pos = scan(html, pos, (c) => c > ' ' && c !== '/');
    if (pos >= html.length || html[pos] === '>') break;
    const keyEnd = scan(html, pos + 1, (c) => c === '=' || c === '>' || c === '/' || c <= ' ');
    const key = html.slice(pos, Math.min(keyEnd, pos + 40)).toLowerCase();
    pos = scan(html, keyEnd, (c) => c > ' ');
    let value = '';
    if (html[pos] === '=') {
      pos = scan(html, pos + 1, (c) => c > ' ');
      const quote = html[pos];
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, pos + 1);
        const stop = end < 0 ? html.length : end;
        value = html.slice(pos + 1, stop);
        pos = stop + 1;
      } else {
        const end = scan(html, pos, (c) => c === '>' || c <= ' ');
        value = html.slice(pos, end);
        pos = end;
      }
    }
    if (keep.test(key) && !(key in attrs)) attrs[key] = decodeEntities(value.slice(0, maxValue));
  }
  return { tag, attrs, end: Math.min(pos + 1, html.length), selfClosed: html[pos - 1] === '/' };
}

function scan(html: string, from: number, stop: (char: string) => boolean): number {
  let i = from;
  while (i < html.length && !stop(html[i]!)) i++;
  return i;
}

/** Depth-first, document order. Return false from visit to skip the children. */
export function walk(el: El, visit: (el: El) => boolean | undefined): void {
  if (visit(el) === false) return;
  for (const child of el.children) if (typeof child !== 'string') walk(child, visit);
}

export function find(el: El, test: (el: El) => boolean): El | null {
  for (const child of el.children) {
    if (typeof child === 'string') continue;
    const hit = test(child) ? child : find(child, test);
    if (hit) return hit;
  }
  return null;
}

/**
 * The text below an element. With `limit` it ends with "…" once that many characters and elements were looked at.
 * Whoever asks about elements that can stand inside each other has to give one: otherwise the innermost text is read
 * again for each of them.
 */
export function textOf(el: El, limit = Number.POSITIVE_INFINITY): string {
  let out = '';
  let left = limit;
  const read = (parent: El) => {
    for (const child of parent.children) {
      if (left <= 0) {
        left = -1;
        return;
      }
      if (typeof child === 'string') {
        out += child.length > left ? child.slice(0, left) : child;
        left -= child.length;
        continue;
      }
      left--;
      if (child.tag === 'br') out += '\n';
      else {
        const isApart = BLOCK.has(child.tag) || child.tag === 'td' || child.tag === 'th';
        if (isApart) out += ' ';
        read(child);
        if (isApart) out += ' ';
      }
    }
  };
  read(el);
  return left < 0 ? `${out}…` : out;
}

/** All elements that have one of these below them. One pass, where asking each element would read nested ones again. */
export function holding(root: El, test: (el: El) => boolean): Set<El> {
  const out = new Set<El>();
  walk(root, (el) => {
    if (el === root || !test(el)) return undefined;
    for (let up = el.parent; up && !out.has(up); up = up.parent) out.add(up);
    return undefined;
  });
  return out;
}

export function isBlock(tag: string): boolean {
  return BLOCK.has(tag) || tag === 'tr' || tag === 'td' || tag === 'th' || tag === 'tbody' || tag === 'body';
}
