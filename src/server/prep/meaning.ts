import { type Meaning, readMeaning, SAME_QUESTION, similarity } from '../knowledge/faq.ts';
import { tokenize } from '../knowledge/tokenize.ts';

const MAX_KNOWN = 20_000;

/** Compares questions by the same rules that decide which prepared answer a visitor gets. */
export function createMeanings() {
  const meanings = new Map<string, Meaning>();
  const words = new Map<string, Set<string>>();

  /** Reading a question takes much longer than comparing two, and each one is compared with hundreds. */
  function remembered<T>(known: Map<string, T>, text: string, read: (text: string) => T): T {
    let value = known.get(text);
    if (value === undefined) {
      value = read(text);
      if (known.size >= MAX_KNOWN) known.clear();
      known.set(text, value);
    }
    return value;
  }
  const meaningOf = (text: string) => remembered(meanings, text, readMeaning);
  const wordsOf = (text: string) => remembered(words, text, (asked) => new Set(tokenize(asked)));

  return {
    same: (a: string, b: string): boolean => similarity(meaningOf(a), meaningOf(b)) >= SAME_QUESTION,

    /** Share of the words that two questions have in common, 0..1. */
    likeness(a: string, b: string): number {
      const [left, right] = [wordsOf(a), wordsOf(b)];
      let shared = 0;
      for (const word of left) if (right.has(word)) shared++;
      return shared === 0 ? 0 : shared / Math.min(left.size, right.size);
    },
  };
}

export type Meanings = ReturnType<typeof createMeanings>;
