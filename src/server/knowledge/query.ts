/** Turns a question into the words that matter, and measures how much of it a passage covers. */
import { normalize, splitRuns, tokenize, type Word } from './tokenize.ts';
import { ASKS, GENERAL, SYNONYMS } from './words.ts';

export interface Unit {
  /** Tokens that count as this word being present: first the visitor's own, then synonyms. */
  own: Word | null;
  synonyms: string[][];
  /** Mark of texts that show an amount of this kind, see `amountsIn`. */
  amount?: string;
  /** Stands for what a question word asks for, not for something the visitor named. */
  asks?: boolean;
  /** Rare words say more than common ones. */
  weight: number;
}

export interface Query {
  units: Unit[];
  /** Tokens for the full-text search. */
  tokens: string[];
}

/** Number of passages that contain a token, and of all passages. */
export interface Frequencies {
  total: number;
  of(token: string): number;
}

const MAX_CHARS = 1000;
const MAX_UNITS = 40;
/** Credit for a synonym, for a word matched only by its parts, and for a lone Chinese character. */
const SYNONYM = 0.85;
const PARTIAL = 0.8;
const SINGLE = 0.5;
/** Credit for an amount without the word for it: "7.8 kg" where a weight is asked for. */
const SHOWN = 0.5;
/** Weight of what a question word asks for, against the average of the visitor's own words. */
const ASKED = 0.6;
/** What is left of the weight of a word such as "machine". Less than what is asked for. */
const VAGUE = 0.25;

interface Phrase {
  text: string;
  cjk: boolean;
  /** Stems, stop words included, to find the phrase in a Latin question. */
  sequence: string[];
  tokens: string[];
  others: string[][];
  amount: string | undefined;
}

const AMOUNTS = ASKS.map(({ words, ...rest }) => ({
  ...rest,
  words,
  tokens: words.map(phraseTokens),
  mark: `amount:${words[0]}`,
}));
const PHRASES: Phrase[] = buildPhrases();

function buildPhrases(): Phrase[] {
  const byText = new Map<string, Phrase>();
  for (const group of SYNONYMS) {
    for (const text of group) {
      const phrase = byText.get(text) ?? {
        text,
        cjk: /\p{Script=Han}/u.test(text),
        sequence: sequenceOf(text),
        tokens: phraseTokens(text),
        others: [],
        amount: AMOUNTS.find(({ words }) => words.includes(text))?.mark,
      };
      for (const other of group) {
        const tokens = phraseTokens(other);
        if (other !== text && tokens.length > 0) phrase.others.push(tokens);
      }
      byText.set(text, phrase);
    }
  }
  return [...byText.values()].sort((a, b) => b.text.length - a.text.length);
}

function sequenceOf(text: string): string[] {
  return splitRuns(text).flatMap((run) => run.map((word) => word.tokens[0] ?? word.parts[0]!));
}

/** The strongest token of each word. */
function phraseTokens(text: string): string[] {
  return splitRuns(text).flatMap((run) => run.filter((word) => !word.stop).map((word) => word.tokens[0]!));
}

/** As typed on a phone: "how much r 2 of them", "do u ship". Takes text in lower case. */
export const spelledOut = (text: string) =>
  text
    .replace(/\bu\b(?!\.)/g, 'you')
    .replace(/\bur\b/g, 'your')
    .replace(/(?<=\b(?:how|what|whats|where|when|who|why|much|many|you|we|they) )r\b(?! [&+])/g, 'are');

/** Marks for the amounts in a text, to be added to its tokens: "¥899" is a price and "7.8 kg" a weight. */
export function amountsIn(text: string): string[] {
  const plain = normalize(text);
  return AMOUNTS.flatMap(({ shows, mark }) => (shows.test(plain) ? [mark] : []));
}

/** What a heading asks for: "How long a roast takes" stands above durations, although no word says so. */
export function askedIn(heading: string): string[] {
  const plain = normalize(heading);
  return AMOUNTS.flatMap(({ ask, tokens }) => (ask && plain.search(ask) >= 0 ? tokens[0]! : []));
}

/** Rare on most websites, so they would weigh more than the subject. "Plus" alone is often the name of a plan. */
const LINKING = /\bhow many\b|\bplus (?=(the )?(shipping|delivery|postage|tax|vat)\b)/g;

export function parseQuery(question: string, frequencies: Frequencies): Query {
  let rest = spelledOut(normalize(question.slice(0, MAX_CHARS)));
  const units: Unit[] = [];
  const seen = new Set<string>();
  const add = (own: Word | null, synonyms: string[][], amount?: string) => {
    const key = own?.tokens[0] ?? synonyms[0]?.join(' ');
    if (!key || seen.has(key) || units.length >= MAX_UNITS) return;
    seen.add(key);
    units.push({ own, synonyms, amount, weight: weigh(own, synonyms, frequencies) });
  };

  const asked = AMOUNTS.filter(({ ask }) => {
    const found = ask ? rest.replace(ask, ' ') : rest;
    const isAsked = found !== rest;
    rest = found;
    return isAsked;
  });
  rest = rest.replace(LINKING, ' ');
  // Phrases first and longest first, so that "shipping fee" is not read as "shipping" and "fee".
  let words = latinWords(rest);
  for (const phrase of PHRASES) {
    const found = phrase.cjk ? cutText(rest, phrase.text) : cutSequence(rest, words, phrase.sequence);
    if (found === null) continue;
    rest = found;
    words = latinWords(rest);
    const own = splitRuns(phrase.text)
      .flat()
      .filter((word) => !word.stop);
    add(own.length === 1 ? own[0]! : own.length > 1 ? together(own) : null, phrase.others, phrase.amount);
  }
  for (const run of splitRuns(rest)) {
    for (const word of resegment(run, frequencies)) if (!word.stop) add(word, perUnit(word));
  }
  const average = units.reduce((sum, { weight }) => sum + weight, 0) / units.length;
  for (const unit of units) if (GENERAL.has(unit.own?.tokens[0] ?? '')) unit.weight *= VAGUE;
  for (const { tokens: synonyms, mark: amount } of asked) {
    const weight = units.length > 0 ? average * ASKED : weigh(null, synonyms, frequencies);
    units.push({ own: null, synonyms, weight, amount, asks: true });
  }

  const tokens = new Set(tokenize(question.slice(0, MAX_CHARS)));
  for (const { own, synonyms } of units) {
    for (const token of [...(own?.tokens ?? []), ...(own?.parts ?? []), ...synonyms.flat()])
      tokens.add(token);
  }
  return { units, tokens: [...tokens] };
}

/** "一锅多少" is answered by "每锅 60 g". */
function perUnit({ tokens: [token = ''] }: Word): string[][] {
  return /^一\p{Script=Han}$/u.test(token) ? [[`每${token[1]}`]] : [];
}

function cutText(text: string, phrase: string): string | null {
  return text.includes(phrase) ? text.replaceAll(phrase, ' ') : null;
}

interface LatinWord {
  start: number;
  end: number;
  stem: string | undefined;
}

function latinWords(text: string): LatinWord[] {
  return [...text.matchAll(/[a-z0-9'’-]+/g)].map(({ 0: word, index }) => ({
    start: index,
    end: index + word.length,
    stem: sequenceOf(word)[0],
  }));
}

function cutSequence(text: string, words: LatinWord[], sequence: string[]): string | null {
  const at = words.findIndex((_, i) => sequence.every((stem, k) => words[i + k]?.stem === stem));
  if (at < 0) return null;
  return `${text.slice(0, words[at]!.start)} ${text.slice(words[at + sequence.length - 1]!.end)}`;
}

function together(words: Word[]): Word {
  return { tokens: [], parts: words.map((word) => word.tokens[0]!), cjk: words[0]!.cjk, stop: false };
}

/** The dictionary reads 能开发票吗 as 开发|票. When only the other reading exists in the texts, it is 开|发票. */
function resegment(run: Word[], { of }: Frequencies): Word[] {
  const out = [...run];
  for (let i = 0; i + 1 < out.length; i++) {
    const left = out[i]!.tokens[0] ?? '';
    const right = out[i + 1]!.tokens[0] ?? '';
    if (out[i]!.stop || out[i + 1]!.stop || [...left].length !== 2 || [...right].length !== 1) continue;
    const shifted = [...left][1]! + right;
    if (of(left) > 0 || of(shifted) === 0) continue;
    const word = (token: string): Word => ({ tokens: [token], parts: [], cjk: true, stop: false });
    out.splice(i, 2, word([...left][0]!), word(shifted));
  }
  return out;
}

function weigh(own: Word | null, synonyms: string[][], { total, of }: Frequencies): number {
  const rarest = (tokens: string[]) => (tokens.length > 0 ? Math.min(...tokens.map(of)) : 0);
  const known = own ? Math.max(rarest(own.tokens), rarest(own.parts)) : 0;
  const df = Math.max(known, ...synonyms.map(rarest));
  const idf = Math.log(1 + (total - Math.min(df, total) + 0.5) / (df + 0.5));
  // One character can mean anything.
  return own?.cjk && own.tokens[0]?.length === 1 ? idf * 0.5 : idf;
}

/** Share of the question's weight that a passage covers, 0..1. */
export function coverage(units: Unit[], tokens: Set<string>, title?: Set<string>): number {
  let named = 0;
  let asked = 0;
  let total = 0;
  for (const unit of units) {
    const part = unit.weight * presence(unit, tokens, title);
    if (unit.asks) asked += part;
    else named += part;
    total += unit.weight;
  }
  // A price or a duration alone says nothing about what the visitor named.
  if (named === 0 && units.some((unit) => !unit.asks)) return 0;
  return total > 0 ? (named + asked) / total : 0;
}

/** Credit for a word that only the title of the page has: it stands above every passage of that page. */
const IN_TITLE = 0.6;

/** How surely a text contains what is meant, 0..1. */
export function presence(unit: Unit, tokens: Set<string>, title?: Set<string>): number {
  const found = presenceIn(unit, tokens);
  return title && found < IN_TITLE ? Math.max(found, IN_TITLE * presenceIn(unit, title)) : found;
}

function presenceIn({ own, synonyms, amount }: Unit, tokens: Set<string>): number {
  let best = 0;
  if (own) {
    const [token] = own.tokens;
    if (token && tokens.has(token)) return 1;
    if (own.parts.length > 0) {
      const share = own.parts.filter((part) => tokens.has(part)).length / own.parts.length;
      if (share >= 0.5) best = share * (own.tokens.length > 0 ? PARTIAL : 1);
    } else if (own.cjk && token?.length === 1) {
      for (const other of tokens) {
        if (other.includes(token)) {
          best = SINGLE;
          break;
        }
      }
    }
  }
  if (best < SYNONYM && synonyms.some((all) => all.every((token) => tokens.has(token)))) best = SYNONYM;
  if (best < SHOWN && amount && tokens.has(amount)) best = SHOWN;
  return best;
}
