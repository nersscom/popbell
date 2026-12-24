import type { Evidence, Source } from '../../shared/api.ts';
import { withoutSiteName } from './question.ts';
import { cut } from './relevance.ts';

const MAX_PLACES = 3;
const MAX_SNIPPET = 600;

/** The places in documents that an answer comes from. Quotes of one section belong together. */
export function placesOf(evidence: Evidence[]): Source[] {
  const places = new Map<string, Source>();
  for (const { docId, title, url, heading, quote } of evidence) {
    const key = `${docId}\n${heading}`;
    const known = places.get(key);
    if (known) known.snippet = cut(`${known.snippet}\n${quote}`, MAX_SNIPPET);
    else if (places.size < MAX_PLACES) {
      const name = cut(withoutSiteName(title), 120);
      places.set(key, { n: places.size + 1, title: name, url, heading, snippet: cut(quote, MAX_SNIPPET) });
    }
  }
  return [...places.values()];
}

/** A prepared answer with marks for its sources. */
export function withSources(answer: string, evidence: Evidence[]): { text: string; sources: Source[] } {
  const sources = placesOf(evidence);
  const marks = sources.map(({ n }) => `[${n}]`).join('');
  return { text: marks ? `${answer}${beforeMarks(answer)}${marks}` : answer, sources };
}

/** Marks stand on their own line after a table or a code block, which they would break. */
export const beforeMarks = (text: string): string =>
  /(^|\n)[ \t]*(\||```)[^\n]*$/.test(text) ? '\n\n' : ' ';
