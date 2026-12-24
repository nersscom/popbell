import type { Site } from '../contracts.ts';
import type { Extension } from './index.ts';

/** What the owner has written, as the window of a visitor shows it. Without an add-on everything stays as it is. */
export interface OwnersTexts {
  /** Neither the owner nor our own words in English and Chinese can be read by this visitor as they are. */
  isForeign: boolean;
  /** Suggested questions. One that the visitor could not read is left out. */
  questions(texts: string[]): string[];
  /** Everything else is better in another language than missing. */
  lines<K extends string>(texts: Record<K, string>): Record<K, string>;
}

export function ownersTexts(extension: Extension | null | undefined, site: Site, tag: string): OwnersTexts {
  const read = (texts: string[]) => {
    const own = texts.length > 0 && extension?.texts?.(site, tag, texts);
    return own && own.length === texts.length ? own : texts;
  };
  return {
    isForeign: !/^(zh|en)\b/.test(tag) && Boolean(extension?.texts?.(site, tag, [])),
    questions: (texts) => read(texts).filter((text) => text !== null),
    lines(texts) {
      const keys = (Object.keys(texts) as (keyof typeof texts)[]).filter((key) => texts[key].trim());
      const own = read(keys.map((key) => texts[key]));
      return { ...texts, ...Object.fromEntries(keys.map((key, i) => [key, own[i] ?? texts[key]])) };
    },
  };
}
