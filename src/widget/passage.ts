/**
 * Finds a source snippet in the text of the page. The snippet comes from Markdown extracted on the server, the
 * page from the live DOM, so whitespace, punctuation, list markers and link targets differ. Comparing letters
 * and digits only makes both sides equal in the common case; the fallbacks handle small edits.
 */

const WORD = /[\p{L}\p{N}]/u;
const MIN_SEGMENT = 6;
const WINDOW = 12;

interface Normalized {
  text: string;
  /** Index in the source string for every char of `text`. */
  at: number[];
}

export function normalize(source: string): Normalized {
  const at: number[] = [];
  let text = '';
  let i = 0;
  for (const ch of source) {
    const code = ch.charCodeAt(0);
    const plain = code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : ch;
    if (WORD.test(plain)) {
      const lower = plain.toLowerCase();
      for (let k = 0; k < lower.length; k++) at.push(i);
      text += lower;
    }
    i += ch.length;
  }
  return { text, at };
}

/** Offsets [start, end) into `page`, in document order. Empty when the snippet is not on the page. */
export function findPassage(page: string, snippet: string): [number, number][] {
  const hay = normalize(page);
  const lines = snippet
    .replace(/\]\([^)\s]*\)/g, ']')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*+>#]+|\d{1,3}[.)])\s+/, ''));
  const full = normalize(lines.join('\n')).text;
  if (full.length < 4) return [];

  const span = (from: number, length: number): [number, number] => {
    const last = hay.at[from + length - 1]!;
    let end = last + (page.codePointAt(last)! > 0xffff ? 2 : 1);
    // The full stop or bracket after the last word is part of the sentence.
    while (/[.。!！?？)）\]」』”’]/.test(page[end] ?? '')) end++;
    return [hay.at[from]!, end];
  };

  const exact = hay.text.indexOf(full);
  if (exact >= 0) return [span(exact, full.length)];

  const found: { text: string; from: number }[] = [];
  for (const line of lines) {
    const whole = normalize(line).text;
    const parts = hay.text.includes(whole)
      ? [whole]
      : line
          .replace(/([。！？!?；;]|\.\s)/g, '$1\n')
          .split('\n')
          .map((part) => normalize(part).text);
    for (const text of parts) {
      const from = text.length >= MIN_SEGMENT ? hay.text.indexOf(text) : -1;
      if (from >= 0) found.push({ text, from });
    }
  }

  const spans: [number, number][] = [];
  if (found.length) {
    // The longest match is the least likely to be a coincidence; the others must be close to it.
    const anchor = found.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    const reach = full.length * 2 + 200;
    for (const { text } of found) {
      const from = hay.text.indexOf(text, Math.max(0, anchor.from - reach));
      if (from >= 0 && from <= anchor.from + reach) spans.push(span(from, text.length));
    }
  } else {
    const range = byWindows(hay.text, full);
    if (range) spans.push(span(range[0], range[1] - range[0]));
  }
  return merge(spans, page);
}

/** Votes with short overlapping windows: tolerates a changed word or an inserted footnote mark. */
function byWindows(hay: string, needle: string): [number, number] | null {
  const hits = new Map<number, [number, number, number]>();
  let windows = 0;
  for (let i = 0; i + WINDOW <= needle.length; i += WINDOW / 2) {
    windows++;
    const from = hay.indexOf(needle.slice(i, i + WINDOW));
    if (from < 0) continue;
    const key = Math.round((from - i) / 48);
    const range = hits.get(key) ?? [from, from, 0];
    hits.set(key, [Math.min(range[0], from), Math.max(range[1], from + WINDOW), range[2] + 1]);
  }
  let best: [number, number, number] | null = null;
  for (const range of hits.values()) if (!best || range[2] > best[2]) best = range;
  return best && best[2] >= Math.max(1, windows * 0.3) ? [best[0], best[1]] : null;
}

/** Spans become one when next to nothing stands between them, such as a full stop or a footnote number. */
function merge(spans: [number, number][], page: string): [number, number][] {
  const out: [number, number][] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && (from <= last[1] || normalize(page.slice(last[1], from)).text.length < 4))
      last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
