import type { PageContext, Source } from '../../shared/api.ts';
import type { Hit, Knowledge, KnownPage, Site } from '../contracts.ts';
import { parseQuery } from '../knowledge/query.ts';
import { type Block, headingsOf, introOf, isBodyRow, isLabel, listItems, splitBlocks } from './blocks.ts';
import { plainUrl } from './page.ts';
import { placesOf } from './prepared.ts';
import { asksOverview, dependsOnPage, isFollowUp, pointsAtPage, withoutSiteName } from './question.ts';
import { cut, Relevance, type Words } from './relevance.ts';

export interface Passage {
  source: Source;
  text: string;
  score: number;
  /** The visitor is looking at this page. */
  onPage: boolean;
  /** An FAQ entry: the title is a question and the text its answer. */
  isFaq: boolean;
  /** For an answer written by the model: the passage that it comes from, for the visitor to look at. */
  shown?: Source;
  /** The section around that passage, because the answer may rest on another sentence of it. */
  around?: string;
}

export interface Material {
  passages: Passage[];
  /** Server-side copy of the visitor's page, when it is indexed. */
  known: KnownPage | null;
  /** True when text sent by the browser is among the passages. Such an answer must not be cached. */
  fromBrowser: boolean;
  /** Nothing fits well. The passages are only the least bad ones. */
  isWeak: boolean;
  relevance: Relevance;
}

/** Numbers sources by their place in the list. */
export const numbered = (sources: Source[]): Source[] =>
  sources.map((source, i) => ({ ...source, n: i + 1 }));

const MAX_HITS = 6;
export const MIN_SCORE = 0.2;
/** Next to a passage that fits well, one with a small part of its score only costs tokens. */
const NEAR_BEST = 0.4;
/** Weaker passages fill up to this many: a question in several parts or in another language has a low score everywhere. */
const ENOUGH_HITS = 4;
/** A second search adds to the first one. Half of an answer that was found must not get lost. */
const KEPT_HITS = 3;
const MAX_PASSAGE_CHARS = 1500;
const MAX_PAGE_CHARS = 2600;
const MAX_TOTAL_CHARS = 8000;
/** This much of a long page is read closely. Splitting text into words takes a millisecond per 1000 characters. */
const MAX_RATED_CHARS = 5000;
const PART_CHARS = 500;
const MAX_WANTED_WORDS = 60;
const SNIPPET_CHARS = 220;
/** With a passage this good, the browser's copy of an unknown page adds nothing. */
const GOOD_SCORE = 0.55;

export async function gather(
  knowledge: Knowledge,
  input: {
    site: Site;
    question: string;
    previous: string | null;
    page: PageContext;
    known: KnownPage | null;
    /** Other words for the question. */
    also?: string[];
  },
): Promise<Material> {
  const { site, question, previous, page, known, also = [] } = input;
  const before = previous && isFollowUp(question) ? previous.slice(0, 200) : null;
  const about = [question, page.selection, ...also].filter(Boolean).join(' ');
  const texts = [...readings(input, before, known), ...also];
  const found = await search(knowledge, site.id, page.url, texts, also.length > 0 ? KEPT_HITS : 0);
  const floor = Math.max(MIN_SCORE, NEAR_BEST * Math.max(0, ...found.map(({ score }) => score)));
  const good = found.filter((hit) => hit.score >= floor);
  const weak = found.filter((hit) => hit.score < floor);
  const hits = readable([...good, ...weak.slice(0, Math.max(0, ENOUGH_HITS - good.length))], question);

  const words: Words = new Map();
  const passages: Omit<Passage, 'source'>[] = [];
  const sources: Omit<Source, 'n' | 'snippet'>[] = [];
  let total = 0;
  const add = (source: Omit<Source, 'n' | 'snippet'>, passage: Omit<Passage, 'source'>) => {
    if (!passage.text.trim() || total + passage.text.length > MAX_TOTAL_CHARS) return;
    total += passage.text.length;
    sources.push(source);
    passages.push(passage);
  };

  const wantsPage = dependsOnPage(question) || asksOverview(question) || Boolean(page.selection);
  let fromBrowser = false;
  let whole: string | null = null;
  if (known && wantsPage) {
    const isSame = (hit: Hit) => hit.docId === known.docId;
    whole = known.docId;
    add(
      { title: known.title, url: known.url, heading: null },
      {
        text: focus(known.content, about, MAX_PAGE_CHARS, words),
        // A search result inside this text says how well it fits.
        score: Math.max(pointsAtPage(question) ? 1 : 0.5, ...hits.filter(isSame).map((hit) => hit.score)),
        onPage: true,
        isFaq: false,
      },
    );
  } else if (!known && page.excerpt && (wantsPage || (hits[0]?.score ?? 0) < GOOD_SCORE)) {
    fromBrowser = true;
    add(
      { title: page.title || plainUrl(null, page.url), url: page.url || null, heading: null },
      {
        text: page.excerpt.slice(0, MAX_PAGE_CHARS),
        score: pointsAtPage(question) ? 1 : 0.5,
        onPage: true,
        isFaq: false,
      },
    );
  }
  for (const hit of hits.slice(0, MAX_HITS)) {
    if (hit.docId === whole && isInside(hit, passages[0]!.text)) continue;
    add(
      { title: hit.title, url: hit.url, heading: hit.heading },
      {
        text: hit.text.slice(0, MAX_PASSAGE_CHARS),
        score: hit.score,
        onPage: hit.onPage,
        isFaq: hit.url === null && hit.chunkId === 0,
        ...(hit.evidence?.length && shownFor(knowledge, site.id, placesOf(hit.evidence)[0]!)),
      },
    );
  }

  const relevance = new Relevance(
    question,
    before,
    passages.map((passage) => passage.text),
    words,
  );
  // The visitor's own words may not occur in the passage at all.
  const wider = also.length ? relevance.about([question, ...also].join('\n')) : relevance;
  return {
    passages: passages.map((passage, i) => ({
      ...passage,
      source: {
        n: i + 1,
        ...sources[i]!,
        title: cut(withoutSiteName(sources[i]!.title), 120),
        snippet: snippet(passage.text, wider),
      },
    })),
    known,
    fromBrowser,
    isWeak: passages.every(({ score }) => score < MIN_SCORE),
    relevance,
  };
}

function shownFor(knowledge: Knowledge, siteId: string, shown: Source): Pick<Passage, 'shown' | 'around'> {
  const page = shown.url && shown.heading ? knowledge.getPage(siteId, shown.url) : null;
  return { shown, around: page ? sectionOf(page.content, shown.heading!) : '' };
}

/** The text below a heading, up to the next one of the same rank. Empty when there is no such heading. */
function sectionOf(content: string, heading: string): string {
  const title = heading.split('›').at(-1)!.trim();
  const lines = content.split('\n');
  const levels = lines.map((line) => headingsOf(line)[0]);
  const from = levels.findIndex((found) => found?.title === title);
  if (from < 0) return '';
  const to = levels.findIndex((found, i) => i > from && found && found.level <= levels[from]!.level);
  return lines.slice(from + 1, to < 0 ? undefined : to).join('\n');
}

/**
 * What the question may mean. "年订多少钱" can start a new topic or continue the last one, and "多少钱" is about the
 * page. Each reading is searched on its own, because extra words would push down passages that match without them.
 */
function readings(
  { question, page }: { question: string; page: PageContext },
  before: string | null,
  known: KnownPage | null,
): string[] {
  const texts = [question];
  // "And the one after that?" has no word to look for.
  if (before) texts.push(`${question} ${before}`, before);
  const title = known?.title ?? page.title;
  if (page.selection) texts.push(`${question} ${page.selection.slice(0, 200)}`);
  else if (title && dependsOnPage(question)) texts.push(`${question} ${withoutSiteName(title)}`);
  return texts;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** Of the characters in a text. An English page may name a Chinese product, and a Chinese one may be full of code. */
const CJK_SHARE = 0.1;

/**
 * A website in two languages says everything twice. Once the visitor's language has a good passage, one in the other
 * writing only counts when it fits better.
 */
function readable(hits: Hit[], question: string): Hit[] {
  const asksInCjk = question.search(CJK) >= 0;
  const isOwn = ({ text }: Hit) => (text.match(CJK)?.length ?? 0) > text.length * CJK_SHARE === asksInCjk;
  const best = Math.max(0, ...hits.filter(isOwn).map(({ score }) => score));
  return best < GOOD_SCORE ? hits : hits.filter((hit) => isOwn(hit) || hit.score > best);
}

/**
 * Takes turns between the readings, so that each contributes its best passages. The first `keep` for the question as
 * it was asked always stay.
 */
async function search(
  knowledge: Knowledge,
  siteId: string,
  pageUrl: string,
  texts: string[],
  keep: number,
): Promise<Hit[]> {
  const results = await Promise.all(
    texts.map((text) => knowledge.search(siteId, { text, ...(pageUrl && { pageUrl }), limit: MAX_HITS + 2 })),
  );
  const merged = new Map<string, Hit>();
  const add = (hit: Hit | undefined) => {
    const key = hit && `${hit.docId}#${hit.chunkId}`;
    if (key && hit.score > (merged.get(key)?.score ?? 0)) merged.set(key, hit);
  };
  results[0]!.slice(0, keep).forEach(add);
  for (let i = 0; i < MAX_HITS + 2; i++) for (const hits of results) add(hits[i]);
  return [...merged.values()];
}

const isInside = (hit: Hit, text: string) => text.includes(hit.text.slice(0, 200));

/** A long page is reduced to its opening and the parts that match the question, in page order. */
export function focus(content: string, question: string, limit: number, words: Words): string {
  if (content.length <= limit) return content;
  const blocks = splitBlocks(sift(content, question));
  const texts = blocks.map((block) => block.text);
  const relevance = new Relevance(question, null, texts, words);
  const ranked = blocks.map((block, at) => ({ ...relevance.rate(block), at }));
  const chosen = new Set<number>();
  let length = 0;
  const take = (at: number) => {
    const size = ranked[at]!.block.text.length;
    if (chosen.has(at) || length + size > limit) return;
    chosen.add(at);
    length += size;
  };
  if (ranked[0]) take(0);
  const byCoverage = [...ranked].sort((a, b) => b.coverage - a.coverage || a.at - b.at);
  for (const { at } of byCoverage) take(at);
  if (chosen.size === 0) return content.slice(0, limit);

  let heading: string | null = null;
  const parts: string[] = [];
  for (const { block, at } of ranked) {
    if (!chosen.has(at)) continue;
    if (block.heading && block.heading !== heading) parts.push(`## ${block.heading}`);
    heading = block.heading;
    parts.push(block.text);
  }
  return parts.join('\n\n');
}

/** Of a very long page, the opening and the parts that contain the rarest words of the question, in page order. */
function sift(page: string, question: string): string {
  if (page.length <= MAX_RATED_CHARS) return page;
  const parts = cutAtLines(page);
  const texts = parts.map(({ text }) => text.toLowerCase());
  const values = parts.map(({ start }) => (start === 0 ? Number.POSITIVE_INFINITY : 0));
  const wanted = parseQuery(question, { total: 0, of: () => 0 }).tokens.slice(0, MAX_WANTED_WORDS);
  for (const word of wanted) {
    const found = texts.flatMap((text, at) => (text.includes(word) ? at : []));
    for (const at of found) values[at]! += Math.log(1 + texts.length / found.length);
  }
  return [...parts.keys()]
    .sort((a, b) => values[b]! - values[a]! || a - b)
    .slice(0, MAX_RATED_CHARS / PART_CHARS)
    .sort((a, b) => a - b)
    .map((at) => `${headingAbove(page, parts[at]!.start)}${parts[at]!.text}`)
    .join('\n\n');
}

/** Parts of limited size that end with a paragraph if possible, or else with a line. */
function cutAtLines(page: string): { start: number; text: string }[] {
  const parts = [];
  for (let start = 0; start < page.length; ) {
    const window = page.slice(start, start + PART_CHARS);
    const isLast = window.length < PART_CHARS;
    const length = isLast ? 0 : Math.max(window.lastIndexOf('\n\n'), 0) || window.lastIndexOf('\n');
    const text = length > 0 ? window.slice(0, length) : window;
    parts.push({ start, text });
    start += text.length;
  }
  return parts;
}

/** The heading a part belongs to, as a line of its own. */
function headingAbove(page: string, start: number): string {
  const at = start === 0 ? -1 : page.lastIndexOf('\n#', start);
  const [found] = at < 0 ? [] : headingsOf(page.slice(at + 1, at + 500).split('\n', 1)[0]!);
  return found ? `## ${found.title}\n` : '';
}

/** Verbatim text the widget can find and highlight on the source page. */
function snippet(text: string, relevance: Relevance): string {
  const ranked = relevance.rank(text).filter(({ block }) => !isLabel(block.text));
  const best = ranked.reduce((a, b) => (b.coverage > a.coverage ? b : a), ranked[0]!);
  if (!best || best.coverage === 0) return cut(introOf(text) ?? ranked[0]?.block.text ?? text, SNIPPET_CHARS);
  return excerpt(best.block, relevance);
}

/** The sentences, the item or the row that matters most. */
export function excerpt({ kind, text }: Block, relevance: Relevance): string {
  if (kind === 'text') return relevance.bestSentences(text, SNIPPET_CHARS);
  const parts = kind === 'list' ? listItems(text).items : text.split('\n').filter(isBodyRow);
  const values = parts.map((part) => relevance.coverage(part));
  return cut(parts[values.indexOf(Math.max(...values))] ?? text, SNIPPET_CHARS);
}
