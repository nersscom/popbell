/** A passage of a source, as it is shown here and as the browser finds it on the page it comes from. */

/** Snippets are Markdown. This is running text. */
export const tidy = (text: string) =>
  plain(text)
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const plain = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#+|[-*+>]|\d{1,3}[.)])\s+/gm, '')
    .replace(/[*`]{1,3}|^[ \t|:-]+$/gm, '');

/** From here on the end of a passage is given as well, which tolerates small differences in between. */
const LONG = 40;
const MIN_LINE = 8;
const MAX_LINES = 4;

/**
 * The address with a text fragment, with which the browser itself scrolls to the passage and marks it. Browsers that
 * do not know it open the page as usual.
 */
export function withPassage(url: string, snippet: string): string {
  // A fragment of its own may be what the page is chosen by.
  if (url.includes('#') || !/^https?:/i.test(url)) return url;
  const lines = plain(snippet)
    .split('\n')
    .map(partsOf)
    .filter((parts) => parts.length > 0);
  // A short line, such as a heading, may well stand somewhere else first, for example in the menu.
  const telling = lines.filter((parts) => parts.join('').length >= MIN_LINE);
  const texts = (telling.length ? telling : lines).slice(0, MAX_LINES).map((parts) => {
    const [from, to] = parts.length > 1 ? [parts[0]!, parts[parts.length - 1]!] : ends(parts[0]!);
    return `text=${[from, to]
      .filter(Boolean)
      .map((part) => encode(part!))
      .join(',')}`;
  });
  return texts.length ? `${url}#:~:${Array.from(new Set(texts)).join('&')}` : url;
}

/** Sentences and table cells. The browser does not find text that goes on in the next one. */
const partsOf = (line: string) =>
  line
    .replace(/[。！？!?；;]|\.\s/g, '$&\n')
    .split(/[\n|]/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    // The last sentence may be cut off.
    .filter((part) => /[\p{L}\p{N}]/u.test(part) && !part.endsWith('…'));

/** The first and the last clause of a long sentence. */
function ends(sentence: string): string[] {
  const clauses = sentence.length > LONG ? sentence.replace(/[，,、：:]/g, '$&\n').split('\n') : [];
  return clauses.length > 1 ? [clauses[0]!, clauses[clauses.length - 1]!.trim()] : [sentence];
}

/** A hyphen would mean that this is only what stands before the passage. */
const encode = (text: string) => encodeURIComponent(text).replace(/-/g, '%2D');
