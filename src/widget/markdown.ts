/**
 * A small Markdown subset, parsed into plain data. Nothing here can produce HTML, attributes or event
 * handlers: the only values that reach an attribute are a checked http(s) URL and a citation number.
 */

export type Tag =
  | 'p'
  | 'h3'
  | 'h4'
  | 'strong'
  | 'em'
  | 'del'
  | 'code'
  | 'pre'
  | 'ul'
  | 'ol'
  | 'li'
  | 'blockquote'
  | 'table'
  | 'tr'
  | 'th'
  | 'td'
  | 'hr'
  | 'br'
  | 'a'
  | 'cite';

export interface MdElement {
  tag: Tag;
  children: MdNode[];
  /** a: checked URL. */
  href?: string;
  /** cite: source number. */
  n?: number;
  /** pre: language label. ol: first number. */
  info?: string;
}
export type MdNode = string | MdElement;

export interface MdOptions {
  /** Returns the URL to use, or null to show the link as plain text. */
  link(url: string): string | null;
  hasSource(n: number): boolean;
  /** The text is still growing: hide markers whose meaning is not decided yet. */
  live?: boolean;
}

const MAX_CHARS = 40_000;
const MAX_DEPTH = 5;
/** Cells added to the short rows of one table. A thousand columns and as many empty rows would be a million cells. */
const MAX_FILLED = 1000;

const FENCE = /^ {0,3}(```+|~~~+)\s*([\w+#.-]{0,20})/;
// What ends a heading or a table row is cut off by hand: as part of a pattern, a long run of spaces takes seconds.
const HEADING = /^ {0,3}(#{1,6})\s+(.*)/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^( {0,12})([-*+•]|\d{1,4}[.)、])(?:\s+|$)(.*)$/;

const isTableRule = (line: string): boolean =>
  /^[\s|:-]+$/.test(line) &&
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .every((cell) => /^:?-+:?$/.test(cell.trim()));

function headingText(text: string): string {
  let end = text.length;
  while (text[end - 1] === '#') end--;
  return text.slice(0, end).trim();
}

const el = (tag: Tag, children: MdNode[] = []): MdElement => ({ tag, children });

export function parseMarkdown(text: string, opts: MdOptions): MdElement[] {
  const lines = text.slice(0, MAX_CHARS).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  return blocks(lines, opts, 0, !!opts.live);
}

/** Text without markup, for screen readers and the clipboard. */
export function plainText(nodes: MdNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') out += node;
    else if (node.tag === 'cite') continue;
    else {
      out += node.tag === 'br' ? '\n' : plainText(node.children);
      if (/^(p|h\d|pre|li|tr)$/.test(node.tag)) out += '\n';
      else if (/^t[hd]$/.test(node.tag)) out += '\t';
    }
  }
  return out;
}

function blocks(lines: string[], opts: MdOptions, depth: number, live: boolean): MdElement[] {
  const out: MdElement[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const isLast = live && i === lines.length - 1;
    // "-", "1." or "##" alone at the end of a growing answer may still become anything.
    if (isLast && /^\s*([-*_#>`~|+]+|\d{1,4}[.)]?)\s*$/.test(line)) break;

    const fence = FENCE.exec(line);
    if (fence) {
      const code: string[] = [];
      const close = fence[1]!;
      for (i++; i < lines.length; i++) {
        const t = lines[i]!.trim();
        if (t.startsWith(close) && !t.slice(close.length).trim()) break;
        if (live && i === lines.length - 1 && t && close.startsWith(t)) break;
        code.push(lines[i]!);
      }
      i++;
      out.push({ ...el('pre', [code.join('\n')]), info: fence[2] || '' });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      out.push(el(heading[1]!.length < 3 ? 'h3' : 'h4', inline(headingText(heading[2]!), opts, isLast)));
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push(el('hr'));
      i++;
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableRule(lines[i + 1]!) &&
      lines[i + 1]!.includes('-')
    ) {
      const head = cells(line);
      const rows = [
        el(
          'tr',
          head.map((c) => el('th', inline(c, opts, false))),
        ),
      ];
      let spare = MAX_FILLED;
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) {
        // A row appears as a whole: with every cell that grows, the columns would change their widths.
        if (live && i === lines.length - 1) continue;
        const row = cells(lines[i]!);
        const width = Math.min(head.length, row.length + spare);
        spare -= Math.max(0, width - row.length);
        rows.push(
          el(
            'tr',
            head.slice(0, width).map((_, c) => el('td', inline(row[c] ?? '', opts, false))),
          ),
        );
      }
      out.push(el('table', rows));
      continue;
    }
    // A table header arrives before the rule that makes it a table.
    if (live && line.trimStart().startsWith('|') && i >= lines.length - 2) break;

    if (/^ {0,3}>/.test(line) && depth < MAX_DEPTH) {
      const quoted: string[] = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]!); i++)
        quoted.push(lines[i]!.replace(/^ {0,3}> ?/, ''));
      out.push(el('blockquote', blocks(quoted, opts, depth + 1, live && i === lines.length)));
      continue;
    }

    const item = ITEM.exec(line);
    if (item && depth < MAX_DEPTH) {
      const base = item[1]!.length;
      const ordered = /\d/.test(item[2]!);
      const list = el(ordered ? 'ol' : 'ul');
      if (ordered) list.info = String(Number.parseInt(item[2]!, 10));
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]!);
        if (!m || m[1]!.length > base + 1 || m[1]!.length < base || /\d/.test(m[2]!) !== ordered) break;
        const body = [m[3]!];
        const inner = base + 2;
        for (i++; i < lines.length; i++) {
          const next = lines[i]!;
          const indent = next.length - next.trimStart().length;
          if (!next.trim()) {
            // A blank line belongs to the item only when indented content follows.
            const after = lines[i + 1];
            if (after === undefined || !after.trim() || after.length - after.trimStart().length < inner)
              break;
            body.push('');
          } else if (indent >= inner) body.push(next.slice(Math.min(indent, inner + (ordered ? 1 : 0))));
          else if (ITEM.test(next) || startsBlock(next)) break;
          else body.push(next.trim());
        }
        const content = blocks(body, opts, depth + 1, live && i >= lines.length);
        // Tight items hold their text directly instead of a paragraph.
        const first = content[0];
        list.children.push(el('li', first?.tag === 'p' ? [...first.children, ...content.slice(1)] : content));
        let skip = i;
        while (skip < lines.length && !lines[skip]!.trim()) skip++;
        const following = skip < lines.length ? ITEM.exec(lines[skip]!) : null;
        if (following && following[1]!.length >= base && following[1]!.length <= base + 1) i = skip;
      }
      out.push(list);
      continue;
    }

    const para: string[] = [line.trim()];
    for (i++; i < lines.length; i++) {
      const next = lines[i]!;
      if (!next.trim() || startsBlock(next) || (ITEM.test(next) && depth < MAX_DEPTH)) break;
      para.push(next.trim());
    }
    out.push(el('p', inline(para.join('\n'), opts, live && i >= lines.length)));
  }
  return out;
}

function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || /^ {0,3}[>|]/.test(line);
}

function cells(line: string): string[] {
  // No regex lookbehind: older Safari rejects the whole script over it.
  const parts = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  const out: string[] = [];
  let open = '';
  for (const part of parts) {
    if (part.endsWith('\\')) open += `${part.slice(0, -1)}|`;
    else {
      out.push((open + part).trim());
      open = '';
    }
  }
  if (open) out.push(open.trim());
  return out;
}

const PAIRS: [mark: string, tag: Tag, inner?: Tag][] = [
  ['***', 'strong', 'em'],
  ['**', 'strong'],
  ['__', 'strong'],
  ['~~', 'del'],
  ['*', 'em'],
  ['_', 'em'],
];

function inline(src: string, opts: MdOptions, live: boolean, depth = 0): MdNode[] {
  const out: MdNode[] = [];
  /** Marks that nothing closes from here to the end. Looking again for each one takes seconds in a long text. */
  const unclosed = new Set<string>();
  let text = '';
  const push = (node: MdNode) => {
    if (text) out.push(text);
    text = '';
    if (node !== '') out.push(node);
  };
  let i = 0;
  scan: while (i < src.length) {
    const ch = src[i]!;

    if (ch === '\\' && /[\\`*_{}[\]()#+\-.!|~>]/.test(src[i + 1] ?? '')) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      push(el('br'));
      i++;
      continue;
    }
    if (ch === '<') {
      const br = /^<br\s?\/?>/i.exec(src.slice(i, i + 6));
      if (br) {
        push(el('br'));
        i += br[0].length;
        continue;
      }
    }
    if (ch === '`') {
      let ticks = 1;
      while (src[i + ticks] === '`') ticks++;
      const fence = '`'.repeat(ticks);
      const end = src.indexOf(fence, i + ticks);
      if (end > 0 || (live && src.length > i + ticks)) {
        push(el('code', [src.slice(i + ticks, end > 0 ? end : undefined).trim()]));
        i = end > 0 ? end + ticks : src.length;
        continue;
      }
      if (live) break;
      text += fence;
      i += ticks;
      continue;
    }
    if (ch === '[' || ch === '【' || (ch === '!' && src[i + 1] === '[')) {
      const marker = /^[[【](\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)[\]】](?!\()/.exec(src.slice(i, i + 40));
      const numbers = marker ? marker[1]!.split(/[,，、]/).map(Number) : [];
      if (marker && numbers.every((n) => opts.hasSource(n))) {
        // The number belongs to the words before it.
        text = text.trimEnd();
        for (const n of numbers) push({ ...el('cite', [String(n)]), n });
        i += marker[0].length;
        continue;
      }
      const image = ch === '!';
      const open = image ? i + 1 : i;
      const close = src.indexOf(']', open);
      if (close < 0 || close === src.length - 1) {
        // Half a citation or link: wait for the rest instead of flashing brackets.
        if (live && src.length - open < 80) break;
      } else if (src[close + 1] === '(') {
        const end = src.indexOf(')', close);
        if (end > 0 || live) {
          const label = src.slice(open + 1, close);
          const url =
            src
              .slice(close + 2, end > 0 ? end : undefined)
              .trim()
              .split(/\s/)[0] ?? '';
          const href = image || end < 0 ? null : opts.link(url);
          const children = depth < MAX_DEPTH ? inline(label, opts, false, depth + 1) : [label];
          if (href) push({ ...el('a', children), href });
          else for (const c of children) push(c);
          i = end > 0 ? end + 1 : src.length;
          continue;
        }
      }
    }
    const url = addressAt(src, i);
    if (url) {
      const href = opts.link(url);
      if (href) push({ ...el('a', [url]), href });
      else text += url;
      i += url.length;
      continue;
    }
    if (depth < MAX_DEPTH && (ch === '*' || ch === '_' || ch === '~')) {
      for (const [mark, tag, inner] of PAIRS) {
        if (!src.startsWith(mark, i)) continue;
        const from = i + mark.length;
        const next = src[from];
        const marked = (nodes: MdNode[]) => el(tag, inner ? [el(inner, nodes)] : nodes);
        // snake_case and 2 * 3 are not emphasis.
        if (ch === '_' && /\w/.test(src[i - 1] ?? '')) break;
        if (next === undefined) {
          if (live) break scan;
          break;
        }
        if (/\s/.test(next)) break;
        const end = unclosed.has(mark) ? -1 : closing(src, mark, from);
        if (end < 0) unclosed.add(mark);
        if (end > from) {
          push(marked(inline(src.slice(from, end), opts, false, depth + 1)));
          i = end + mark.length;
          continue scan;
        }
        if (live && end < 0 && mark.length > 1) {
          push(marked(inline(src.slice(from).replace(/[*_~]+$/, ''), opts, true, depth + 1)));
          break scan;
        }
      }
      // Step over the whole run, so "****" is not tried again character by character.
      while (src[i] === ch) text += src[i++];
      continue;
    }
    text += ch;
    i++;
  }
  push('');
  return out;
}

/** The web address that starts here, without the punctuation of the sentence around it. */
function addressAt(src: string, at: number): string {
  if (src[at] !== 'h' || /\w/.test(src[at - 1] ?? '')) return '';
  const found = /^https?:\/\/[^\s<>"'`，。；、）】》]+/.exec(src.slice(at, at + 2000));
  return found ? found[0].replace(/[.,;:!?)\]*_]+$/, '') : '';
}

/** Text as it was typed, with addresses as links. People do not write Markdown: "2 * 3 * 4" must stay as it is. */
export function linkAddresses(text: string, link: MdOptions['link']): MdNode[] {
  const out: MdNode[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const url = addressAt(text, i);
    if (!url) continue;
    const href = link(url);
    if (href) {
      out.push(text.slice(from, i), { ...el('a', [url]), href });
      from = i + url.length;
    }
    i += url.length - 1;
  }
  out.push(text.slice(from));
  return out.filter((node) => node !== '');
}

function closing(src: string, mark: string, from: number): number {
  for (let at = src.indexOf(mark, from); at > 0; at = src.indexOf(mark, at + 1)) {
    if (/\s/.test(src[at - 1]!)) continue;
    if (mark.length === 1 && (src[at + 1] === mark || src[at - 1] === mark)) {
      at++;
      continue;
    }
    if (mark[0] === '_' && /\w/.test(src[at + mark.length] ?? '')) continue;
    // In "**a *b***" the first of the three stars belongs to the inner pair.
    const isThree = mark.length === 2 && src[at + 2] === mark[0] && src[at + 3] !== mark[0];
    return isThree ? at + 1 : at;
  }
  return -1;
}

/**
 * Checks a link target. Only http(s) on an allowed host passes. Entries may be "example.com",
 * "example.com:8080" or "*.example.com".
 */
export function safeLink(url: string, base: string, hosts: Iterable<string>): string | null {
  let parsed: URL;
  try {
    parsed = /^\/(?![/\\])/.test(url) ? new URL(url, base) : new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return null;
  for (const entry of hosts) {
    if (entry === parsed.host || entry === parsed.hostname) return parsed.href;
    if (entry.startsWith('*.') && parsed.hostname.endsWith(entry.slice(1))) return parsed.href;
  }
  return null;
}
