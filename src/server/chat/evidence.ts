import type { Source } from '../../shared/api.ts';
import { amountsIn } from '../knowledge/query.ts';
import { tokenize } from '../knowledge/tokenize.ts';
import { isBodyRow, isLabel, listItems, splitBlocks, splitSentences } from './blocks.ts';
import type { Passage } from './material.ts';
import { cut } from './relevance.ts';
import { numbersIn, sentencesOf } from './support.ts';

const MARKS = /(?:[ \t]*\[\d{1,2}\])+/g;
/** Share of a sentence of the answer that a part of the original must contain, and that a second one must add. */
const MIN_SHARE = 0.4;
const MIN_ADDED = 0.2;
/** What this many of its numbers name together is no coincidence, whatever the language around them. */
const MIN_NUMBERS = 2;
/** Visitors look at a place, not at half a page. */
const MAX_PARTS = 4;
const MAX_CHARS = 400;

/** A sentence, an item or a row of the original. */
interface Part {
  text: string;
  words: Set<string>;
  /** Directly behind the part before it, in the same paragraph. */
  follows: boolean;
}

/**
 * Lets each source show what the finished answer took from it. Before the answer is written, only the question can tell
 * which sentences may matter, and in a table or a long section those are often the wrong ones.
 */
export function pinpoint(answer: string, sources: Source[], passages: Passage[] = []): Source[] {
  return sources.map((source) => {
    const originals = passages
      .filter(({ source: own, shown }) => {
        const { url, heading } = shown ?? own;
        return url === source.url && heading === source.heading;
      })
      .map(({ text, shown, around }) => (shown ? (around ?? '') : text));
    const snippet = evidenceFor(answer, source.n, [...originals, source.snippet]) ?? shortText(originals);
    return snippet ? { ...source, snippet } : source;
  });
}

/**
 * An answer in another language may share no word with its source. A row picked by the question would then be a guess,
 * so a short passage is shown as a whole.
 */
function shortText(originals: string[]): string | null {
  const parts = partsOf(originals);
  const text = joined(parts, new Set(parts));
  return [...text].length <= MAX_CHARS ? text : null;
}

/** The parts of the originals that the statements marked with [n] rest on, word for word. Null when none stands out. */
export function evidenceFor(answer: string, n: number, originals: string[]): string | null {
  const parts = partsOf(originals);
  const counts = new Map<string, number>();
  for (const { words } of parts) for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  const worth = (words: string[]) =>
    words.reduce(
      (sum, word) => sum + (counts.has(word) ? Math.log(1 + parts.length / counts.get(word)!) : 1),
      0,
    );

  const chosen = new Map<Part, number>();
  const choose = (sentence: string, around: Set<string>, minimum: number) => {
    let left = [...wordsOf(sentence)];
    const total = worth(left);
    for (const least of [minimum, MIN_ADDED]) {
      let best: { part: Part; gain: number; found: string[]; score: number } | null = null;
      for (const part of parts) {
        const found = left.filter((word) => part.words.has(word));
        const gain = worth(found) / total;
        if (gain < least && found.filter(isNumber).length < MIN_NUMBERS) continue;
        // Of two rows with the same number, the one that fits the sentences around is meant.
        const score =
          gain + worth([...around].filter((word) => part.words.has(word))) / worth([...around]) / 4;
        if (score > (best?.score ?? 0)) best = { part, gain, found, score };
      }
      if (!best) return;
      const { part, gain, found } = best;
      chosen.set(part, (chosen.get(part) ?? 0) + gain);
      left = left.filter((word) => !found.includes(word));
    }
  };

  for (const statement of statementsWith(answer, n)) {
    const words = wordsOf(statement);
    if (words.size === 0) continue;
    const before = chosen.size;
    for (const sentence of sentencesOf(statement)) choose(sentence, words, MIN_SHARE);
    if (chosen.size === before) choose(statement, words, MIN_SHARE / 2);
    // Of a sum such as "two cost $258" hardly a word stands in the original. The closest part is still the best one.
    if (chosen.size === before) choose(statement, words, MIN_SHARE / 4);
  }

  const kept = new Set<Part>();
  let length = 0;
  for (const [part] of [...chosen].sort(([, a], [, b]) => b - a).slice(0, MAX_PARTS)) {
    if (kept.size > 0 && length + part.text.length > MAX_CHARS) continue;
    kept.add(part);
    length += part.text.length;
  }
  return cut(joined(parts, kept), MAX_CHARS) || null;
}

/** What the answer says before each [n], back to the mark before it. */
function statementsWith(answer: string, n: number): string[] {
  const statements: string[] = [];
  const marks = [...answer.matchAll(MARKS)];
  marks.forEach(({ 0: mark, index }, i) => {
    if (!mark.includes(`[${n}]`)) return;
    const before = marks[i - 1];
    statements.push(answer.slice(before ? before.index + before[0].length : 0, index));
    // "It depends [1]:" also speaks for the list below it, and the last mark for the rest.
    const next = marks[i + 1];
    const after = answer.slice(index + mark.length, next?.index);
    if (!next || /^\s*[:：]/.test(after)) statements.push(after);
  });
  return statements;
}

function partsOf(originals: string[]): Part[] {
  const parts: Part[] = [];
  const seen = new Set<string>();
  const add = (text: string, follows = false) => {
    const words = wordsOf(text);
    const key = text.replace(/[^\p{L}\p{N}]/gu, '');
    if (words.size === 0 || seen.has(key)) return;
    seen.add(key);
    parts.push({ text: text.trim(), words, follows });
  };
  for (const { kind, text } of originals.flatMap(splitBlocks)) {
    if (kind === 'table') for (const row of text.split('\n').filter(isBodyRow)) add(row);
    else if (kind === 'list') {
      const { intro, items } = listItems(text);
      for (const item of [intro, ...items]) add(item);
    } else if (kind === 'code') add(text);
    else if (!isLabel(text)) {
      let before = '\n';
      for (const sentence of splitSentences(text)) {
        add(sentence, !before.endsWith('\n'));
        before = sentence;
      }
    }
  }
  return parts;
}

/** In the order of the page. Sentences next to each other stay one text. */
function joined(parts: Part[], kept: Set<Part>): string {
  let text = '';
  parts.forEach((part, i) => {
    if (!kept.has(part)) return;
    const glued = part.follows && kept.has(parts[i - 1]!);
    const space = /[\p{Script=Han}。！？”）]$/u.test(text) ? '' : ' ';
    text += `${text && (glued ? space : '\n')}${part.text}`;
  });
  return text;
}

const isNumber = (word: string) => word.startsWith('#');

/** "G2" names a thing and counts nothing. */
const NAME = /\p{Script=Latin}[\p{Script=Latin}-]*\d[\d.]*/gu;

/** Numbers by value as well, so that "1,299" is found as "1299" and "9:30" as "9 分 30 秒". */
const wordsOf = (text: string) =>
  new Set([
    // "Canadá" is "Canada" in the source.
    ...tokenize(
      text
        .normalize('NFD')
        .replace(/(?<=\p{Script=Latin})[\u0300-\u036f]+/gu, '')
        .normalize('NFC'),
    ),
    // "Two cost $258" rests on the row with a price in it, although that has another number.
    ...amountsIn(text),
    ...Array.from(numbersIn(text.replace(NAME, ' ')), (number) => `#${number}`),
  ]);
