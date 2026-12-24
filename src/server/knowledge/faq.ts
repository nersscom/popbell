import type { Evidence, Lang } from '../../shared/api.ts';
import type { FaqHit, Hit } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { createEvidenceCheck } from './evidence.ts';
import { amountsIn, askedIn, coverage, spelledOut, type Unit } from './query.ts';
import { normalize, normalizeQuestion, splitRuns, tokenize } from './tokenize.ts';
import { FILLER } from './words.ts';

/**
 * An FAQ answer is shown without a model checking it, so a wrong match is a wrong answer. Two questions are the same
 * only if they ask the same kind of thing (how, when, how much …) with the same words in the same order. Everything
 * looser goes through the normal search, where the entry is one passage among others. A miss costs one model call.
 */
type Intent =
  | 'price'
  | 'why'
  | 'when'
  | 'duration'
  | 'count'
  | 'where'
  | 'who'
  | 'opinion'
  | 'trouble'
  | 'how'
  | 'needs'
  | 'need'
  | 'should'
  | 'happened'
  | 'which'
  | 'definition'
  | 'what'
  | 'is'
  | 'can'
  | 'report'
  | 'none';

/** From here on two questions are the same one, and the answer to one is the answer to the other. */
export const SAME_QUESTION = 0.9;

/** Empty: none of its own, as in "FlowMic Cord?". */
type Script = 'zh' | 'ja' | 'ko' | 'other' | '';

export interface Meaning {
  text: string;
  /** Of two different ones the questions are never the same: the answer would be in the wrong language. */
  script: Script;
  intent: Intent;
  /** Content words in order. "!" marks a negated one. Chinese is not split: 开|发票 and 开发|票 are the same. */
  words: string;
  /** 发票怎么开 in the order of 怎么开发票. Empty when that could turn who does it into whom it is done to. */
  turned: string;
  /** Who does it, where the question says so: "Can I call you?" and "Can you call me?". */
  who: 'i' | 'you' | '';
  /** 请你们安装要多少钱 asks for the price of the work, 安装要多少钱 for that of the thing. */
  hired: boolean;
  /** "Do you have gift cards?" and "Do you accept gift cards?" */
  deal: 'have' | 'accept' | '';
  /** "How much can I buy?" and "How much do I have to buy?" */
  duty: 'may' | 'must' | '';
  /** "What is my address?" and "What is your address?" */
  whose: 'my' | 'your' | '';
  /** "Where is my order?" and "Where can I order?" */
  about: 'thing' | 'deed' | '';
}

/** The first match decides. "None" is a bare topic such as "refund". */
const INTENTS: [Intent, RegExp][] = [
  // An amount, not a price: 能提现多少钱, 多少钱包邮, "how much can I withdraw".
  [
    'count',
    /(?<![智功性节])能.*多少钱|(可以|[最至][多少高低]).*多少钱|多少钱(?!$|吗|[一每起 ])|how much (can|could|may)\b/,
  ],
  [
    'price',
    /多少钱|什么价|(怎么|如何|怎样)(收费|计费|卖)|^(?!.*(怎么|如何|怎样|修改|更改|调整|设置)).*(价格|价钱|定价|费用|售价|资费|报价|收费标准)(是|要|需要)?(多少)?$|how much( (is|are|was|were|for)\b|$)|how much.*\b(costs?|charged?|pay|price|fees?)\b|what.*\b(prices?|pricing|costs?)\b/,
  ],
  ['why', /为什么|为何|为啥|怎么会|怎么回事|什么原因|\bwhy\b/],
  // 多久到账 asks for a moment, 保修多久 for a length of time.
  [
    'when',
    /什么时候|何时|啥时候|几点|(多久|几天|多少天|多长时间)(?!$|[吗 ]|[之以]?[内前后])|\bwhen\b|how soon|what time/,
  ],
  [
    'duration',
    /多久|几天|多少天|多长时间|几个?(年|月|周|星期|小时|分钟)|how (long|many (minutes|hours|days|weeks|months|years))/,
  ],
  ['count', /多少|几个|几次|几张|how (many|much|often|big|large)/],
  ['where', /哪里|哪儿|在哪|\bwhere\b/],
  ['who', /谁|\bwho\b/],
  ['opinion', /(怎么样|怎样|如何|咋样)$|^how (is|are|was|were)\b/],
  ['trouble', /怎么办(?!理)|咋办/],
  ['how', /怎么|怎样|如何|咋|(流程|步骤|方法|教程)$|\bhow\b/],
  [
    'needs',
    /(需要|必须).*(什么|哪些|哪个|啥)|(什么|哪些|哪个|啥).*(需要|必须)|\b(what|which)\b.*\b(need|must|have to|required?)\b/,
  ],
  [
    'need',
    // 要预约吗 as well, but not 能要发票吗 or 可以不要吗.
    /需要|必须|要不要|用不用|一定要|^(?!.*(能|可以|想)).*(?<![不就快只主重])要(?![求是么点紧素害闻领]).*吗$|^do (i|we)\b|do you need|\bneed to\b|\bmust\b|\brequired?\b|have to/,
  ],
  ['should', /应该|该不该|\bshould\b/],
  ['happened', /了(吗|没|没有)$|^(did|has|have|was|were)\b/],
  ['which', /哪些|哪个|哪种|哪几|\bwhich\b/],
  ['definition', /^什么(是|叫)|(是|叫)(什么|啥)$|^what (is|are|does)\b/],
  ['what', /什么|啥|\bwhat\b/],
  ['is', /^(is|are|am)\b(?! there)/],
  ['can', /能|可以|是否|支持|允许|提供|有没有|^有|吗$|^(can|could|do|does|is|are|will|may)\b/],
  ['report', /了$|^我们?(?![想要的])|^(i|we) (?!want|need|would|d\b|like)/],
];
const LOOSE = new Set<Intent>(['trouble', 'how', 'which', 'definition', 'what', 'is', 'can']);

const list = (text: string) => text.trim().split(/\s+/);
/** Words that a question can gain or lose without becoming another question. */
const LIGHT = list(`
  支持 提供 具体 详细 一般 通常 大概 目前 现在 到底 究竟 真的 是 有 才 才能 能 可以 需要 必须 要 得
  你家 贵司 贵公司 这边 里 东西 事情 问题 想要 希望 possible currently`);
const TIMES = list('时间 时候 多久 几天 天 多少 多长 long soon many');
/** Words that only repeat what is asked for. Elsewhere they count: "a day pass", "long sleeves". */
const LIGHT_FOR: Partial<Record<Intent, string[]>> = {
  price: list('价格 价钱 定价 费用 售价 资费 报价 收费 计费 收费标准 多少钱 多少 钱 much cost price pric'),
  why: list('原因 回事'),
  when: TIMES,
  duration: [...TIMES, 'day'],
  how: list('申请 办理 操作 流程 步骤 方法 教程 进行 able way process step request obtain receiv'),
  can: list('申请 办理 进行 用'),
};
/** Stop words elsewhere, but "sign up" is not "sign out", and "S" is a size. */
const MEANINGFUL = new Set(
  list(`
  上 下 中 前 后 内 时间 从 到 向 给 被 和 都 最 比较 更 太 用 通过 说明 自己 一个 谁 多少 多长 几个 几天 几年 几次 几月 几点
  up down on off out in into to from for by with at of as than before after under over again if and or be been being
  more most less only other own same such all any each both few too who me us use using id s t d m`),
);
const SPELLINGS: Record<string, string> = { 使用: '用', 与: '和', 及: '和', 以及: '和', using: 'use' };
const NEGATION =
  /^(不|没|没有|未|无|别|勿|非|无法|无需|不能|不可以|不可|不会|不是|不想|不要|不用|不需要|不支持|不提供|不允许|不再|不必|no|not|nor|never|without|cannot|unable|neither|(ca|do|does|did|wo|is|are|was|were|has|have|had|could|would|should)nt)$/;
const LEAD_INS = FILLER.filter(({ source }) => source.startsWith('^'));
const SYMBOLS: Record<string, string> = { $: 'usd', '€': 'eur', '£': 'gbp', '¥': 'yuan', '%': 'percent' };

/** Capitals tell "the US" from "us" and "plan A" from "a plan". "ː" keeps such a name apart from the small word. */
export function markNames(question: string): string {
  const text = question
    .normalize('NFKC')
    .replace(/\bU\.S\.(A\.)?|\busa\b|\bthe us\b/gi, ' USː ')
    // An article stands before a word: "is model a in stock", "A套餐".
    .replace(/(?<=[a-z\d] )a(?= (in|on|at|is|are|for|to|or|and)\b|\W*$)|\ba(?=\p{Script=Han})/giu, 'aː');
  const isShouted = !/\p{Ll}|\p{Script=Han}/u.test(question);
  return isShouted ? text : text.replace(/\b(US|IT)\b(?!ː)|(?<=\S )A(?= )/g, '$&ː');
}

/** Without politeness, and with one spelling for what is written in several ways. */
function plainOf(question: string): string {
  let plain = spelledOut(normalize(markNames(question)))
    .replace(/['’]d like\b/g, ' would like')
    .replace(/\b(what|where|who|how|when|it|there)['’]?s\b/g, '$1 is')
    .replace(/(\w)['’](s|d|ll|re|ve|m)\b/g, '$1')
    .replace(/['’]/g, '')
    .replace(/[，。！？；、!?;]/g, ' ')
    // "1-2" is not "12", and "-5" is not "5".
    .replace(/(?<=^|[\s\p{Script=Han}])-(?=\d)/gu, ' minus ')
    .replace(/(?<=\d)([-/+*~]|,(?!\d{3}(?!\d)))(?=\d)/g, ' ')
    .replace(/(?<=\d) ?(?=[ap]m\b)/g, '')
    .replace(/[$€£¥%]/g, (symbol) => ` ${SYMBOLS[symbol]} `)
    .trim();
  for (let before = ''; before !== plain; ) {
    before = plain;
    for (const pattern of LEAD_INS) plain = plain.replace(pattern, '').trim();
  }
  // "能不能", "有没有", "是否": the question form, not a negation.
  const isEither = /有没有|(\p{Script=Han})不\1/u.test(plain);
  plain = plain
    .replace(/有没有/g, '有')
    .replace(/(\p{Script=Han})不\1/gu, '$1')
    // The mark in "C#" stays.
    .replace(/((?!#)[\s\p{P}])+$/u, '')
    .replace(/[吗呢啊呀吧嘛]+$/, '吗')
    .replace(/(sign|log)( |-)?(in|up|out)\b/g, '$1$3')
    .replace(/\bset up\b/g, 'setup')
    .replace(/\bget (?=\w+ed\b)/g, 'be ')
    .replace(/\b(tell|let|help|show|give) (me|us)\b/g, '$1')
    .replace(/\b(how|need|want|have|able|possible|costs?|like|way|take|price) to\b/g, '$1');
  return isEither && !plain.endsWith('吗') ? `${plain}吗` : plain;
}

/** Names are written with capitals. A word without one, or a question word, shows a language. */
const SMALL_WORD = /(?<![\p{L}\p{N}])\p{Ll}{2,}(?![\p{L}\p{N}])/u;
const QUESTION_WORD = /\b(how|what|why|when|where|who|which|is|are|can|does|do)\b/i;

function scriptOf(text: string): Script {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  return SMALL_WORD.test(text) || QUESTION_WORD.test(text) ? 'other' : '';
}

export function readMeaning(question: string): Meaning {
  const text = normalizeQuestion(question);
  const plain = plainOf(question);
  const intent = INTENTS.find(([, pattern]) => pattern.test(plain) || pattern.test(text))?.[0] ?? 'none';
  const light = new Set([...LIGHT, ...(LIGHT_FOR[intent] ?? [])]);
  // What the website offers is asked for in many ways: "do you have", "is there", "can I get".
  const asked = plain
    .replace(/\byou (offer|provide|have|support|accept|allow)\b/g, ' ')
    .replace(/\b(i|we) (get|have)\b(?! to\b)/g, ' ');
  const [, topic = '', action = ''] = /^(.+?)(?:怎么|怎样|如何|咋)(.+)$/.exec(plain) ?? [];
  const mayTurn =
    intent === 'how' && !ACTOR.test(topic) && !BECOMES.test(action) && contentOf(action, light).length === 1;
  return {
    text,
    script: scriptOf(question),
    intent,
    words: together(contentOf(asked, light)),
    turned: mayTurn ? together([...contentOf(action, light), ...contentOf(topic, light)]) : '',
    who: whoDoes(question, asked),
    hired: HIRED.test(question),
    deal: /支持|接受|允许|(?<![费信试享适])用|\byou (support|accept|allow)\b/.test(plain)
      ? 'accept'
      : /(?<![没所只])有|提供|\byou (offer|provide|have)\b|\b(is|are) there\b/.test(plain)
        ? 'have'
        : '',
    duty: dutyIn(question, plain),
    whose: /我们?的|\b(my|our)\b/i.test(question)
      ? 'my'
      : /(你|您)们?的|贵公?司|\byour\b/i.test(question)
        ? 'your'
        : '',
    about: intent === 'where' || intent === 'when' ? thingOrDeed(plain) : '',
  };
}

/** Whether the visitor asks what is allowed or what is demanded. "Could you tell me" has been taken out of `plain`. */
function dutyIn(question: string, plain: string): Meaning['duty'] {
  // 能停多久 is a permission, but 多久能到 a prediction.
  const may = /\b(can|could|may|able|allowed)\b|(能|可以)\p{Script=Han}+(多久|多长|几|多少)/u.test(plain);
  const must =
    /\b(have|has|need|needs|required) to\b|\bmust\b|(要|需要|必须|得)\p{Script=Han}+(多久|多长|几|多少)/iu.test(
      question,
    );
  return may === must ? '' : may ? 'may' : 'must';
}

function thingOrDeed(plain: string): Meaning['about'] {
  if (/^(where|when) (is|are|was|were|will|did|has|have)\b(?! (i|we|you)\b)|(哪里|哪儿|哪)$/.test(plain))
    return 'thing';
  return /^(where|when) \w+ (i|we)\b|(哪里|哪儿)(?!有)\p{Script=Han}/u.test(plain) ? 'deed' : '';
}

/** "Please tell me" is only politeness. */
const HIRED =
  /请[你您贵](们|公?司)?(来|帮忙|帮我们?)?(?![们公司问教看说讲查]|告诉|介绍|解释|确认|回答|推荐|联系)\p{Script=Han}/u;

/** 订阅怎么取消 is 怎么取消订阅, but 学生怎么邀请 is not 怎么邀请学生, and 人民币怎么换 not 怎么换人民币. */
const ACTOR = /[员者人师家生户客方主手友们]$|(?<!\p{Script=Han}).$/u;
const BECOMES = /^(转|换|兑|改|升级|降级|切换)/;

function contentOf(plain: string, light: Set<string>): string[] {
  const words: string[] = [];
  let negated = false;
  for (const word of splitRuns(plain).flat()) {
    const found = word.tokens[0] ?? word.parts.join('');
    const token = SPELLINGS[found] ?? found;
    if (NEGATION.test(token)) negated = true;
    else if ((!word.stop || MEANINGFUL.has(token)) && !light.has(token)) {
      words.push(negated ? `!${token}` : token);
      negated = false;
    }
  }
  return negated ? [...words, '!'] : words;
}

const together = (words: string[]) => words.join(' ').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '');

function whoDoes(question: string, asked: string): Meaning['who'] {
  const [, chinese] =
    /(我|你|您|贵公?司)[们家]?(?=能|可以|会|是否|有没有|要|需要|该|应该|怎么|如何|什么时候|多久)/.exec(
      question,
    ) ?? [];
  if (chinese) return chinese === '我' ? 'i' : 'you';
  const [, toWhom] = /(我|你|您)们?[吗呢?？\s]*$/.exec(question) ?? [];
  if (toWhom) return toWhom === '我' ? 'you' : 'i';
  const [, english] =
    /\b(?:can|could|do|does|did|will|would|may|should|shall|must|am|are|have|was|were) (i|we|you)\b/.exec(
      asked,
    ) ?? [];
  return english ? (english === 'you' ? 'you' : 'i') : '';
}

/** 0 unless the questions mean the same. */
export function similarity(a: Meaning, b: Meaning): number {
  const sameIntent =
    a.intent === b.intent ||
    (LOOSE.has(a.intent) && b.intent === 'none') ||
    (a.intent === 'none' && LOOSE.has(b.intent));
  if (!sameIntent || !a.text) return 0;
  if (a.script && b.script && a.script !== b.script) return 0;
  if ((a.who && b.who && a.who !== b.who) || (a.deal && b.deal && a.deal !== b.deal)) return 0;
  if (a.hired !== b.hired) return 0;
  if (a.intent === 'who' && a.who !== b.who) return 0;
  const differ = (key: 'duty' | 'whose' | 'about') => a[key] && b[key] && a[key] !== b[key];
  if (differ('duty') || differ('whose') || differ('about')) return 0;
  // "The address" is that of the website.
  if (a.intent === 'definition' && (a.whose === 'my') !== (b.whose === 'my')) return 0;
  if (a.text === b.text && a.words === b.words) return 1;
  if (!a.words || !b.words) return 0;
  if (a.words !== b.words && a.turned !== b.words && a.words !== b.turned) return 0;
  return a.intent === b.intent ? 0.95 : 0.9;
}

interface Row {
  id: string;
  question: string;
  variants: string;
  answer: string;
  origin: 'person' | 'ai';
  evidence: string;
}

interface Entry {
  row: Row;
  evidence: Evidence[];
  meanings: Meaning[];
  tokens: Set<string>;
  /** Of the question and its other phrasings only. */
  asked: Set<string>;
}

export interface FaqCandidate {
  hit: Omit<Hit, 'score'>;
  coverage: number;
  /** How much of what the visitor asks is in the question of the entry, like the heading of a passage. */
  inQuestion: number;
  tokens: Set<string>;
}

export function createFaqs(db: Db) {
  const version = db.prepare('SELECT kb_version AS v FROM sites WHERE id = ?');
  const load = db.prepare(
    'SELECT id, question, variants, answer, origin, evidence FROM faqs WHERE site_id = ? AND enabled = 1',
  );
  const evidenceHolds = createEvidenceCheck(db);
  const cache = new Map<string, { version: number; entries: Entry[] }>();

  function read(row: Row): Entry {
    const phrasings = [row.question, ...(JSON.parse(row.variants) as string[])].filter((text) => text.trim());
    return {
      row,
      evidence: JSON.parse(row.evidence),
      // A phrasing that is only a name is in the language of the answer.
      meanings: phrasings.map(readMeaning).map((meaning) => ({
        ...meaning,
        script: meaning.script || scriptOf(row.answer) || 'other',
      })),
      tokens: new Set([
        ...tokenize([...phrasings, row.answer].join('\n')),
        ...amountsIn(row.answer),
        ...phrasings.flatMap(askedIn),
      ]),
      asked: new Set([...tokenize(phrasings.join('\n')), ...phrasings.flatMap(askedIn)]),
    };
  }

  function entriesOf(siteId: string): Entry[] {
    const current = (version.get(siteId) as { v: number } | undefined)?.v ?? 0;
    const cached = cache.get(siteId);
    if (cached?.version === current) return cached.entries;
    // During a crawl every page brings a new version, and reading hundreds of entries again takes a while.
    const before = new Map(cached?.entries.map((entry) => [entry.row.id, entry]));
    const entries = (load.all(siteId) as unknown as Row[])
      .map((row) => {
        const known = before.get(row.id);
        return known && isSameRow(known.row, row) ? known : read(row);
      })
      // What the model wrote is only as good as its source: when that is gone, the answer goes with it at once. What a person wrote
      // stays, and only stops naming the source.
      .flatMap((entry) => {
        const { origin, evidence: stored } = entry.row;
        const evidence: Evidence[] = stored === '[]' ? [] : JSON.parse(stored);
        const holds = evidence.length > 0 && evidenceHolds(siteId, evidence);
        return holds || origin === 'person' ? { ...entry, evidence: holds ? evidence : [] } : [];
      });
    cache.set(siteId, { version: current, entries });
    return entries;
  }

  return {
    /** `lang` is the visitor's, for a question that shows none. */
    match(siteId: string, question: string, lang?: Lang): FaqHit | null {
      // Longer texts describe a situation. A person's prepared answer to one sentence would miss the point.
      if (!question.trim() || question.length > 200) return null;
      const entries = entriesOf(siteId);
      if (entries.length === 0) return null;
      const asked = readMeaning(question);
      asked.script ||= lang === 'zh' ? 'zh' : lang ? 'other' : '';
      const best = (origin: Row['origin']) => {
        let found: FaqHit | null = null;
        for (const { row, evidence, meanings } of entries) {
          if (row.origin !== origin) continue;
          const score = Math.max(...meanings.map((meaning) => similarity(asked, meaning)));
          if (score > (found?.score ?? 0)) {
            found = { id: row.id, question: row.question, answer: row.answer, score, evidence };
          }
        }
        return found;
      };
      // What a person wrote wins, also over a closer wording by the model.
      return best('person') ?? best('ai');
    },

    /** FAQ entries as passages, for questions that resemble one without being the same. */
    search(siteId: string, units: Unit[]): FaqCandidate[] {
      return entriesOf(siteId)
        .map(({ row, evidence, tokens, asked }) => ({
          hit: {
            chunkId: 0,
            docId: row.id,
            title: row.question,
            url: null,
            heading: null,
            text: row.answer,
            onPage: false,
            ...(evidence.length > 0 && { evidence }),
          },
          coverage: coverage(units, tokens),
          inQuestion: coverage(units, asked),
          tokens,
        }))
        .filter((candidate) => candidate.coverage > 0);
    },
  };
}

const isSameRow = (a: Row, b: Row) => (Object.keys(b) as (keyof Row)[]).every((key) => a[key] === b[key]);

export type Faqs = ReturnType<typeof createFaqs>;
