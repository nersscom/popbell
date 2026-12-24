/** The sources the way visitors see them: passages under the same heading of a page are one source. */

/** Some name the whole path to a section, "Roasting › Times", and others the section alone. */
const isWithin = (a, b) => !!b.heading && !!a.heading && a.heading.endsWith(` › ${b.heading}`);
const isSamePlace = (a, b) =>
  (a.url || a.title) === (b.url || b.title) &&
  ((a.heading || '') === (b.heading || '') || isWithin(a, b) || isWithin(b, a));

const citedIn = (text) => new Set((text.match(/\d{1,2}(?=[\d,，、\s]*[\]】])/g) || []).map(Number));

/**
 * A map from each number to its source, which has the lowest number of its place. Its snippet has those passages that
 * the text cites, or else the first one.
 */
function mergeSources(sources, text) {
  const cited = citedIn(text);
  const places = [];
  for (const source of sources) {
    const place = places.find(([first]) => isSamePlace(first, source));
    if (place) place.push(source);
    else places.push([source]);
  }
  const merged = new Map();
  for (const all of places) {
    const used = all.filter(({ n }) => cited.has(n));
    const said = new Set();
    for (const { snippet } of used.length ? used : all.slice(0, 1)) {
      for (const line of snippet.split('\n')) said.add(line);
    }
    const lines = Array.from(said);
    const whole = lines.filter((line) => !lines.some((other) => other !== line && other.includes(line)));
    const source = { ...all[0], snippet: whole.join('\n') };
    for (const { n } of all) merged.set(n, source);
  }
  return merged;
}

/** Those that the text cites, each once. */
function citedSources(merged, text) {
  const cited = citedIn(text);
  return Array.from(new Set(Array.from(merged.keys(), (n) => cited.has(n) && merged.get(n)))).filter(Boolean);
}

module.exports = { citedSources, mergeSources };
