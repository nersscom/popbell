/**
 * Finds a quote in a document. Only spacing, character width and Markdown marks may differ: models drop them when
 * they copy. Any other difference means that the document does not say it.
 */

/** Takes the place of notation, so that positions stay the same. */
const NOTHING = '\0';
const nothing = (match: string) => NOTHING.repeat(match.length);

const LINK = /!?\[([^[\]\n]{0,300})\]\([^()\s]{0,2000}\)/g;
/** The line below a table's head, and horizontal rules. */
const RULE = /^[ \t|:*_-]+$/gm;
const LINE_MARK = /^[ \t>]*(?:#{1,6}|[-*+•]|\d{1,3}[.)、])(?=[ \t])/gm;
const MARKS = /[*_`#>]/g;
const INVISIBLE = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

/** The brackets of numbers and the "<" of tags are the ones that `data` in chat/prompt.ts changes. */
const SAME: Record<string, string> = {
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
  '‹': '<',
  '[': '(',
  ']': ')',
  '【': '(',
  '】': ')',
};
const fold = new Map<string, string>();

function plainChar(char: string): string {
  let plain = fold.get(char);
  if (plain === undefined) {
    const narrow = char.normalize('NFKC');
    plain = SAME[narrow] ?? (/^[\u2010-\u2015\u2212]$/.test(narrow) ? '-' : narrow);
    if (fold.size < 30_000) fold.set(char, plain);
  }
  return plain;
}

interface Plain {
  text: string;
  /** Position in the source for every character of the text. */
  at: number[];
}

function plainOf(source: string): Plain {
  const marked = source
    .replace(RULE, nothing)
    .replace(LINE_MARK, nothing)
    .replace(LINK, (match: string, label: string) => {
      const start = match.indexOf('[') + 1;
      return NOTHING.repeat(start) + label + NOTHING.repeat(match.length - start - label.length);
    })
    .replace(MARKS, NOTHING)
    .replace(INVISIBLE, nothing);
  const at: number[] = [];
  let text = '';
  // Reading it from `text` would copy everything written so far, for every word.
  let last = '';
  let gap = false;
  for (let i = 0; i < marked.length; i++) {
    const char = marked[i]!;
    if (char === NOTHING) continue;
    if (char === '|' || /\s/.test(char)) {
      gap = true;
      continue;
    }
    const plain = plainChar(char);
    // "1 | 2 年" is not "12 年" and "no table" is not "notable". Elsewhere a space is only typography.
    if (gap && runsOn(last, plain[0])) {
      text += ' ';
      at.push(i);
    }
    gap = false;
    for (let k = 0; k < plain.length; k++) at.push(i);
    text += plain;
    last = plain.at(-1) ?? last;
  }
  return { text, at };
}

const runsOn = (left = '', right = '') =>
  (/\d/.test(left) && /\d/.test(right)) || (/[a-z]/i.test(left) && /[a-z]/i.test(right));

/** For the length of a quote: what is left of it without spacing and marks. */
export const plainQuote = (quote: string): string => plainOf(quote).text;

/** Returns the passage as it stands in the document, or null. The document is prepared once, for many quotes. */
export function quoteFinder(source: string): (quote: string) => string | null {
  let plain: Plain | undefined;
  return (quote) => {
    const wanted = quote.trim();
    if (!wanted) return null;
    if (source.includes(wanted)) return wanted;
    const { text } = plainOf(wanted);
    if (!text) return null;
    plain ??= plainOf(source);
    const from = plain.text.indexOf(text);
    if (from < 0) return null;
    return whole(source, plain.at[from]!, plain.at[from + text.length - 1]! + 1);
  };
}

/** A link that was cut at its label is completed, so that its notation does not show. */
function whole(source: string, from: number, to: number): string {
  const start = source[from - 1] === '[' ? from - 1 : from;
  const cut = source.slice(start, to);
  const target =
    cut.lastIndexOf('[') > cut.lastIndexOf(']')
      ? (/^\]\([^()\s]{0,2000}\)/.exec(source.slice(to, to + 2010))?.[0] ?? '')
      : '';
  return cut + target;
}
