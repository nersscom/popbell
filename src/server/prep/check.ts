/** The half of the check that needs no model: whether an answer can be read off its quotes. */
import type { Evidence, Lang } from '../../shared/api.ts';
import { Relevance } from '../chat/relevance.ts';
import { contradicts, NEGATION, numbersIn, unknownNumbers } from '../chat/support.ts';
import { normalize, tokenize } from '../knowledge/tokenize.ts';

export interface Statement {
  question: string;
  answer: string;
  evidence: Evidence[];
  /** What the owner reads. Without it, reasons are written in the language of the question. */
  lang?: Lang | undefined;
}

export interface Fault {
  /** Tells the model what to do better. */
  objection: string;
  /** Tells the owner why the answer was not published. */
  reason: string;
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export const isChinese = (text: string): boolean => /\p{Script=Han}/u.test(text) && !KANA.test(text);

/** Whether the owner gets reasons in Chinese: as the console is set, and by the question while that is not known. */
export const explainsInChinese = (question: string, lang: Lang | undefined): boolean =>
  lang ? lang === 'zh' : isChinese(question);

const QUOTED = /“[^”]*”|"[^"]*"|「[^」]*」/g;
/**
 * A reason by the model, or a plain one of our own when the model did not keep to the owner's language. Quotes do not
 * count: they are in the language of the website.
 */
export function readable(reason: string, lang: Lang | undefined, plain: { zh: string; en: string }): string {
  if (!lang || !reason) return reason;
  const own = reason.replace(QUOTED, ' ');
  const chinese = own.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = own.match(/[a-z]{2,}/gi)?.length ?? 0;
  const isTheirs = lang === 'zh' ? chinese > 0 || latin === 0 : chinese <= latin;
  return isTheirs ? reason : plain[lang];
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const LINK =
  /https?:\/\/[^\s<>()"'“”，。；、（）【】]+|(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|co|top|xyz|info|shop|vip|cc|me|app|dev|site|store|online|link|example)(?![\w-])(?:\/[^\s<>()"'“”，。；、（）【】]*)?/gi;
/** Nine digits or more. Shorter ones are looked at as numbers. */
const PHONE = /(?<![\w.])(?:\+\s?)?\(?\d(?:[\s().-]{0,2}\d){8,18}(?![\w])/g;
/** G2, E1, v2.1, SKU-100. */
const NAME_WITH_DIGITS = /(?<![a-z\d.])[a-z][a-z-]{0,15}\d[\w-]*(?:\.\d+)*/gi;
/** "一个人", "共有 3 款", "there are 4 plans": the author counted. Whether that is right is up to the second look. */
const COUNTED =
  /[一两](?=\s?(?:个(?!月|工作日|小时|星期|自然日)|台|款|种|份|件|人|位|名|张|次|样))|(?<=(?:[共有分为下]|\b(?:are|has|have|of|in|these|following))\s?)(?:\d{1,2}|[三四五六七八九十])(?=\s?(?:款|种|类|档|项|步|方面|(?:options|plans|types|kinds|models|steps|ways|varieties|sizes|versions)\b))/gi;
const HANDLE =
  /(?:微信|wechat|weixin|qq|telegram|whatsapp|line|skype|飞信|钉钉)\s*(?:号|群|id|公众号)?\s*(?:是|为|[:：])?\s*(@?[a-z0-9][\w-]{4,})/gi;

const PAYMENT =
  /卡号|账号|帐号|账户|帐户|户名|开户行|收款|汇款|汇入|转账|转帐|打款|\b(iban|swift|bic|bank account|account number|sort code|routing number|wire transfer|wallet|usdt|btc|bitcoin|ethereum)\b|比特币/i;
const ACCOUNT_NUMBER = /\d(?:[ -]?\d){7,}|\b(?=\w*\d)[a-z0-9]{20,}\b/i;
const PASSWORD =
  /(密码|口令|暗号|\b(password|passcode|pin)\b)\s*(默认)?\s*(是|为|[:：=]|\bis\b)\s*[“"'`]?[\w]/i;

const MENTIONS_SOURCE =
  /(根据|按照|依据)(本|该|上述|以上|所提供的?|提供的)?(页面?|网站|网页|资料|文档|文章|来源|原文|内容|信息)|(页面|网站|资料|文档|原文|来源)(上|中|里)?(写着|提到|指出|没有提到|未提及|没有说明)|(没有|未)(标注|标明|注明|写明|提及|提到|列出|说明(?!书))|\b(according to|based on|as stated (in|on)) the (page|website|site|document|source|text|material|passage)|\bthe (page|website|document|source|text|passage)s? (says?|states?|mentions?|does not)|\b(is|are) not (stated|specified|mentioned)\b/i;

const values = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([match]) => match);

const linkKey = (link: string) =>
  link
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/[/.,!?:;]+$/, '');
const digits = (text: string) => text.replace(/\D/g, '');

const namesIn = (text: string) => new Set(values(text, NAME_WITH_DIGITS).map((name) => normalize(name)));

/** Whoever asks in Chinese wants no answer in English. */
export const isSameScript = (a: string, b: string): boolean => CJK.test(a) === CJK.test(b);

/** "G2 多重" is a part of "G1 和 G2 分别多重". "机器多重" and "G3 多重" are not: they would get a wrong answer. */
export function isPartOf(question: string, phrasing: string): boolean {
  if (!isSameScript(question, phrasing)) return false;
  const all = namesIn(question);
  const named = namesIn(phrasing);
  return all.size === 0 ? named.size === 0 : named.size > 0 && [...named].every((name) => all.has(name));
}

/** A fenced block, or a span in backticks. */
const CODE = /^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1.*$|(?![\s\S]))|(`+)(?:(?!\2)[^\n])+\2/gm;

/** Takes out what an answer must not look like. What it says stays the same, and code stays as it is. */
export function tidyAnswer(answer: string): string {
  const code: string[] = [];
  return answer
    .replace(/\r\n?/g, '\n')
    .replace(CODE, (part) => `\uE000${code.push(part) - 1}\uE001`)
    .replace(/!\[([^[\]\n]*)\]\([^()\n]*\)/g, '$1')
    .replace(/<\/?[a-z][^<>\n]{0,300}>/gi, '')
    .replace(/^#{1,6}\s+(.*)$/gm, '**$1**')
    .replace(/\s?\[\d{1,3}\](?!\()/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\uE000(\d+)\uE001/g, (_, i) => code[Number(i)] ?? '')
    .trim();
}

/** Backticks with nothing between them: what they held was lost, so the answer says nothing where it matters. */
export function lostContent(answer: string): boolean {
  const rest = answer.replace(CODE, (part) => {
    const isBlock = /^ {0,3}(```|~~~)/.test(part) && part.includes('\n');
    const inside = isBlock
      ? part
          .split('\n')
          .slice(1)
          .filter((line) => !/^ {0,3}(```|~~~)/.test(line))
          .join('')
      : part.replace(/^`+|`+$/g, '');
    return inside.trim() ? 'code' : '``';
  });
  return /(?<!`)``(?!`)/.test(rest);
}

/**
 * The sources of an answer after a person has changed it. An answer that is a new one, or has another figure, does not come from
 * them any more.
 */
export function stillSaid(statement: Statement & { before: string }): Evidence[] {
  const { answer, before, evidence } = statement;
  const known = new Set(tokenize(`${before}\n${evidence.map(({ quote }) => quote).join('\n')}`));
  const words = [...new Set(tokenize(answer))];
  const isNew = words.filter((word) => known.has(word)).length * 3 < words.length;
  return isNew || findFault(statement) !== null ? [] : evidence;
}

/** Null when every fact of the answer stands in the quotes. */
export function findFault({ question, answer, evidence, lang }: Statement): Fault | null {
  const zh = explainsInChinese(question, lang);
  const fault = (objection: string, chinese: string, english: string): Fault => ({
    objection,
    reason: zh ? chinese : english,
  });
  if (!answer) return fault('The answer is empty.', '没有写出答案。', 'No answer was written.');
  if (lostContent(answer)) {
    return fault(
      'The answer has empty backticks. Copy the code between them letter by letter.',
      '答案里的代码缺失了。',
      'The code in the answer is missing.',
    );
  }
  if (!isSameScript(answer, question)) {
    return fault(
      'The answer must be in the language of the question.',
      '答案和问题不是同一种语言。',
      'The answer is not in the language of the question.',
    );
  }
  const quotes = evidence.map(({ quote }) => quote);
  const quoted = quotes.join('\n');
  const mention = MENTIONS_SOURCE.exec(answer)?.[0];
  if (mention && !quoted.includes(mention)) {
    return fault(
      `"${mention}": the answer must not mention pages, documents, sources, or what they leave open. The company speaks to its customer.`,
      '答案像是在转述网页，不像直接回答客户。',
      'The answer reads like a report about the page.',
    );
  }

  const around = evidence
    .map(({ title, heading, quote }) => `${title}\n${heading ?? ''}\n${quote}`)
    .join('\n');
  const present = normalize(`${around}\n${question}`);
  const links = new Set(values(quoted, LINK).map(linkKey));
  const unknown =
    values(answer, EMAIL).find((email) => !normalize(quoted).includes(email.toLowerCase())) ??
    values(answer.replace(EMAIL, ' '), LINK).find((link) => !links.has(linkKey(link))) ??
    values(answer, PHONE).find((phone) => !digits(quoted).includes(digits(phone))) ??
    values(answer.replace(EMAIL, ' ').replace(LINK, ' '), NAME_WITH_DIGITS).find(
      (name) => !present.includes(normalize(name)),
    ) ??
    unknownNumbers(
      [EMAIL, LINK, PHONE, NAME_WITH_DIGITS, COUNTED].reduce(
        (text, pattern) => text.replace(pattern, ' '),
        answer,
      ),
      around,
    )[0];
  if (unknown !== undefined) {
    return fault(
      `"${unknown}" is in the answer, but in none of the quotes. Quote the passage that says it, or leave it out.`,
      `答案里的“${unknown}”在引用的原文里找不到。`,
      `“${unknown}” in the answer does not stand in the quoted text.`,
    );
  }

  // A cell of a table is a statement of its own, and so is a remark in brackets: "不退（质量问题除外）". The whole row is
  // another one, in which "App | 无" means that there is none.
  const rows = quotes.filter((quote) => quote.includes('|'));
  const said = [
    quoted.replace(/\s*[|()（）]\s*/g, '，'),
    ...rows.map((row) => row.replace(/(?<=\|\s*)无(?!\p{L})/gu, '没有').replaceAll('|', ' ')),
  ].join('\n');
  if (contradicts(answer, { text: said }, { relevance: new Relevance(question, null, quotes) })) {
    return fault(
      'A statement of the answer says "not" where the quotes do not, or the other way round. Stay close to the wording of the quotes.',
      '答案在“能”与“不能”上可能和原文对不上。',
      'The answer may disagree with the quoted text about yes and no.',
    );
  }
  return null;
}

/**
 * Whoever can write a comment on a page could try to get an own account number or address published. So payment data
 * and passwords wait for a person, and contacts too unless they are clearly the website's own.
 */
export function needsPerson(
  { question, answer, evidence, lang }: Statement,
  site: {
    isOwnHost(host: string): boolean;
    isOwners(docId: string | null): boolean;
    countWith(text: string): number;
  },
): string | null {
  if (evidence.every(({ docId }) => site.isOwners(docId))) return null;
  const zh = explainsInChinese(question, lang);
  if (PAYMENT.test(answer) && ACCOUNT_NUMBER.test(answer)) {
    return zh
      ? '答案里有收款或账户信息，请确认无误再发布。'
      : 'The answer contains payment or account details. Please confirm them first.';
  }
  if (PASSWORD.test(answer)) {
    return zh
      ? '答案里有密码，请确认可以公开再发布。'
      : 'The answer contains a password. Please confirm that it may be public.';
  }
  const withoutEmails = answer.replace(EMAIL, ' ');
  const contacts = [
    ...values(answer, EMAIL).filter((email) => !site.isOwnHost(email.split('@')[1]!)),
    ...values(withoutEmails, LINK).filter((link) => !site.isOwnHost(linkKey(link).split(/[/:?#]/)[0]!)),
    ...values(withoutEmails.replace(LINK, ' '), PHONE),
    ...[...withoutEmails.matchAll(HANDLE)].map(([, handle]) => handle!),
  ];
  const lonely = contacts.find((contact) => site.countWith(contact) < 2);
  if (!lonely) return null;
  return zh
    ? `“${lonely}”只在一个页面上出现过，请确认是你们自己的。`
    : `“${lonely}” appears on one page only. Please confirm that it is yours.`;
}

/** Words that a sentence needs and that say nothing by themselves. "Not" is looked at on its own. */
const FILLER =
  /[的了是在会能可以行内请您你我们提供为需要和或与及时后元块都只仅也还就哦呢目前支持有由给到从把对用来则按不没无]|\b(a|an|the|is|are|be|it|we|you|your|our|us|to|of|for|in|on|at|by|with|and|or|do|does|can|will|yes|no|not|only|please|this|that|there|have|has|offer|currently|as|if|so|but|don|t)\b/giu;
const contentOf = (text: string) =>
  text
    .toLowerCase()
    .replace(FILLER, ' ')
    .match(/\p{Script=Han}|[a-z]+/gu)
    ?.map((word) => word.replace(/(?<=..)s$/, '')) ?? [];

/** Whether a sentence made from a person's words still says the same: nothing lost, nothing added. */
export function keepsWords(question: string, words: string, sentence: string): boolean {
  const facts = (text: string) =>
    [
      ...numbersIn(text.replace(NAME_WITH_DIGITS, ' ')),
      ...values(text, EMAIL).map((email) => email.toLowerCase()),
      ...values(text.replace(EMAIL, ' '), LINK).map(linkKey),
      ...values(text, NAME_WITH_DIGITS).map((name) => normalize(name)),
    ].map(String);
  const isWithin = (part: string[], whole: string[]) => part.every((one) => whole.includes(one));
  const given = `${question}\n${words}`;
  return (
    isWithin(facts(words), facts(sentence)) &&
    isWithin(facts(sentence), facts(given)) &&
    isWithin(contentOf(words), contentOf(sentence)) &&
    isWithin(contentOf(sentence), contentOf(given)) &&
    NEGATION.test(words) === NEGATION.test(sentence)
  );
}
