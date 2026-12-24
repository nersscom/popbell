import { FILLER, STOP_WORDS } from './words.ts';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}々ー';
const IS_CJK = new RegExp(`[${CJK}]`, 'u');
/** A run of CJK, or a Latin/number term with inner connectors such as "wi-fi", "v2.3.1", "1,299.00". */
const RUNS = new RegExp(
  `[${CJK}]+|[^\\s\\p{P}\\p{S}${CJK}]+(?:[-_.,/'’&@+][^\\s\\p{P}\\p{S}${CJK}]+)*[+#]*`,
  'gu',
);
/** Thai, Lao, Khmer and Burmese are written without spaces between words. */
const UNSPACED =
  /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}][\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{M}]*/gu;
/**
 * Marks on these letters are accents or vowel signs that people leave out when they type: "café" and "cafe" are one word. In all other
 * scripts a mark is a letter like any other: without them कीमत would be कमत.
 */
const ACCENTED =
  /(?<=[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Arabic}]\p{M}*)\p{M}/gu;
/** A horn, a hook above, a dot below, or two marks on one letter. Only Vietnamese has them, and there they make another word. */
const VIETNAMESE = /\p{Script=Latin}(?:\p{M}*[\u031b\u0309\u0323]|\p{M}{2})/u;
const MAX_TERM = 40;

export interface Word {
  /** Tokens that identify the word on their own, strongest first. */
  tokens: string[];
  /** Weaker evidence: every part together stands for the word. */
  parts: string[];
  cjk: boolean;
  stop: boolean;
}

/** Search tokens of a text. Text and questions both go through here, so equal terms always meet. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const run of splitRuns(text)) {
    let previous: Word | null = null;
    for (const word of run) {
      if (!word.stop) out.push(...word.tokens, ...word.parts);
      // Segmentation depends on context. The pair across the border keeps "开发|票" findable as "发票".
      if (previous?.cjk && word.cjk && !previous.stop && !word.stop) {
        out.push([...previous.tokens[0]!].at(-1)! + [...word.tokens[0]!][0]!);
      }
      previous = word;
    }
  }
  return out;
}

/** Words of a text in order, including stop words, grouped by unbroken run. */
export function splitRuns(text: string): Word[][] {
  const runs: Word[][] = [];
  for (const [run] of normalize(text).matchAll(RUNS)) {
    if (IS_CJK.test(run)) runs.push(cjkWords(run));
    else runs.push(unspacedWords(run) ?? [latinWord(run)]);
  }
  return runs;
}

/** The words of "G1ราคาเท่าไหร่". Null when the run has nothing in such a script. */
function unspacedWords(run: string): Word[] | null {
  const words: Word[] = [];
  let at = 0;
  for (const { 0: text, index } of run.matchAll(UNSPACED)) {
    if (index > at) words.push(latinWord(run.slice(at, index)));
    for (const { segment } of segmenter.segment(text)) words.push(latinWord(segment));
    at = index + text.length;
  }
  if (at === 0) return null;
  if (at < run.length) words.push(latinWord(run.slice(at)));
  return words;
}

export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, '');
}

function cjkWords(run: string): Word[] {
  const words: Word[] = [];
  let singles = '';
  const flush = () => {
    if (singles) words.push(cjkWord(singles));
    singles = '';
  };
  for (const { segment } of segmenter.segment(run)) {
    const stop = STOP_WORDS.has(segment) || /^(\p{Script=Hiragana}|[的了是在和就都也还]+)$/u.test(segment);
    // Names the dictionary does not know fall apart into single characters: put them back together.
    if (!stop && [...segment].length === 1) singles += segment;
    else {
      flush();
      words.push(stop ? { tokens: [segment], parts: [], cjk: true, stop } : cjkWord(segment));
    }
  }
  flush();
  return words;
}

function cjkWord(word: string): Word {
  const chars = [...word];
  const parts = chars.length > 2 ? chars.slice(1).map((char, i) => chars[i]! + char) : [];
  return {
    tokens: chars.length > 8 ? parts : [word],
    parts: chars.length > 8 ? [] : parts,
    cjk: true,
    stop: false,
  };
}

function latinWord(raw: string): Word {
  const apart = raw.normalize('NFD');
  const word = plainWord(apart.replace(/\p{M}/gu, ''));
  const kept = VIETNAMESE.test(apart) ? apart : apart.replace(ACCENTED, '');
  if (!/\p{M}/u.test(kept)) return word;
  // The word as it is written comes first. Without its marks it is weaker evidence, for those who type none, and it is what texts have
  // that were indexed before the marks counted.
  return { ...word, tokens: [spelled(kept)], parts: word.tokens, stop: false };
}

/** With each mark as letters and digits, because the index takes nothing else for a part of a word. */
const spelled = (word: string) =>
  word.slice(0, MAX_TERM).replace(/[^\p{L}\p{N}]/gu, (mark) => `ː${mark.codePointAt(0)!.toString(36)}`);

function plainWord(raw: string): Word {
  const term = raw
    .normalize('NFC')
    .replace(/['’]s$/, '')
    .slice(0, 200);
  const word = (tokens: string[], parts: string[] = []): Word => ({ tokens, parts, cjk: false, stop: false });

  if (/^\d[\d,]*(\.\d+)?$/.test(term)) return word([number(term)]);
  const version = /^v?(\d+(?:\.\d+)+)$/.exec(term);
  if (version) {
    const [major, minor, ...rest] = version[1]!.split('.');
    return word([version[1]!], rest.length ? [`${major}.${minor}`] : []);
  }
  if (/[+#]$/.test(term)) return word([term.slice(0, MAX_TERM)]);

  const pieces = term.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (pieces.length > 1) {
    const parts = pieces.filter((p) => !STOP_WORDS.has(p)).flatMap(split);
    const joined = pieces.join('');
    return word(joined.length <= MAX_TERM ? [joined] : parts, joined.length <= MAX_TERM ? parts : []);
  }
  const piece = pieces[0] ?? term;
  if (STOP_WORDS.has(piece)) return { ...word([piece]), stop: true };
  const [whole, ...parts] = split(piece);
  return word([whole!], parts);
}

/** "100gb" is also "100" and "gb", "iphone15" also "iphone" and "15". */
function split(piece: string): string[] {
  const token = piece.slice(0, MAX_TERM);
  const unit = /^(\d+)([a-z]{1,8})$/.exec(token) ?? /^([a-z]{2,})(\d+)$/.exec(token);
  return unit ? [token, stem(unit[1]!), stem(unit[2]!)] : [stem(token)];
}

function number(text: string): string {
  const plain = text.replace(/,/g, '');
  return plain.includes('.') ? plain.replace(/\.?0+$/, '') : plain;
}

/** Light English stemming: plurals, -ing, -ed, -ation, -ment. Wrong stems are fine as long as both sides agree. */
export function stem(word: string): string {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
  let s = word;
  if (/ies$/.test(s)) s = s.length > 4 ? `${s.slice(0, -3)}y` : s;
  else if (/(ss|x|ch|sh|z)es$/.test(s)) s = s.slice(0, -2);
  else if (/[^sui]s$/.test(s)) s = s.slice(0, -1);
  const cut = (suffix: RegExp, rest: number) => {
    const base = s.replace(suffix, '');
    if (base !== s && base.length >= rest && /[aeiouy]/.test(base)) s = base;
  };
  cut(/ation$/, 4);
  cut(/ment$/, 3);
  cut(/ing$/, 3);
  cut(/(?<!e)ed$/, 3);
  cut(/e$/, 3);
  return s.replace(/([b-df-hj-np-tv-z])\1$/, '$1');
}

/**
 * A question without punctuation, politeness and question words: "请问怎么退款呢？" → "退款",
 * "How do I get a refund?" → "get refund". Used for FAQ matching and for grouping unanswered questions.
 */
export function normalizeQuestion(text: string): string {
  const plain = normalize(text)
    .replace(/['’]/g, '')
    // The point in "2.1" and the comma in "1,299" stay.
    .replace(/(?:(?!(?<=\d)[.,]\d)[^\p{L}\p{N}\p{M}+#%])+/gu, ' ')
    // A space between Chinese and anything else is only typography.
    .replace(new RegExp(`(?<=[${CJK}]) (?=\\S)|(?<=\\S) (?=[${CJK}])`, 'gu'), '')
    .trim();
  let s = plain;
  for (let before = ''; before !== s; ) {
    before = s;
    for (const pattern of FILLER) s = s.replace(pattern, '').trim();
  }
  s = s
    .replace(/^(怎么样才能|怎样才能|如何才能|怎么才能|怎么|怎样|如何|咋)(?!样|办|回事)/, '')
    .replace(/(怎么办|咋办|怎么弄|怎么操作|如何操作|怎么处理)$/, '')
    .replace(/(.)不\1/gu, '$1')
    .replace(/^是否/, '')
    .replace(/^how (do|can|could|should|would|to|does one)( i| we| you)?( go about)? /, '')
    .replace(/^(what|where|who) (is|are|was|were) |^(whats|wheres) /, (m) => (/^what/.test(m) ? '' : m))
    .replace(/(?<=..)(是什么|是啥)$/, '')
    .replace(/^什么是/, '')
    .replace(/\b(a|an|the)\b ?/g, '')
    .trim();
  return s || plain;
}
