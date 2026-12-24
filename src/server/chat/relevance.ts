import { coverage, type Frequencies, parseQuery, type Unit } from '../knowledge/query.ts';
import { tokenize } from '../knowledge/tokenize.ts';
import { type Block, splitBlocks, splitSentences } from './blocks.ts';

export interface Scored {
  block: Block;
  /** The nearest heading, or else the title. */
  heading: string;
  /** Weighted share of the question's words found in the block, 0..1. */
  coverage: number;
}

/** "哪一款" asks and names nothing that a text would have to contain. */
const WHICH = /哪[一两几]?[款个种台些](情况|时候|地方|东西)?/g;
/** An amount says what something costs, also where the word "price" is missing. */
const MONEY = /[¥￥$€£]\s?\d|\d\s?(元|块|万|usd|cny|rmb|eur)/i;
const PRICE = tokenize('价格 price');

/** Splitting text into words takes most of the time, so each text of a question is split only once. */
export type Words = Map<string, Set<string>>;

/** Judges parts of a few texts against one question. Words that appear everywhere in those texts count less. */
export class Relevance {
  private readonly units: Unit[];
  /** A follow-up such as "那年订呢" leans on the question before it. */
  private readonly before: Unit[];

  constructor(
    question: string,
    previous: string | null,
    private readonly texts: string[],
    private readonly words: Words = new Map(),
  ) {
    const counts = new Map<string, number>();
    const blocks = texts.flatMap((text) => splitBlocks(text));
    for (const { text } of blocks) {
      for (const token of this.wordsOf(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    const frequencies: Frequencies = { total: blocks.length, of: (token) => counts.get(token) ?? 0 };
    this.units = parseQuery(question.replace(WHICH, ' '), frequencies).units;
    this.before = previous ? parseQuery(previous, frequencies).units : [];
  }

  /** The question has no words to look for, as in "这是什么？". */
  get empty(): boolean {
    return this.size === 0;
  }

  /** Number of different words that are looked for. */
  get size(): number {
    return this.units.length + this.before.length;
  }

  /** The same texts judged against something else. */
  about(question: string): Relevance {
    return new Relevance(question, null, this.texts, this.words);
  }

  private wordsOf(text: string): Set<string> {
    const known = this.words.get(text);
    if (known) return known;
    const words = new Set(tokenize(text));
    this.words.set(text, words);
    return words;
  }

  /** Several texts count as one. */
  coverage(...texts: string[]): number {
    const words = new Set<string>();
    for (const text of texts) {
      for (const word of this.wordsOf(text)) words.add(word);
      if (MONEY.test(text)) for (const word of PRICE) words.add(word);
    }
    return coverage(this.units, words);
  }

  /** Splits a text into blocks and rates them. The words of a block count most, then its heading, then the path above. */
  rank(markdown: string, title = '', path = ''): Scored[] {
    return splitBlocks(markdown).map((block) => this.rate(block, title, path));
  }

  rate(block: Block, title = '', path = ''): Scored {
    const { text } = block;
    const heading = block.heading ?? path.split('›').at(-1)!.trim();
    const near = heading || title;
    const own = this.coverage(text);
    const all = this.coverage(text, near, title, path);
    return { block, heading: near, coverage: 0.25 * own + 0.55 * this.coverage(text, near) + 0.2 * all };
  }

  /** The run of sentences that says most about the question, in the original wording. */
  bestSentences(text: string, limit: number): string {
    if (text.length <= limit) return text.trim();
    const sentences = splitSentences(text);
    if (sentences.length === 0) return cut(text, limit);
    const scores = sentences.map((s) => this.coverage(s));
    let from = scores.indexOf(Math.max(...scores));
    let to = from + 1;
    let length = sentences[from]!.length;
    // What follows usually explains; what precedes is added only when it matters too.
    for (;;) {
      const next = sentences[to];
      const before = sentences[from - 1];
      if (next && length + next.length <= limit) {
        length += next.length;
        to++;
      } else if (before && length + before.length <= limit && scores[from - 1]! > 0) {
        length += before.length;
        from--;
      } else break;
    }
    return cut(sentences.slice(from, to).join('').trim(), limit);
  }
}

export function cut(text: string, limit: number): string {
  const chars = [...text.trim()];
  return chars.length <= limit
    ? chars.join('')
    : `${chars
        .slice(0, limit - 1)
        .join('')
        .trimEnd()}…`;
}
