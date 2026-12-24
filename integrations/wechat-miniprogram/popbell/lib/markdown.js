/**
 * A small Markdown subset, laid out for WXML. Templates there cannot call themselves, so lists and quotes do not nest:
 * an answer is a flat list of rows that know how far they are indented. Text is never markup, and a link is only an
 * address that a tap copies.
 *
 * Row:  { type: 'p' | 'h' | 'hr' | 'code' | 'table', gap, quote, depth, mark, spans, code, info, cells }
 * Span: { text, style, n, url }   style: class names, such as "bold link". A citation has its number in n.
 */

const MAX_CHARS = 40000;
const MAX_DEPTH = 5;

const FENCE = /^ {0,3}(```+|~~~+)\s*([\w+#.-]{0,20})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^( {0,12})([-*+•]|\d{1,4}[.)、])(?:\s+|$)(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const QUOTE = /^ {0,3}> ?/;
/** The end of a growing answer that may still become anything: "-", "1." or "##". */
const UNDECIDED = /^\s*([-*_#>`~|+]+|\d{1,4}[.)]?)\s*$/;

/**
 * `link(url)` returns the address to use or null, `sourceOf(n)` the number to show for [n], or 0. `live`: the text is
 * still growing, so markers whose meaning is not decided yet stay hidden.
 */
function parseMarkdown(text, opts) {
  const lines = text.slice(0, MAX_CHARS).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const rows = [];
  blocks(lines, opts, rows, { depth: 0, quote: 0, mark: '' }, !!opts.live);
  rows.forEach((row, i) => {
    row.gap = gapOf(row, rows[i - 1]);
  });
  return rows;
}

/** Space above a row, as part of a class name. */
function gapOf(row, before) {
  if (!before) return 'none';
  if (row.type === 'h') return 'wide';
  if (before.type === 'h' || (row.mark && before.depth)) return 'near';
  return 'text';
}

/** `at` says where the rows belong. The first row of a list item takes its mark. */
function blocks(lines, opts, rows, at, live, level = 0) {
  let mark = at.mark;
  const add = (type, fields) => {
    rows.push({
      type,
      gap: '',
      quote: at.quote,
      depth: at.depth,
      mark,
      spans: [],
      code: '',
      info: '',
      cells: [],
      ...fields,
    });
    mark = '';
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const isLast = live && i === lines.length - 1;
    if (isLast && UNDECIDED.test(line)) break;

    const fence = FENCE.exec(line);
    if (fence) {
      const code = [];
      const close = fence[1];
      for (i++; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t.startsWith(close) && !t.slice(close.length).trim()) break;
        if (live && i === lines.length - 1 && t && close.startsWith(t)) break;
        code.push(lines[i]);
      }
      i++;
      add('code', { code: code.join('\n'), info: fence[2] || '' });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      add('h', { spans: inline(heading[2], opts, isLast) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      add('hr');
      i++;
      continue;
    }

    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && TABLE_RULE.test(next) && next.includes('-')) {
      const table = [splitCells(line)];
      const width = table[0].length;
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) table.push(splitCells(lines[i]));
      const widths = table[0].map((_, c) => columnWidth(table, c));
      add('table', {
        cells: table.map((row, r) =>
          Array.from({ length: width }, (_, c) => {
            const growing = live && i >= lines.length && r === table.length - 1;
            return { spans: inline(row[c] || '', opts, growing), width: widths[c] };
          }),
        ),
      });
      continue;
    }
    // A table header arrives before the rule that makes it a table.
    if (live && line.trimStart().startsWith('|') && i >= lines.length - 2) break;

    if (QUOTE.test(line) && level < MAX_DEPTH) {
      const quoted = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quoted.push(lines[i].replace(QUOTE, ''));
      const inner = { depth: at.depth, quote: at.quote + 1, mark };
      blocks(quoted, opts, rows, inner, live && i === lines.length, level + 1);
      mark = '';
      continue;
    }

    const item = ITEM.exec(line);
    if (item && level < MAX_DEPTH) {
      const base = item[1].length;
      const ordered = /\d/.test(item[2]);
      let number = Number.parseInt(item[2], 10);
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]);
        if (!m || m[1].length > base + 1 || m[1].length < base || /\d/.test(m[2]) !== ordered) break;
        const body = [m[3]];
        const inner = base + 2;
        for (i++; i < lines.length; i++) {
          const text = lines[i];
          const indent = text.length - text.trimStart().length;
          if (!text.trim()) {
            // A blank line belongs to the item only when indented content follows.
            const after = lines[i + 1];
            if (after === undefined || !after.trim() || after.length - after.trimStart().length < inner)
              break;
            body.push('');
          } else if (indent >= inner) body.push(text.slice(Math.min(indent, inner + (ordered ? 1 : 0))));
          else if (ITEM.test(text) || startsBlock(text)) break;
          else body.push(text.trim());
        }
        const place = { depth: at.depth + 1, quote: at.quote, mark: ordered ? `${number++}.` : '•' };
        blocks(body, opts, rows, place, live && i >= lines.length, level + 1);
        let skip = i;
        while (skip < lines.length && !lines[skip].trim()) skip++;
        const following = skip < lines.length ? ITEM.exec(lines[skip]) : null;
        if (following && following[1].length >= base && following[1].length <= base + 1) i = skip;
      }
      mark = '';
      continue;
    }

    const para = [line.trim()];
    for (i++; i < lines.length; i++) {
      if (!lines[i].trim() || startsBlock(lines[i]) || (ITEM.test(lines[i]) && level < MAX_DEPTH)) break;
      para.push(lines[i].trim());
    }
    add('p', { spans: inline(para.join('\n'), opts, live && i >= lines.length) });
  }
}

const startsBlock = (line) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || /^ {0,3}[>|]/.test(line);

function splitCells(line) {
  const out = [];
  let open = '';
  for (const part of line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')) {
    if (part.endsWith('\\')) open += `${part.slice(0, -1)}|`;
    else {
      out.push((open + part).trim());
      open = '';
    }
  }
  if (open) out.push(open.trim());
  return out;
}

/** In pixels, so that wide tables scroll sideways instead of breaking every word. */
function columnWidth(table, column) {
  const widths = table.map((row) => {
    let width = 0;
    for (const ch of (row[column] || '').replace(/\[\d+\]|[*`]/g, '')) width += ch > '\u2e80' ? 14 : 7.5;
    return width;
  });
  return Math.round(Math.max(44, Math.min(168, Math.max(...widths))));
}

const PAIRS = [
  ['***', 'bold italic'],
  ['**', 'bold'],
  ['__', 'bold'],
  ['~~', 'gone'],
  ['*', 'italic'],
  ['_', 'italic'],
];

function inline(src, opts, live, style = '', out = []) {
  let text = '';
  /** Marks that nothing closes from here on. Looking again for each of them would freeze the phone on hostile text. */
  const unclosed = new Set();
  const also = (name) => (style ? `${style} ${name}` : name);
  const push = (span) => {
    if (text) out.push({ text, style, n: 0, url: '' });
    text = '';
    if (span) out.push({ style, n: 0, url: '', ...span });
  };
  /** The same text with one more style. */
  const nested = (inner, name, growing) => {
    push();
    inline(inner, opts, growing, also(name), out);
  };
  let i = 0;
  scan: while (i < src.length) {
    const ch = src[i];

    if (ch === '\\' && /[\\`*_{}[\]()#+\-.!|~>]/.test(src[i + 1] || '')) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '<') {
      const br = /^<br\s?\/?>/i.exec(src.slice(i, i + 6));
      if (br) {
        text += '\n';
        i += br[0].length;
        continue;
      }
    }
    if (ch === '`') {
      const ticks = /^`+/.exec(src.slice(i))[0];
      const from = i + ticks.length;
      const end = src.indexOf(ticks, from);
      if (end > 0 || (live && src.length > from)) {
        push({ text: src.slice(from, end > 0 ? end : undefined).trim(), style: also('mono') });
        i = end > 0 ? end + ticks.length : src.length;
        continue;
      }
      if (live) break;
      text += ticks;
      i = from;
      continue;
    }
    if (ch === '[' || ch === '【' || (ch === '!' && src[i + 1] === '[')) {
      const marker = /^[[【](\d{1,2}(?:\s*[,，、]\s*\d{1,2})*)[\]】](?!\()/.exec(src.slice(i, i + 40));
      const numbers = marker ? marker[1].split(/[,，、]/).map(Number) : [];
      if (marker && numbers.every((n) => opts.sourceOf(n))) {
        // The number belongs to the words before it.
        text = text.trimEnd();
        for (const n of numbers.map(opts.sourceOf)) {
          push();
          const last = out[out.length - 1];
          if (!last || last.style !== 'cite' || last.n !== n) push({ text: String(n), style: 'cite', n });
        }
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
          const target = src.slice(close + 2, end > 0 ? end : undefined).trim();
          const url = image || end < 0 ? null : opts.link(target.split(/\s/)[0] || '');
          if (url) push({ text: label.replace(/[*`]/g, ''), style: also('link'), url });
          else text += label;
          i = end > 0 ? end + 1 : src.length;
          continue;
        }
      }
    }
    const address = addressAt(src, i);
    if (address) {
      const url = opts.link(address);
      if (url) push({ text: address, style: also('link'), url });
      else text += address;
      i += address.length;
      continue;
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      for (const [mark, name] of PAIRS) {
        // Bold within bold adds nothing, and thousands of openings must not become thousands of calls.
        if (!src.startsWith(mark, i) || style.includes(name)) continue;
        const from = i + mark.length;
        const next = src[from];
        // snake_case and 2 * 3 are not emphasis.
        if (ch === '_' && /\w/.test(src[i - 1] || '')) break;
        if (next === undefined) {
          if (live) break scan;
          break;
        }
        if (/\s/.test(next)) break;
        const end = unclosed.has(mark) ? -1 : closing(src, mark, from);
        if (end < 0) unclosed.add(mark);
        if (end > from) {
          nested(src.slice(from, end), name, false);
          i = end + mark.length;
          continue scan;
        }
        if (live && end < 0 && mark.length > 1) {
          nested(src.slice(from).replace(/[*_~]+$/, ''), name, true);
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
  push();
  return out;
}

/** The web address that starts here, without the punctuation of the sentence around it. */
function addressAt(src, at) {
  if (src[at] !== 'h' || /\w/.test(src[at - 1] || '')) return '';
  const found = /^https?:\/\/[^\s<>"'`，。；、）】》]+/.exec(src.slice(at, at + 2000));
  return found ? found[0].replace(/[.,;:!?)\]*_]+$/, '') : '';
}

function closing(src, mark, from) {
  for (let at = src.indexOf(mark, from); at > 0; at = src.indexOf(mark, at + 1)) {
    if (/\s/.test(src[at - 1])) continue;
    if (mark.length === 1 && (src[at + 1] === mark || src[at - 1] === mark)) {
      at++;
      continue;
    }
    if (mark[0] === '_' && /\w/.test(src[at + mark.length] || '')) continue;
    return at;
  }
  return -1;
}

/** Text as a person typed it, with addresses as links. "2 * 3 * 4" must stay as it is. */
function linkAddresses(text, link) {
  const out = [];
  const push = (part, url) => part && out.push({ text: part, style: url ? 'link' : '', n: 0, url });
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const address = addressAt(text, i);
    if (!address) continue;
    const url = link(address);
    if (url) {
      push(text.slice(from, i), '');
      push(address, url);
      from = i + address.length;
    }
    i += address.length - 1;
  }
  push(text.slice(from), '');
  return out;
}

/** Without markup and citation numbers, for the clipboard. */
function plainText(rows) {
  const words = (spans) => spans.map((span) => (span.n ? '' : span.text)).join('');
  return rows
    .map((row) => {
      if (row.type === 'code') return row.code;
      if (row.type === 'table')
        return row.cells.map((cells) => cells.map((cell) => words(cell.spans)).join('\t')).join('\n');
      const indent = '  '.repeat(Math.max(0, row.depth - 1));
      return row.type === 'hr' ? '' : indent + (row.mark && `${row.mark} `) + words(row.spans);
    })
    .join('\n')
    .trim();
}

/** Only http(s) on an allowed host. Entries may be "example.com", "example.com:8080" or "*.example.com". */
function safeLink(url, hosts) {
  const found = /^https?:\/\/([^\s/?#@\\:]+)(:\d+)?(?=[/?#]|$)/i.exec(url);
  if (!found) return null;
  const name = found[1].toLowerCase();
  const host = name + (found[2] || '');
  const allowed = hosts.some(
    (entry) => entry === host || entry === name || (entry.startsWith('*.') && name.endsWith(entry.slice(1))),
  );
  return allowed ? url : null;
}

module.exports = { parseMarkdown, linkAddresses, plainText, safeLink };
