import { splitBlocks } from './blocks.ts';
import type { Material, Passage } from './material.ts';

/** "根据表格中的信息，" says nothing that a passage could support. */
const LEAD_IN = /^\s*(根据|按照|依据|基于)[^，,。]{0,20}[，,]|^\s*(according to|based on)[^,.]{0,60},/i;
/** Share of an answer's words, rare ones first, that a passage must contain to be named as its source. */
const MIN_SUPPORT = 0.7;

/** Share of the sentences that need a passage of their own when no single passage supports the whole answer. */
const MIN_SENTENCES = 0.6;
const MAX_SOURCES = 3;

/**
 * The passages that an answer without a citation was clearly written from, most often one. Small models often answer
 * correctly and forget to cite.
 */
export function findSources(answer: string, question: string, material: Material): Passage[] {
  const whole = findSource(answer, question, material);
  if (whole) return [whole];
  const sentences = sentencesOf(answer);
  if (sentences.length < 2) return [];
  const found = sentences
    .map((sentence) => findSource(sentence, question, material))
    .filter((p) => p !== null);
  if (found.length / sentences.length < MIN_SENTENCES) return [];
  const sources = [...new Set(found)].slice(0, MAX_SOURCES);
  // The part without support may say the opposite of what is about to be cited.
  return sources.some((passage) => contradicts(answer, passage, material)) ? [] : sources;
}

function findSource(answer: string, question: string, material: Material): Passage | null {
  const words = material.relevance.about(answer.replace(LEAD_IN, ''));
  const asked = numbersIn(question);
  const numbers = [...numbersIn(withoutListMarks(answer))].filter((n) => !asked.has(n));
  if (words.size < 2 && numbers.length === 0) return null;
  let best: Passage | null = null;
  let most = MIN_SUPPORT;
  for (const passage of material.passages) {
    const { title, heading } = passage.source;
    const present = numbersIn(wholeText(passage));
    if (!numbers.every((n) => present.has(n))) continue;
    const parts = splitBlocks(passage.text).flatMap((block) => [block.heading ?? '', block.text]);
    const support = words.coverage(title, heading ?? '', ...parts);
    if (support > most && !contradicts(answer, passage, material)) [best, most] = [passage, support];
  }
  return best;
}

export const sentencesOf = (text: string) =>
  text.split(/(?<=[。！？!?；;])|(?<=\.)\s|\n+/).filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));

/** The clauses that state something. The last one of a sentence always does: "如果是特价商品可以退款". */
const statementsOf = (text: string) =>
  sentencesOf(text).flatMap((sentence) =>
    sentence
      .split(/，|,(?!\d{3}\b)/)
      .filter((clause, i, all) => i === all.length - 1 || !CONDITION.test(clause)),
  );

/** Names the case, and leaves the statement to a later clause. */
const CONDITION =
  /^\s*(如果|若|假如|对于|关于|至于|当(?![天日月年前地场])|除了|(if|when|for|as for|once)(?![a-z]))/i;

export const NEGATION =
  /不(?![同限少断仅但]|锈钢|过(?![期滤敏])|管)|没有?|未(?!来)|无法|无需|禁止|\b(not|no|never|cannot|without)\b|n['’]t\b/i;

/**
 * True when the answer says the opposite of a passage. "不可以退款" shares nearly every word with "可以退款". Compared
 * clause by clause, because "可以退款，不收手续费" has a negation as well. The closest clause of the passage must agree.
 */
export function contradicts(
  answer: string,
  passage: Pick<Passage, 'text'>,
  material: Pick<Material, 'relevance'>,
): boolean {
  const originals = statementsOf(passage.text);
  return statementsOf(answer.replace(LEAD_IN, '')).some((clause) => {
    const words = material.relevance.about(clause);
    if (words.size === 0) return false;
    const support = originals.map((original) => words.coverage(original));
    const most = Math.max(...support);
    if (most <= MIN_SUPPORT) return false;
    const isNegative = NEGATION.test(clause);
    return !originals.some((original, i) => support[i] === most && NEGATION.test(original) === isNegative);
  });
}

/** True when a price, a period or another number of the answer comes from nowhere. */
export function hasUnknownNumber(answer: string, question: string, material: Material): boolean {
  return unknownNumbers(answer, [question, ...material.passages.map(wholeText)].join('\n')).length > 0;
}

/** The numbers of an answer that its material does not contain. */
export function unknownNumbers(answer: string, material: string): number[] {
  const present = numbersIn(material);
  return [...numbersIn(withoutListMarks(answer))].filter((n) => !present.has(n));
}

const wholeText = ({ source, text }: Passage) => `${source.title}\n${source.heading ?? ''}\n${text}`;

const withoutListMarks = (text: string) => text.replace(/^[ \t]*\d{1,3}[.)、]\s|\[\d{1,3}\]/gm, ' ');

const UNITS =
  '元|块|美元|天|日|周|个|小时|分钟|秒|月|年|岁|次|件|台|人|名|折|倍|份|张|杯|克|千克|公斤|斤|米|公里|升|days?|hours?|minutes?|weeks?|months?|years?|times|percent|dollars?|euros?';
const HAN_NUMBER = new RegExp(`[零一二两三四五六七八九十百千]{1,8}(?=\\s?(?:${UNITS}))`, 'g');
const WORDS =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen'.split(' ');
const WORD_NUMBER = new RegExp(`\\b(${WORDS.join('|')})(?=[ -](?:${UNITS})\\b)`, 'g');

/** Numbers by value, so that "1,299.00" equals "1299" and "七天" equals "7 天". */
export function numbersIn(text: string): Set<number> {
  const plain = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(HAN_NUMBER, (han) => ` ${fromHan(han)}`)
    .replace(WORD_NUMBER, (word) => `${WORDS.indexOf(word)}`);
  return new Set(
    [...plain.matchAll(/(\d+(?:,\d{3})*(?:\.\d+)?)(\s?万)?/g)].map(([, digits, tenThousand]) =>
      Number(`${digits!.replaceAll(',', '')}${tenThousand ? 'e4' : ''}`),
    ),
  );
}

function fromHan(han: string): number {
  let total = 0;
  let digit = 0;
  for (const char of han.replaceAll('两', '二')) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[char];
    if (unit) {
      total += (digit || 1) * unit;
      digit = 0;
    } else digit = '零一二三四五六七八九'.indexOf(char);
  }
  return total + digit;
}
