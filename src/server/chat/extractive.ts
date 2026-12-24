import type { Lang, Source } from '../../shared/api.ts';
import { type Block, headingsOf, introOf, isLabel, listItems, tableRows } from './blocks.ts';
import { excerpt, type Material, MIN_SCORE, type Passage } from './material.ts';
import { PHRASES } from './phrases.ts';
import { asksOverview, dependsOnPage, pointsAtPage } from './question.ts';
import { cut, type Relevance } from './relevance.ts';
import { SOURCE_NUMBERS } from './sentinels.ts';

const MIN_COVERAGE = 0.34;
/** A second part must be nearly as good as the first one and answer something the first one does not. */
const NEARLY = 0.8;
const ADDS = 0.15;
const TEXT_CHARS = { zh: 120, other: 480 };
const MAX_ROWS = 8;
const MAX_ITEMS = 10;

export interface Quote {
  text: string;
  sources: Source[];
}

interface Candidate {
  passage: Passage;
  block: Block;
  heading: string;
  at: number;
  value: number;
  /** Heading and text. */
  words: string;
}

/** Answers without a model by quoting the most relevant part of the material. Null when nothing fits. */
export function extract(material: Material, question: string, lang: Lang): Quote | null {
  const { relevance } = material;
  const passages = material.passages.filter(({ score }) => score >= MIN_SCORE);
  const page = passages.find((p) => p.onPage && p.source.heading === null);
  if (page && pointsAtPage(question) && asksOverview(question)) return overview(page, lang);

  // The search keeps the headings of a section as plain lines.
  const headings = new Set(
    passages.flatMap(({ source }) => source.heading?.split('›').map((h) => h.trim()) ?? []),
  );
  const isCaption = ({ kind, text }: Block) =>
    kind === 'text' && (isLabel(text) || headings.has(text.trim()));
  const wantsNumber = ASKS_NUMBER.test(question);
  const wantsList = ASKS_LIST.test(question);
  const candidates: Candidate[] = passages.flatMap((passage) => {
    const { source, text, score, onPage, isFaq } = passage;
    return relevance.rank(text, source.title, source.heading ?? '').flatMap((scored, at) => {
      const { block, heading } = scored;
      const words = `${heading}\n${block.text}`;
      const coverage = isFaq ? relevance.coverage(words) : scored.coverage;
      if (coverage < MIN_COVERAGE || isCaption(block)) return [];
      const value =
        coverage *
        (0.6 + 0.4 * score) *
        // A section about the question beats a sentence that mentions its words.
        (1 + 0.25 * relevance.coverage(heading)) *
        (onPage ? (dependsOnPage(question) ? 1.4 : 1.1) : 1) *
        (wantsList && (block.kind !== 'text' || isFaq) ? 1.4 : 1) *
        (wantsNumber && !/[\d一二三四五六七八九十两]/.test(block.text) ? 0.7 : 1) *
        (HAN.test(question) === HAN.test(block.text) ? 1 : 0.5);
      return { passage, block, heading, at, value, words };
    });
  });
  candidates.sort((a, b) => b.value - a.value);
  const first = candidates[0];
  if (!first) return page && dependsOnPage(question) && relevance.empty ? overview(page, lang) : null;

  const second =
    ASKS_TWICE.test(question) &&
    candidates.find(
      ({ block, value, words }) =>
        value >= first.value * NEARLY &&
        (block.kind === 'text' || first.block.kind === 'text') &&
        relevance.coverage(`${first.words}\n${words}`) >= relevance.coverage(first.words) + ADDS,
    );
  const chosen = second ? [first, second] : [first];
  // Inside a passage the original order reads best.
  if (second && second.passage === first.passage) chosen.sort((a, b) => a.at - b.at);

  const limit = HAN.test(first.block.text) ? TEXT_CHARS.zh : TEXT_CHARS.other;
  const texts = chosen.filter(({ block }) => block.kind === 'text').length;
  const cited = new Map<Passage, Source>();
  const parts = chosen.map(({ block, heading, passage }) => {
    const quoted = excerpt(block, relevance);
    if (!cited.has(passage)) {
      cited.set(passage, { ...passage.source, snippet: quoted, ...passage.shown, n: cited.size + 1 });
    }
    const mark = `[${cited.get(passage)!.n}]`;
    if (block.kind === 'text') {
      return `${withLabel(unnumbered(relevance.bestSentences(block.text, limit / texts)))} ${mark}`;
    }
    if (block.kind === 'list' && !wantsList && saysItAlone(quoted, block.text, heading, relevance)) {
      return `${unnumbered(oneLine(quoted).replace(ITEM_MARK, ''))} ${mark}`;
    }
    return `**${plain(heading)}** ${mark}\n\n${unnumbered(shorten(block, relevance))}`;
  });
  return { text: parts.join('\n\n'), sources: [...cited.values()] };
}

/** One item answers the question. Under a heading about the question the whole list does. */
function saysItAlone(item: string, list: string, heading: string, relevance: Relevance): boolean {
  const value = relevance.coverage(item);
  const others = listItems(list).items.filter((other) => !other.startsWith(item));
  return (
    relevance.coverage(heading) < value && others.every((other) => relevance.coverage(other) < value * 0.6)
  );
}

/** Opening paragraph and section names of the page the visitor is on. */
function overview({ text, source }: Passage, lang: Lang): Quote | null {
  const intro = introOf(text);
  const all = headingsOf(text).filter(({ level }) => level <= 3);
  const main = all.filter(({ level }) => level === 2);
  const headings = [...new Set((main.length > 1 ? main : all).map(({ title }) => plain(title)))];
  const parts: string[] = [];
  if (intro) {
    parts.push(`${cut(unnumbered(intro), HAN.test(intro) ? TEXT_CHARS.zh : TEXT_CHARS.other)} [1]`);
  }
  if (headings.length > 1) {
    const list = headings.slice(0, 8).map((heading) => `- ${cut(heading, 60)}`);
    parts.push(`**${PHRASES[lang].onThisPage}**${intro ? '' : ' [1]'}\n\n${list.join('\n')}`);
  }
  if (parts.length === 0) return null;
  return { text: parts.join('\n\n'), sources: [{ ...source, n: 1 }] };
}

const ASKS_NUMBER =
  /多少|几|多[久长大重高远快]|价格|费用|什么时候|\b(how (much|many|long|big|heavy|far|soon)|price|cost|when)\b/i;
/** Steps, conditions and contents are usually written as lists. */
const ASKS_LIST =
  /怎么|怎样|如何|哪些|步骤|流程|包含|包括|有什么|\b(how (do|to|can|should)|steps|which|include[sd]?)\b/i;
/** More than one clause or subject. Otherwise one passage is the answer. */
const ASKS_TWICE = /^[^,，;；、？?]*[,，;；、？?].*[\p{L}\p{N}]|和|与|以及|还有|\b(and|also)\b/su;
const HAN = /\p{Script=Han}/u;
const plain = (text: string) => text.replace(/[*_`]/g, '');

/** Footnote marks of the original would read as our citations. */
const unnumbered = (text: string) => text.replace(SOURCE_NUMBERS, '');

/** A short first line without punctuation names the paragraph below it. */
function withLabel(text: string): string {
  const [first = '', ...rest] = text.split('\n');
  return rest.length > 0 && isLabel(first, 30) ? `**${plain(first)}**\n\n${rest.join('\n')}` : text;
}

const ITEM_MARK = /^\s*([-*+•]|\d{1,3}[.)、])\s+/;

/** "3. 预热⏎G2 空筒预热 5 分钟" becomes "3. **预热**：G2 空筒预热 5 分钟". Inner lists keep their lines. */
function oneLine(item: string): string {
  const [first = '', ...rest] = item.split('\n');
  if (rest.length === 0 || rest.some((line) => ITEM_MARK.test(line))) return item;
  const mark = ITEM_MARK.exec(first)?.[0] ?? '';
  const title = first.slice(mark.length);
  const han = HAN.test(item);
  const body = rest.map((line) => line.trim()).join(han ? '' : ' ');
  return isLabel(title, 40)
    ? `${mark}**${plain(title)}**${han ? '：' : ': '}${body}`
    : `${first}${han ? '' : ' '}${body}`;
}

/** Long lists and tables are reduced to the rows that match. A table always keeps its head. */
function shorten({ kind, text }: Block, relevance: Relevance): string {
  const coverage = (line: string) => relevance.coverage(line);
  if (kind === 'code') return text;
  if (kind === 'list') {
    const { intro, items } = listItems(text);
    const kept = items.length <= MAX_ITEMS ? items : bestOf(items, MAX_ITEMS, coverage);
    return [...(intro ? [intro] : []), ...kept.map(oneLine)].join('\n');
  }
  const intro = text.split('\n').filter((line) => line.trim() && !line.includes('|'));
  const [head = [], ...body] = tableRows(text);
  const rows = body.length <= MAX_ROWS ? body : bestOf(body, MAX_ROWS, (row) => coverage(row.join(' ')));
  const lines = [head, head.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`);
  return [...intro, ...(intro.length > 0 ? [''] : []), ...lines].join('\n');
}

/** The items that match about as well as the best one, or the first ones when none does. */
function bestOf<T>(items: T[], limit: number, value: (item: T) => number): T[] {
  const values = items.map(value);
  const best = Math.max(...values);
  return items.filter((_, i) => best === 0 || values[i]! >= best * 0.6).slice(0, limit);
}
