import type { Source } from '../shared/api.ts';

/** Some name the whole path to a section, "Roasting › Times", and others the section alone. */
const isWithin = (a: Source, b: Source) => !!b.heading && !!a.heading?.endsWith(` › ${b.heading}`);
const isSamePlace = (a: Source, b: Source) =>
  (a.url ?? a.title) === (b.url ?? b.title) && (a.heading === b.heading || isWithin(a, b) || isWithin(b, a));

const citedIn = (text: string) => new Set((text.match(/\d{1,2}(?=[\d,，、\s]*[\]】])/g) ?? []).map(Number));

/**
 * The sources by number, the way visitors see them: passages under the same heading of a page are one source with the
 * lowest of their numbers. Its snippet has those passages that the text cites, or else the first one.
 */
export function mergeSources(sources: Source[], text: string): Map<number, Source> {
  const cited = citedIn(text);
  const places: Source[][] = [];
  for (const source of sources) {
    const place = places.find(([first]) => isSamePlace(first!, source));
    if (place) place.push(source);
    else places.push([source]);
  }
  const merged = new Map<number, Source>();
  for (const [first, ...others] of places) {
    const all = [first!, ...others];
    const used = all.filter(({ n }) => cited.has(n));
    const lines = Array.from(
      new Set((used.length ? used : [first!]).flatMap(({ snippet }) => snippet.split('\n'))),
    );
    const whole = lines.filter((line) => !lines.some((other) => other !== line && other.includes(line)));
    const source = { ...first!, snippet: whole.join('\n') };
    for (const { n } of all) merged.set(n, source);
  }
  return merged;
}

/** Those that the text cites, each once. */
export function citedSources(merged: Map<number, Source>, text: string): Source[] {
  const cited = citedIn(text);
  return Array.from(new Set(Array.from(merged).flatMap(([n, source]) => (cited.has(n) ? source : []))));
}
