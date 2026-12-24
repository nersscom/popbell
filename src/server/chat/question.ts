/** Words that point at the page, or at something said before. */
const POINTS_AT_PAGE =
  /这(?!么|样|儿?时)|此(页|文|处|款|产品|商品)|本(页|文|款|产品|商品|课程|文章|教程)|当前(页|的?产品|的?商品)|该(页|款|产品|商品|功能|文章)|页面|[上下]面|以上|以下|\b(this|these|here|above|below)\b|\bthe (page|article|product|item|post|tutorial)\b/i;
const REFERS_BACK =
  /[它他她]|那(?!么多)|刚才|前面|前者|后者|第[一二两三四五\d]+(个|种|点|条|步|款|项)|另外|其他|别的|还有(别的|其他|吗|呢)|继续|详细|具体|\b(it|its|that|those|they|them|one|ones|former|latter|else|more|instead)\b/i;
const CONTINUES =
  /^(那|还有|如果|要是|但|可是|然后|所以|为什么|为啥|and|but|so|then|why|what about|how about|what if|or)(?![a-z])/i;
const ASKS_OVERVIEW =
  /总结|概括|概述|讲(了|的|什么)|主要内容|介绍一?下|\b(summar\w*|overview|tl;?dr|about)\b/i;

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;

/** Rough amount of meaning: one per CJK character, two per word in other scripts. */
export function weight(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const words = text.replace(CJK, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return cjk + words * 2;
}

export const pointsAtPage = (question: string) => POINTS_AT_PAGE.test(question);

/** Says "this", "it" or the like instead of naming the subject. */
export const isVague = (question: string) => pointsAtPage(question) || REFERS_BACK.test(question);

/** "多少钱" means the product on the page, although it does not say so. */
export const dependsOnPage = (question: string) => isVague(question) || weight(question) < 5;

export const asksOverview = (question: string) => ASKS_OVERVIEW.test(question);

export const isFollowUp = (question: string) =>
  weight(question) <= 7 || REFERS_BACK.test(question) || CONTINUES.test(question.trim());

export function withoutSiteName(title: string): string {
  const first = title.split(/\s[|·•–—_-]\s|[|｜]/)[0]!.trim();
  return first || title;
}

const GREETING =
  /^(你好|您好|哈喽|嗨|在吗|在么|有人吗|早上好|下午好|晚上好|(hi|hello|hey|hiya|good (morning|afternoon|evening))( (there|all|everyone|guys))?)(呀|啊|哦)?$/i;
const THANKS =
  /^(谢谢|多谢|感谢|谢了|好的|好的?谢谢|知道了|明白了|ok|okay|thanks?|thank you|got it|great)(你|您|了|啦|哦|啊|very much|a lot|so much)?$/i;
const WHO =
  /^(你是谁|你是什么|你叫什么(名字)?|你能做什么|你会什么|你?是(真人|机器人|人工智能|AI)(吗|么|还是.{1,6})?|who are you|what are you|what can you do|are you (a |an )?(real |human|person|bot|robot|ai|machine).{0,20})$/i;

/** Small talk needs neither a search nor a model. */
export function smallTalk(question: string): 'greeting' | 'thanks' | 'who' | null {
  const text = question.replace(/[\s,，。.!！?？~～]+/g, ' ').trim();
  if (GREETING.test(text)) return 'greeting';
  if (THANKS.test(text)) return 'thanks';
  return WHO.test(text) ? 'who' : null;
}

const PERSON_ZH = '(?:(?:人工|真人|活人)(?:客服|服务|坐席|座席)?|客服)';
/** Said in one clause, whatever stands around it: "没解决，帮我转人工". */
const WISH_ZH = new RegExp(
  `^(?:怎么?|怎样|如何)?(?:[转轉]接?|接|切换?|换)(?:到|成|给|至)?个?${PERSON_ZH}$|` +
    `^(?:找|叫|联系|呼叫|连线|跟|和|与)(?:个|一?位|一个)?${PERSON_ZH}(?:聊天|聊+|说话?|讲话?|谈+|沟通|对话|交流)?$`,
);
const WANTS_ZH = new RegExp(
  `^(?:我|就|只|那|还是)*(?:想要|要|需要|给我)(?:个|一个)?${PERSON_ZH}[吧啊呀了]*$`,
);
/** These words are a wish only when nothing else is said. */
const BARE_ZH = new RegExp(`^(?:有(?:没有)?)?${PERSON_ZH}$`);
const POLITE_ZH =
  /你好|您好|请|麻烦|谢谢|帮忙|帮我|给我|让我|我|想要?|需要|要|可不可以|可以|能不能|能否|能|可否|直接|赶紧|赶快|快点?|马上|立刻|现在|一下|吗|么|呢|吧|啊|呀|啦|了/g;

const REAL_EN = '(?:an? |the |some )?(?:(?:real|actual|live|human) ){0,2}';
const SOMEBODY_EN = '(?:human(?: being)?|person|someone|somebody)';
const STAFF_EN =
  '(?:agent|operator|representative|rep|staff(?: member)?|member of staff|sales|(?:customer )?(?:service|support|care)(?: (?:agent|person|team|rep|representative))?)';
const WISH_EN = new RegExp(
  `^(?:how (?:do )?)?(?:to )?(?:(?:(?:talk|speak|chat) (?:to|with)|(?:connect|transfer|switch|forward|put)(?: this| through| over)? (?:to|with)) ${REAL_EN}(?:${SOMEBODY_EN}|${STAFF_EN})|get ${REAL_EN}${SOMEBODY_EN})(?: (?:about|regarding) .+)?$`,
);
const BARE_EN =
  /^(?:is there )?(?:an? )?(?:(?:real|actual|live) (?:human|person|agent|chat|support)|human(?: (?:agent|support|being|help|person))?|representative)(?: here| available)?$/;
const POLITE_EN =
  /\b(?:please|pls|hi|hello|hey|thanks|thank you|can|could|may|i|we|you|would|d|like|want|wanna|need|just|now|let|me|us)\b/g;
const MAX_WISH_CHARS = 300;
const HAN = /[\u3400-\u9fff]/;

/**
 * The visitor wants to be handed to a person: "转人工", "I'd like to talk to a human". Questions about it, such as
 * "你们有人工客服吗，几点上班", are ordinary questions.
 */
export function wantsPerson(question: string): boolean {
  if (question.length > MAX_WISH_CHARS) return false;
  const clauses = question
    .toLowerCase()
    .split(/[,，.。;；!！?？~～、\n]+/)
    .map((clause) => clause.trim());
  const said = clauses
    .map((clause) =>
      HAN.test(clause)
        ? clause.replace(POLITE_ZH, '').replace(/\s+/g, '')
        : clause.replace(/['’]/g, ' ').replace(POLITE_EN, ' ').replace(/\s+/g, ' ').trim(),
    )
    .filter(Boolean);
  if (clauses.some((clause) => WANTS_ZH.test(clause.replace(/\s+/g, '')))) return true;
  if (said.some((clause) => WISH_ZH.test(clause) || WISH_EN.test(clause))) return true;
  return said.length === 1 && (BARE_ZH.test(said[0]!) || BARE_EN.test(said[0]!));
}
