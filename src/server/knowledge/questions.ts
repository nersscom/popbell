/**
 * Questions made from headings, for sites without a language model. Real visitors read them, so a heading becomes a
 * question only when a rule below knows how a person would ask about it. All others are dropped.
 */
import { normalize } from './tokenize.ts';

export const MAX_QUESTIONS = 5;
export const HAN = /\p{Script=Han}/u;
/** Nothing that could lead a visitor somewhere else: addresses, long numbers, markup. */
export const UNSAFE = /https?:|www\.|\.(com|cn|net|org|io|top|xyz)\b|@|\d{6,}|[<>{}[\]|\\`*_#]/i;

type Rule = [RegExp, (...parts: string[]) => string];

/** Up to five questions a visitor could ask about a page. */
export function suggestFromHeadings(headings: string[], title: string): string[] {
  const out: string[] = [];
  for (const heading of [...headings, title]) {
    const question = questionFor(heading);
    if (question && !out.some((other) => sameQuestion(other, question))) out.push(question);
    if (out.length === MAX_QUESTIONS) break;
  }
  return out;
}

export function sameQuestion(a: string, b: string): boolean {
  const key = (text: string) => normalize(text).replace(/[\s\p{P}]+/gu, '');
  return key(a) === key(b);
}

/** Headings that every site has and nobody asks about. */
const GENERIC =
  /^(关于我们|联系我们|加入我们|联系方式|登录|注册|订阅|分享|下载|contact( us)?|about( us)?|use cases|change ?log|log in|sign (in|up))$/i;

/** Null when the heading gives no natural question. */
export function questionFor(heading: string): string | null {
  // "G1 小炉 · 热风式", "Step 2: Install the app": the first part that makes sense alone.
  for (const raw of heading.split(/\s*[·•|｜—：]\s*|\s+[-–]\s+|:\s+/)) {
    const part = raw
      .replace(
        /^\s*(第?[\d一二三四五六七八九十]+(\.\d+)*[步章节条]?[、.．)）]\s*|[（(][\d一二三四五六七八九十]+[)）]|\d+(\.\d+)*\s+(?=\D))/u,
        '',
      )
      .replace(/[。.!！]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    const chinese = HAN.test(part);
    const length = [...part].length;
    if (length < 2 || length > (chinese ? 24 : 70) || UNSAFE.test(part) || GENERIC.test(part)) continue;
    const question = chinese ? inChinese(part) : inEnglish(part);
    if (question) return question;
  }
  return null;
}

// ------------------------------------------------------------- Chinese

const VERBS =
  '申请|使用|安装|配置|设置|创建|新建|开通|注册|取消|暂停|修改|更改|查看|查询|下载|升级|绑定|解绑|联系|购买|选购|挑选|支付|接入|集成|部署|导入|导出|添加|删除|重置|找回|连接|清洁|清洗|保养|预约|开具|备份|迁移|管理|参加|提交|邀请|注销|退款|退货|换货|退换|开票|报修|下单|验证|分享|启用|关闭';
/** After a noun only some of them are still verbs: "发票开具", but not "语言绑定". */
const ENDS_WITH_VERB =
  /^(.{2,6})(安装|设置|配置|清洁|清洗|保养|开具|导入|导出|注册|注销|取消|重置|找回|升级|下载|退款|退货|换货|报修|预约|购买)$/;
const STARTS_WITH_VERB = new RegExp(`^(${VERBS})`);
/** "支付宝", "管理员", "购买须知": a verb in front, but not something to do. */
const NOT_AN_ACTION =
  /^(支付宝|管理[员者层]|安装包|连接[器线]|使用[者量])|(须知|记录|中心|列表|协议|场景|案例|情况|策略|服务|日志|通知|经理|平台|工具|范围|条件|限制|问题|时间|按钮|政策)$/;
const MODEL = /(^|\s)[A-Z][A-Za-z]{0,5}-?\d{1,4}[A-Za-z]?(?=\s|$|\p{Script=Han})/u;

const CHINESE: Rule[] = [
  [
    /^(忘记.+|(?:收不到|打不开|连不上|登不上|无法|不能).+|.+(?:失败|[写填]错了?|丢了|丢失|损坏|坏了|卡纸))$/,
    (a) => `${a}怎么办？`,
  ],
  [/^(不在.+[内中])$/, (a) => `哪些情况${a}？`],
  [/^(?:价格|费用|收费|资费|定价)(?:方案|说明|标准|表)?$/, () => '价格是多少？'],
  [/^(运费|邮费|快递费)(?:说明|标准)?$/, (a) => `${a}怎么算？`],
  [/^(.{2,})(?:价格|费用|收费|资费|定价|售价)(?:说明|标准)?$/, (a) => `${a}多少钱？`],
  [/^((?:营业|服务|工作|开放|上班|客服)时间)$/, (a) => `${a}是几点到几点？`],
  [/^(.*)(到账|发货|处理|审核|送达|生效)(?:时间|时效)$/, (a, b) => `${a}多久${b}？`],
  [/^(.*(?:周期|时效|期限|时长|有效期|保修期|质保期))$/, (a) => `${a}是多久？`],
  [/^(.{2,}范围)$/, (a) => `${a}包括哪些？`],
  [/^(?:保修|质保)(?:说明|服务)?$/, () => '保修多久？'],
  [/^(?:配送|发货|物流|送货)(?:说明|服务|方式)?$/, () => '下单后多久能送到？'],
  [/^隐私(?:政策|条款|协议|保护)?$/, () => '你们会怎么使用我的信息？'],
  [/^(.{2,})(?:政策|规则|条款|规定|制度)$/, (a) => `${a}是怎么规定的？`],
  [/^(.{2,})(条件|要求)$/, (a, b) => `${a}有什么${b}？`],
  [/^(.{2,})(?:区别|差别|对比|不同)$/, (a) => `${a}有什么区别？`],
  [/^(.{2,})限制$/, (a) => `${a}有限制吗？`],
  [/^((?:付款|支付|配送|登录|开票|退款)方式)$/, (a) => `有哪些${a}？`],
  [/^(.*[^\s](?:参数|功能|特点|优势|权益))$/, (a) => `${a}有哪些？`],
  [/^(.+)订阅$/, (a) => `怎么订阅${a}？`],
  [/^(免费试用|试用)$/, (a) => `可以${a}吗？`],
  [
    /^(单点登录|两步验证|双重验证|离线使用|货到付款|多人协作|(?:自动|批量|定时).{2,4})$/,
    (a) => `支持${a}吗？`,
  ],
  [/^(.+)使用(?:说明|指南|教程|方法|手册)$/, (a) => `${a}怎么用？`],
  [/^(.{2,}套装)$/, (a) => `${a}包含什么？`],
];

function inChinese(heading: string): string | null {
  const topic = heading.replace(/[?？\s]+$/, '');
  const asks =
    /怎么|怎样|如何|什么|哪[些里个种]|多久|多少|几[个天次]|由?谁|为何|会不会|能不能|是否|要不要|吗$/.test(
      topic,
    );
  // Pointing words mean nothing away from the text around them.
  if (/这[个里些]|那[个里些]|它|两[款者种]|以下|如下|下面/.test(topic)) return null;
  if (asks)
    return /[，,；;。]/.test(topic) && !/[?？]$/.test(heading) ? null : finish(`${speaksToUs(topic)}？`);
  if (/[，,；;。！!]/.test(topic)) return null;

  const parts = topic.split(/\s*[、与和及]\s*/).filter(Boolean);
  if (parts.length === 1) return finish(chineseTopic(topic));
  const joined = topic.replace(/[与及]/g, '和');
  if (parts.length === 2 && parts.every((part) => MODEL.test(part))) return finish(`${joined}有什么区别？`);
  if (parts.every(isAction)) return finish(`怎么${joined}？`);
  if (/(政策|规则|条款|规定|条件|要求|区别|对比)$/.test(topic)) return finish(chineseTopic(joined));
  for (const part of parts) {
    const question = chineseTopic(part);
    if (question) return finish(question);
  }
  return null;
}

const isAction = (topic: string) => STARTS_WITH_VERB.test(topic) && !NOT_AN_ACTION.test(topic);

function chineseTopic(topic: string): string | null {
  const process = /^(.{2,})(流程|步骤|方法|教程|指南)$/.exec(topic);
  if (process) {
    if (isAction(process[1]!)) return `怎么${process[1]}？`;
    return /流程|步骤/.test(process[2]!) ? `${topic}是怎样的？` : null;
  }
  const known = apply(CHINESE, topic);
  if (known) return known;
  if (isAction(topic)) return `怎么${topic}？`;
  const reversed = ENDS_WITH_VERB.exec(topic);
  if (reversed && !NOT_AN_ACTION.test(topic)) return `${reversed[1]}怎么${reversed[2]}？`;
  return MODEL.test(topic) && topic.replace(/[^\p{Script=Han}]/gu, '').length >= 2
    ? `${topic}有什么特点？`
    : null;
}

/** The site says "we", the visitor says "you". */
function speaksToUs(topic: string): string {
  return topic.replace(/我们/g, '你们');
}

function finish(question: string | null): string | null {
  return (
    question
      ?.replace(/(\p{Script=Han})([A-Za-z0-9])/gu, '$1 $2')
      .replace(/([A-Za-z0-9%])(\p{Script=Han})/gu, '$1 $2') ?? null
  );
}

// ------------------------------------------------------------- English

const ACTIONS =
  `install configure set|up create cancel change update upgrade downgrade switch download connect contact buy deploy import export
  add remove delete reset manage use request apply track choose enable disable invite migrate verify enforce report clean pay
  redeem schedule book renew transfer share restore back|up sign|up log|in`
    .split(/\s+/)
    .map((verb) => verb.replace('|', ' '));

const ENGLISH: Rule[] = [
  [/^(?:plans?|pricing|prices?|costs?)$/, () => 'How much does it cost?'],
  [/^(?:shipping|delivery)(?: times?)?$/, () => 'How long does shipping take?'],
  [/^shipping (?:costs?|fees?|rates?)$/, () => 'How much is shipping?'],
  [/^returns?$/, () => 'How do I return an item?'],
  [/^refunds?$/, () => 'How do I get a refund?'],
  [/^return shipping$/, () => 'Who pays for return shipping?'],
  [/^warranty$/, () => 'What does the warranty cover?'],
  [/^privacy(?: policy)?$/, () => 'How do you use my data?'],
  [/^(?:data )?security$/, () => 'How is my data protected?'],
  [/^mobile apps?$/, () => 'Is there a mobile app?'],
  [/^payment (?:methods|options)$/, () => 'Which payment methods do you accept?'],
  [/^((?:opening|business|office|support) hours)$/, (a) => `What are your ${a}?`],
  [/^(\w+ mode)$/, (a) => `Is there a ${a}?`],
  [/^(single sign-on|sso|two-factor authentication|offline access|webhooks)$/, (a) => `Do you support ${a}?`],
  [
    /^(.+) (?:and|vs\.?|versus) (.+?)(?: compared)$/,
    (a, b) => `What is the difference between ${a} and ${b}?`,
  ],
  [/^(.+) (?:vs\.?|versus) (.+)$/, (a, b) => `What is the difference between ${a} and ${b}?`],
  [/^(.* ?(?:subscription|membership|free trial|referral program))$/, (a) => `How does the ${a} work?`],
  [/^(.+ (?:requirements|limits|features|specifications|fees|rates))$/, (a) => `What are the ${a}?`],
  [/^(.+ (?:policy|process|fee|period))$/, (a) => `What is the ${a}?`],
];

function inEnglish(heading: string): string | null {
  const text = heading.replace(/[?\s]+$/, '');
  const mine = (part: string) => part.replace(/\byours\b/gi, 'mine').replace(/\byour\b/gi, 'my');
  if (/^how it works$/i.test(text)) return 'How does it work?';
  const how = /^how to (.+)$/i.exec(text);
  if (how) return `How do I ${mine(how[1]!)}?`;
  // "When you get your money back", "How we use your data".
  const indirect = /^(what|how|when|where|why) (you|we) (?!are\b|can\b|will\b)(.+)$/i.exec(text);
  if (indirect)
    return `${capital(indirect[1]!)} do ${/we/i.test(indirect[2]!) ? 'you' : 'I'} ${mine(indirect[3]!)}?`;
  const direct =
    /^(how (do|does|can|much|many|long|often|is|are)|(what|when|where|who|why|which)( \w+)? (is|are|do|does|can|should|happens?|if)|can|could|do|does|is|are|will|should)\b/i;
  if (direct.test(text)) return `${capital(text)}?`;
  if (/[?]$/.test(heading) && text.includes(' ')) return `${capital(text)}?`;
  if (/[,;!]/.test(text)) return null;

  const topic = /^[A-Z][a-z]+( [^A-Z]|$|-)/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;
  // "Cancel a subscription" is something to do, "transfer fees" are not.
  const action = englishAction(topic, mine);
  const isPlainAction = /^\w+(ing\b| up)? (an?|the|your|my|new) /i.test(topic);
  const known = (isPlainAction && action) || apply(ENGLISH, topic) || action;
  if (known) return known;
  const parts = topic.split(/\s*(?:,| and | & )\s*/);
  for (const part of parts.length > 1 ? parts : []) {
    const question = apply(ENGLISH, part.toLowerCase());
    if (question) return question;
  }
  // "YZ-300 scanner" is a product, "FTS5 Strings" is a chapter.
  const isProduct = /^[A-Z][A-Za-z]{0,5}-?\d{1,4}[A-Za-z]?( [a-z-]+){1,3}(?<!s)$/.test(topic);
  return isProduct ? `What is the ${topic}?` : null;
}

function englishAction(topic: string, mine: (text: string) => string): string | null {
  const [first = '', ...rest] = topic.split(' ');
  if (rest.length === 0 || /^import (tax|dut)/i.test(topic)) return null;
  const word = first.toLowerCase();
  const stem = /^(.{2,})ing$/.exec(word)?.[1];
  const verbs = stem ? [stem, `${stem}e`, stem.replace(/(.)\1$/, '$1')] : [word];
  const phrase = verbs.find((verb) => ACTIONS.includes(verb) || ACTIONS.includes(`${verb} ${rest[0]}`));
  return phrase ? `How do I ${phrase} ${mine(rest.join(' '))}?` : null;
}

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

function apply(rules: Rule[], topic: string): string | null {
  for (const [pattern, question] of rules) {
    const match = pattern.exec(topic) ?? (HAN.test(topic) ? null : new RegExp(pattern, 'i').exec(topic));
    if (match) return question(...match.slice(1));
  }
  return null;
}
