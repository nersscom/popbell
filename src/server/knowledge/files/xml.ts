import { Unreadable } from './unreadable.ts';

/**
 * Just enough XML for Office files. Namespace prefixes are dropped from element names, because every program chooses
 * its own. A document type, and with it any entity of its own, is refused: Office files have none.
 */
export interface Xml {
  name: string;
  /** With their prefixes, see `attr`. */
  attributes: Map<string, string>;
  children: (Xml | string)[];
}

const MAX_DEPTH = 200;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function parseXml(xml: string): Xml {
  for (const root of elements(xml, null)) return root;
  throw new Unreadable('damaged');
}

/**
 * Yields each outermost element with one of these names (null: the root) once it is complete, and then forgets it. So a
 * sheet with a million cells is never in memory as a whole, and a caller that has enough can stop.
 */
export function* elements(xml: string, names: ReadonlySet<string> | null): Generator<Xml> {
  /** Names of all open elements, prefixes included. */
  const open: string[] = [];
  /** The open elements that are kept. */
  const kept: Xml[] = [];
  let pos = 0;
  for (;;) {
    const start = xml.indexOf('<', pos);
    if (start < 0) break;
    if (start > pos) kept.at(-1)?.children.push(decodeEntities(xml.slice(pos, start)));
    if (xml.startsWith('<!--', start)) pos = after(xml, '-->', start);
    else if (xml.startsWith('<![CDATA[', start)) {
      pos = after(xml, ']]>', start);
      kept.at(-1)?.children.push(xml.slice(start + 9, pos - 3));
    } else if (xml[start + 1] === '?') pos = after(xml, '?>', start);
    else if (xml[start + 1] === '!') throw new Unreadable('damaged');
    else if (xml[start + 1] === '/') {
      pos = after(xml, '>', start);
      if (open.pop() !== xml.slice(start + 2, pos - 1).trimEnd()) throw new Unreadable('damaged');
      const done = kept.pop();
      if (done && kept.length === 0) yield done;
    } else {
      const end = tagEnd(xml, start + 1);
      const isEmpty = xml[end - 1] === '/';
      const tag = xml.slice(start + 1, isEmpty ? end - 1 : end);
      pos = end + 1;
      const fullName = /^[^\s/]+/.exec(tag)?.[0];
      if (!fullName || open.length >= MAX_DEPTH) throw new Unreadable('damaged');
      const name = localName(fullName);
      const isKept = kept.length > 0 || names === null || names.has(name);
      if (isKept) {
        const element: Xml = { name, attributes: attributesOf(tag.slice(fullName.length)), children: [] };
        kept.at(-1)?.children.push(element);
        if (!isEmpty) kept.push(element);
        else if (kept.length === 0) yield element;
      }
      if (!isEmpty) open.push(fullName);
    }
  }
  if (open.length > 0) throw new Unreadable('damaged');
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

function after(xml: string, mark: string, from: number): number {
  const at = xml.indexOf(mark, from);
  if (at < 0) throw new Unreadable('damaged');
  return at + mark.length;
}

/** Index of the ">" that ends a tag. Attribute values may contain one. */
function tagEnd(xml: string, from: number): number {
  for (let at = from; at < xml.length; at++) {
    const char = xml[at];
    if (char === '>') return at;
    if (char === '"' || char === "'") at = after(xml, char, at + 1) - 1;
  }
  throw new Unreadable('damaged');
}

/** From one "=" to the next. A pattern for the whole would try a long name without a value from each of its letters. */
function attributesOf(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  let pos = 0;
  for (;;) {
    const equals = tag.indexOf('=', pos);
    if (equals < 0) return out;
    const name = tag.slice(pos, equals).trimEnd().split(/\s+/).at(-1);
    pos = equals + 1;
    while (/\s/.test(tag[pos] ?? '')) pos++;
    const quote = tag[pos];
    if (quote !== '"' && quote !== "'") continue;
    const end = after(tag, quote, pos + 1);
    if (name) out.set(name, decodeEntities(tag.slice(pos + 1, end - 1)));
    pos = end;
  }
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,4}));/gi, (whole, hex, decimal, name) => {
    if (name) return ENTITIES[name] ?? whole;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

// ------------------------------------------------------------- reading the tree

const isElement = (child: Xml | string): child is Xml => typeof child !== 'string';

export const childElements = (element: Xml) => element.children.filter(isElement);

export function childrenOf(element: Xml | undefined, name: string): Xml[] {
  return element ? childElements(element).filter((child) => child.name === name) : [];
}

/** Follows a path of child names. */
export function at(element: Xml | undefined, ...path: string[]): Xml | undefined {
  let current = element;
  for (const name of path) current = current && childElements(current).find((child) => child.name === name);
  return current;
}

/** All elements with this name at any depth, in order. Does not look inside the ones it finds. */
export function findAll(element: Xml, name: string): Xml[] {
  return childElements(element).flatMap((child) => (child.name === name ? [child] : findAll(child, name)));
}

/** An attribute by its name without a prefix. */
export function attr(element: Xml | undefined, name: string): string | undefined {
  if (!element) return undefined;
  const plain = element.attributes.get(name);
  return plain ?? prefixed(element, name);
}

/** An attribute that has a prefix, such as r:id next to a plain id. */
export function prefixed(element: Xml | undefined, name: string): string | undefined {
  for (const [key, value] of element?.attributes ?? []) if (key.endsWith(`:${name}`)) return value;
  return undefined;
}

export const flag = (element: Xml | undefined, name: string) =>
  /^(1|true|on)$/.test(attr(element, name) ?? '');

/** On and off properties, such as <w:b/> and <w:b w:val="0"/>. */
export function isOn(element: Xml | undefined): boolean {
  return element !== undefined && !/^(0|false|off|none)$/.test(attr(element, 'val') ?? '');
}

export function textOf(element: Xml | undefined): string {
  return (element?.children ?? [])
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join('');
}
