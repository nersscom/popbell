import { contactIn } from './contact.ts';
import { weight } from './question.ts';

/** Someone has to deal with it: a quote, a larger order, something made to measure, a partnership. */
const NEEDS_PERSON = new RegExp(
  [
    '报个?价|询价|批发|批量|大量|起订|团购|定制|订制|定做|订做|贴牌|代工|私有化部署|\\bo[de]m\\b',
    '[做当招总]\\S{0,4}代理|代理(?:商|加盟|政策|条件|费)|经销|加盟|分销|商务合作|(?:谈|想|怎么|如何)合作|合作(?:方式|流程)',
    '(?:想|要|打算|准备|企业|公司|单位|学校|集中|统一|政府)采购|采购(?:\\d|[一几]|多少|价|量|合同|流程)',
    '\\b(?:quotations?|(?:a|an|the|my|get|request|price) quote|quote (?:me|for)|bulk|wholesale|resellers?|distributors?|dealers?)\\b',
    '\\b(?:moq|minimum order|volume (?:pricing|discounts?|orders?)|bespoke|white[- ]label|custom(?:[- ]made|i[sz]ed)?(?: (?:orders?|versions?|builds?|sizes?|designs?|colou?rs?)))\\b',
    '\\b(?:custom[- ]made|customi[sz](?:e|ed|ation))\\b',
  ].join('|'),
  'i',
);

/** On the way to buying: prices, stock, trials, bookings. */
const BUYING = new RegExp(
  [
    '多少钱|[什啥]么?价|价格|价位|价钱|费用|收费|贵[吗不]|便宜|优惠|折扣|打折|活动价|分期|预算',
    '(?:怎么|如何|怎样|哪里|哪儿|在哪|想|要|打算|准备|可以|能|直接|值得)(?:能|可以)?(?:购?买|订购|下单|入手|订(?!阅|单))|选购|购买(?:方式|渠道|链接|流程)|买(?:得|不)到',
    '有货|没货|现货|缺货|断货|补货|到货|预售|交期|货期|(?:有|没|无|剩)\\S{0,3}库存|库存(?:多少|还有|情况|够|充足|吗)|(?:多久|几天|什么时候|何时|多长时间)(?:能|可以)?[发交]货',
    '试用|样品|样机|打样|寄样|试听|(?:预约|安排|申请|看看?)演示|演示一下|预约|预定|报名',
    '\\b(?:how much|prices?|pricing|costs?|discounts?|coupons?|promo(?:tions?)?|cheap(?:er|est)?|installments?|financing)\\b',
    '\\b(?:buy|buying|purchase|purchasing|(?:can|could|do|to|like to|want to) order|order (?:one|some|online|\\d+)|where can i get)\\b',
    '\\b(?:in stock|out of stock|still available|back[- ]?order|pre-?order|restock(?:ed|ing)?|lead time)\\b',
    '\\b(?:(?:a|free) trial|(?:a|free|product|request|order) samples?|(?:a|book|get|request|schedule|live) demo|book (?:a|an|the)|appointments?)\\b',
  ].join('|'),
  'i',
);

/** Bought already, or about how to use something that has to do with prices or orders. */
const NOT_BUYING = new RegExp(
  [
    '退货|退款|退换|换货|退[钱费]|维修|修理|返修|保修|质保|售后|坏了|故障|投诉|赔|发票|物流|快递',
    '我的订单|订单号|取消|(?:已经?|刚|上次|之前|去年|上个?月|昨天)\\S{0,3}(?:买|下单|付款|订)|买(?:了|的|过|完|回来)|购买(?:记录|日期|凭证|后|的)|到货后|收到货',
    '(?:怎么|如何|怎样|在哪里?)(?:设置|修改|调整|更改|录入|导入|导出|配置|查看|统计)',
    '\\b(?:refunds?|returns?|returned|returning|exchange|repairs?|repaired|warranty|broken|defective|invoices?|receipts?|tracking|my order|cancel\\w*|bought|purchased|complain\\w*)\\b',
    '\\bhow (?:do|can|to|would|should)(?: i| we| you)? (?:set|change|edit|update|configure|import|export|display|show)\\b',
  ].join('|'),
  'i',
);

const HAN = /[\u3400-\u9fff]/;

/**
 * The visitor asks about a price, something made to order, stock, a trial or the like, so the owner may win a
 * customer. Words decide it, not a model: it works for every way of answering, costs nothing and adds no waiting.
 */
export function showsInterest(question: string): boolean {
  // Spaces between Chinese characters mean nothing.
  const text = HAN.test(question)
    ? question.replace(/(?<=[\u3400-\u9fff\d])\s+(?=[\u3400-\u9fff\d])/g, '')
    : question;
  return NEEDS_PERSON.test(text) || (BUYING.test(text) && !NOT_BUYING.test(text));
}

const AROUND_CONTACT =
  /我|你们?|您|的|是|电话|手机|微信|邮箱|邮件|号码?|联系(?:方式)?|加|打|发|给|回|到|请|麻烦|谢谢|你好|一下|\b(?:my|mine|phone|mobile|cell|number|e-?mail|address|wechat|is|it|s|call|text|contact|reach|write|me|us|at|on|to|please|pls|thanks?|thank you|hi|hello)\b/gi;

/** Nothing but a way to reach the visitor, such as "我的电话是 13800138000". */
export function isOnlyContact(text: string): boolean {
  const contact = contactIn(text);
  if (!contact) return false;
  const [before, after = ''] = text.split(contact.found);
  return weight(`${before} ${after}`.replace(AROUND_CONTACT, ' ')) <= 2;
}
