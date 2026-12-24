import type { Source } from '../shared/api.ts';
import { icon } from './dom.ts';
import { fill, t } from './i18n.ts';
import type { MdNode } from './markdown.ts';

type VNode = string | { tag: string; attrs: Record<string, string>; children: VNode[] };

const v = (tag: string, attrs: Record<string, string>, ...children: VNode[]): VNode => ({
  tag,
  attrs,
  children,
});

/**
 * Each part runs the way of its own language: an answer in Arabic may stand on an English website. Not for items and
 * cells: a list does not look into parts that decide for themselves.
 */
const AUTO = { dir: 'auto' };

const RTL = /[\u0590-\u08ff]/;
/** Such as a phone number. Between Arabic words its groups would change places, and it has no letter that says how it is read. */
const NUMBER = /(\+?\d[\d ().,:/-]*\d)/;
const isolated = (part: string, i: number) => (i % 2 ? v('bdi', { dir: 'ltr' }, part) : part);

/** Markdown data to element descriptions. Attribute names are fixed here; values are checked URLs and numbers. */
function shape(node: MdNode, sources: Map<number, Source>): VNode | VNode[] {
  if (typeof node === 'string') return RTL.test(node) ? node.split(NUMBER).map(isolated) : node;
  if (node.tag === 'cite') return cite(node.n!, sources.get(node.n!));
  const children = keepTogether(node.children.flatMap((child) => shape(child, sources)));
  switch (node.tag) {
    case 'a':
      return v('a', { href: node.href!, rel: 'noopener nofollow' }, ...children);
    case 'pre':
      return v(
        'div',
        { class: 'code' },
        v(
          'div',
          { class: 'code-h' },
          v('span', {}, node.info ?? ''),
          v('button', { type: 'button', 'data-copy': '' }, t.copyCode),
        ),
        v('pre', { tabindex: '0' }, v('code', {}, ...children)),
      );
    case 'table':
      return v('div', { class: 'tw', tabindex: '0' }, v('table', AUTO, ...children));
    case 'ol':
      return v('ol', { ...AUTO, start: node.info ?? '1' }, ...children);
    default:
      return v(node.tag, /^(p|h\d|ul)$/.test(node.tag) ? AUTO : {}, ...children);
  }
}

function cite(number: number, source: Source | undefined): VNode {
  const n = String(source?.n ?? number);
  const attrs = { class: 'cite', 'data-n': n, 'aria-label': `${fill(t.source, n)}: ${source?.title}` };
  return source?.url
    ? v('a', { ...attrs, href: source.url }, n)
    : v('button', { ...attrs, type: 'button' }, n);
}

/** Of a source number. Undefined for everything else. */
const numberOf = (node: VNode | undefined) => (typeof node === 'object' ? node.attrs['data-n'] : undefined);
const LAST_WORD = /(?:\p{Script=Han}|[^\s\p{Script=Han}]{1,12})$/u;
const MARKS = /^[。，、；：？！）」』”’.,;:?!)\]]+/;

/** No line starts with a source number or with the full stop after it. The same number twice in a row is shown once. */
function keepTogether(nodes: VNode[]): VNode[] {
  const out: VNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (!numberOf(nodes[i])) {
      out.push(nodes[i]!);
      continue;
    }
    const row: VNode[] = [];
    const before = out[out.length - 1];
    if (typeof before === 'string') {
      const word = LAST_WORD.exec(before)?.[0] ?? '';
      out[out.length - 1] = before.slice(0, before.length - word.length);
      row.push(word);
    }
    row.push(nodes[i]!);
    for (; numberOf(nodes[i + 1]); i++) {
      if (numberOf(nodes[i + 1]) !== numberOf(nodes[i])) row.push(nodes[i + 1]!);
    }
    const after = nodes[i + 1];
    const marks = typeof after === 'string' ? (MARKS.exec(after)?.[0] ?? '') : '';
    out.push(v('span', { class: 'c' }, ...[...row, marks].filter((part) => part !== '')));
    if (typeof after === 'string') {
      out.push(after.slice(marks.length));
      i++;
    }
  }
  return out.filter((node) => node !== '');
}

/**
 * Updates `parent` to match the nodes, touching only what changed. While an answer grows this is the last text
 * node, so finished blocks are never laid out again and a selection or hover inside them survives.
 */
export function renderMarkdown(parent: Element, nodes: MdNode[], sources: Map<number, Source>): void {
  patch(
    parent,
    nodes.flatMap((n) => shape(n, sources)),
  );
}

function patch(parent: Element, nodes: VNode[]): void {
  nodes.forEach((node, i) => {
    const old = parent.childNodes[i];
    if (typeof node === 'string') {
      if (old instanceof Text) {
        if (old.data !== node) old.data = node;
        return;
      }
    } else if (old instanceof HTMLElement && old.localName === node.tag && sameAttributes(old, node.attrs)) {
      patch(old, node.children);
      return;
    }
    const next = create(node);
    if (old) old.replaceWith(next);
    else parent.append(next);
  });
  while (parent.childNodes.length > nodes.length) parent.lastChild!.remove();
}

function sameAttributes(el: Element, attrs: Record<string, string>): boolean {
  return Object.entries(attrs).every(([name, value]) => el.getAttribute(name) === value);
}

function create(node: VNode): Node {
  if (typeof node === 'string') return document.createTextNode(node);
  const el = document.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs)) el.setAttribute(name, value);
  patch(el, node.children);
  return el;
}

/** `near` is where a field may stand for a moment. */
export async function copyText(text: string, near: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The clipboard API needs https and permission.
    const area = document.createElement('textarea');
    area.value = text;
    near.append(area);
    area.select();
    // Deprecated, but the only way to copy on plain http.
    const done = document.execCommand('copy');
    area.remove();
    return done;
  }
}

/** The buttons that show a check mark. */
const copied = new WeakSet<HTMLElement>();

/** Copies text and shows a check mark on the button for a moment. */
export async function copyFrom(button: HTMLElement, text: string): Promise<void> {
  await copyText(text, button.parentElement!);
  if (copied.has(button)) return;
  copied.add(button);
  const before = Array.from(button.childNodes);
  const isIcon = !!button.querySelector('svg');
  button.replaceChildren(isIcon ? icon('check') : t.copied);
  button.focus();
  setTimeout(() => {
    copied.delete(button);
    button.replaceChildren(...before);
  }, 1600);
}
