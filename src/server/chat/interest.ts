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
    // Somebody in sales, a visit, work to be done for them.
    '(?:找|联系|有|跟|和|转)\\S{0,4}(?:销售|业务员|业务经理|商务)(?!数据|报表|额|量|统计|记录)|(?:销售|业务员|业务经理|商务)\\S{0,3}(?:电话|微信|联系方式)',
    '(?:能不能|可以|能|可否|想)合作|(?:上门|派人|到现场)\\S{0,3}(?:量|看|测|评估|勘|设计)|承接|接\\S{0,4}(?:活|单子?|项目|工程)吗',
    '(?:帮(?:我们?|忙)|找你们|请你们)\\S{0,2}(?:做|开发|设计|搭建?|装修)(?:个|一[个套]|\\S{0,4}(?:网站|官网|小程序|系统|软件|app|logo))',
    '(?:给|为)(?:公司|单位|学校|办公室|店里|员工|团队)\\S{0,5}(?:配|买|装|换|订)|统一(?:换|装|配|订)',
    '\\b(?:talk|speak|chat|contact|reach|someone|somebody|anyone)\\b[^.?!]{0,20}\\bsales\\b|\\bsales (?:team|rep\\w*|person|department|contact|call)\\b',
    '\\b(?:partnerships?|partner with|collaborat(?:e|ion)|roll (?:this|it) out)\\b|\\btake on [^.?!]{0,20}(?:projects?|clients?|work)\\b',
    '\\b(?:can|could|would|do) you (?:build|design|make|create|develop|paint|install|renovate|cater)\\b[^.?!]{0,40}\\b(?:for (?:us|me|my|our)|like this)\\b',
    '\\bdo you (?:do|make|build|offer) (?:custom|commissions?)\\b|\\bcome (?:and|over|out|by)\\b[^.?!]{0,15}\\b(?:look|measure|quote)\\b',
    '(?:开|办)(?:一?[家个间])\\S{0,6}(?:分店|门店|加盟店|你们的店)|(?:做不做|接不接|能不能接|可以接)(?=$|[？?，,。!！\\s])',
    '\\b(?:need|want|looking for|hire|find|get|after) (?:someone|somebody|a (?:contractor|company|team|pro|professional)|people) (?:to|who|that|for)\\b|\\btak(?:e|ing) on (?:new |more )?(?:clients?|customers?|patients?|students?|projects?|work)\\b',
    '\\b(?:can|could|would|do) you (?:plan|organi[sz]e|arrange|host|print|fit|remodel|redo|clean|manage|run|handle|write|shoot|film|translate)\\b[^.?!]{0,40}\\bfor (?:us|me|my|our)\\b',
    '\\b(?:schedule|set up|arrange|book) (?:a|an) (?:\\w+ )?(?:call|meeting|visit|consultation|viewing|test drive|tour)\\b',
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
    // Prices in other words.
    '[怎咋](?:么|样)?卖(?:的|呢|啊|呀)?(?=$|[？?，,。!！\\s])|(?:一共|总共|总价|大概|大约|最低|下来|开通|续费|办理|升级|装修|报名|学费|租金|房价|每?一?个?[年月季天晚]|一[套台个次])(?:费)?\\S{0,2}[要得是]?多少(?:呢|啊|呀)?(?=$|[？?，,。!！\\s])',
    '^(?:还|再)?(?:能|可以)(?:不能|再)*(?:少|低)(?:一?点儿?|些)(?:吗|不|么)?[？?]?$|抹个?零|砍价|议价|套餐|价目表|定价|报个数|学费|租金|定金|订金|押金多少',
    '(?:有|搞|做|什么|啥)\\S{0,3}活动(?:吗|么|不|没有?)?(?=$|[？?，,。!！\\s])|(?:花呗|白条|信用卡|刷卡|货到付款)|(?:怎么|如何|咋)(?:付款|支付|交钱)(?=$|[？?，,。!！\\s])',
    '有\\S{0,3}(?:免费|付费|企业|专业|试用|团队)版|版\\S{0,6}差多少|(?:开通|办理?|升级|续费?)(?:个|成|到|一[个张])?(?:会员|企业版|专业版|付费|年卡|月卡)|(?:怎么|如何|咋)办理(?=$|[？?，,。!！\\s])',
    // Orders without the word, and what somebody asks before one.
    '(?<![需不只还])(?:要|来|拿|订|配|装)(?:\\d+|[一两三四五六七八九十几百千]+)(?:台|件|套|份|箱|瓶|盒|斤|双|袋|只|张(?!图|表)|间|晚|辆|个(?=$|[\\s，,。？?!！]))',
    '(?:我们?|公司|学校|单位|店里?)\\S{0,4}(?:想|要|打算|准备)(?:用|上|装|配|换|租|学)(?:你们|一[套台辆间个])|想(?:租|学|报名?|办)|(?:推荐|选|买)哪[款台]',
    '(?:想|要)(?:了解|咨询)(?:一?下)?(?:你们的?|贵司的?)?(?:服务|产品|业务|装修|课程|培训|方案|合作|价)|(?<!导)(?:[给出发做]|要一?)(?:我们?)?[个份套]\\S{0,6}(?:方案|预算|资料|目录)',
    '(?:现在|今天|今晚|明天)\\S{0,1}(?:下单|订|买|拍)|几号能?到|包邮|运费(?!险)|(?:寄|送|发|邮)到?\\S{1,6}[吗么不](?=$|[？?，,。!！\\s])',
    '(?:[色款码]|\\d|这个)的?还有(?:吗|么|没有?|不)|还有(?:名额|位|座|票|房|空|余)|有(?:空)?[位房](?:置|子|间)?[吗么不]|实体店|展厅|样板间|看(?:到|看)?(?:实物|现车|样品)',
    '先\\S{0,3}(?:试试|试一?下|体验)|(?:能|可以|想)体验|体验(?:课|装|账号|一下)|试(?:驾|吃|听|穿|住)|试一节',
    '订\\S{0,4}(?:包间|包厢|位子?|桌|房)|(?:能|可以|想|怎么|咋)约(?!束|定)|约个|报(?:个|一)\\S{0,5}班|招(?:生|学员)吗|签约|签合同|(?:还|能)\\S{0,2}报(?:上)?名?吗',
    '\\b(?:(?:your|student|group|hourly|daily|nightly|weekly|monthly|room|corporate) rates?|(?:do|would|will) you charge|ballpark|affordable|price list|brochure|catalogue?|quote)\\b(?! a )',
    '\\b(?:is|are) (?:it|this|that|they|these) (?:very |too |really )?expensive\\b|\\bhow (?:do|can|would) (?:i|we) get (?:one|this|these)\\W*$|\\b(?:get|want|need) one for\\b',
    '\\b(?:any|have|got|special|current) (?:\\w+ )?(?:deals?|offers?|specials)\\b|\\bon sale\\b|\\bis there a sale\\b|\\bon the price\\b',
    '\\b(?:which|what) (?:plans?|packages?)\\b|\\b(?:pro|premium|paid|business|enterprise|team|basic|free|family) (?:plan|version|tier|package|edition|membership)\\b',
    "\\b(?:i|we)(?:'d| would|'ll| will|'m| am)?(?: like| need| want| take| looking for)(?: to (?:get|have|order|rent|hire|book))? (?:one|two|three|four|five|six|ten|twenty|a dozen|\\d+)(?= (?:of|please|by|for|units?|pieces?|more)\\b|\\W*$)",
    '\\binterested in (?:the|a|an|your|one|this|these|buying|getting|using|working|renting|joining|learning)\\b|\\b(?:like|want|looking) to (?:rent|hire|enrol+|join|sign up)\\b',
    '\\b(?:do|can|could|would) you (?:also |still )?(?:ship|deliver|send it|post) (?:to|abroad|overseas|internationally|on)\\b|\\b(?:free|cost of|same[- ]day|next[- ]day) (?:shipping|delivery)\\b',
    '\\b(?:can|could|may) (?:i|we) (?:try|test|see) (?:it|one|this|them)\\b(?! (?:on|in|with|again))|\\btry (?:it )?before\\b|\\btrial (?:account|class|lesson|period|session)\\b|\\btest drive\\b',
    '\\bdo you (?:still )?have (?:the |a |an |any )?(?:\\w+ )?(?:size|left|in (?:red|blue|black|white|green|gr[ae]y|small|medium|large)|(?:red|blue|black|white|green|gr[ae]y) one)\\b|\\bany left\\b|\\bone (?:still |be )?available\\b|\\bavailable again\\b',
    '\\b(?:reservations?|reserve (?:a|the) (?:table|room|seat|spot|place|car)|table for|do you have (?:a |any )?(?:slots?|tables?|rooms?|openings?|vacanc\\w+|availability))\\b|\\b(?:slots?|places?|spots?|seats?|rooms?|tables?) (?:left|free|available|tomorrow|tonight)\\b',
    '\\b(?:sign up|enrol+|register) (?:for|in|my)\\b[^.?!]{0,20}\\b(?:course|class|lessons?|workshop|programme?|training)\\b|\\b(?:accept|take) (?:new (?:patients|clients|students)|paypal|cards?|credit|visa|amex|cash|apple pay|klarna)\\b',
    '\\bpay (?:by|with|via|in (?:instal|month|part|cash)|month|on delivery|later)|\\binstal(?:l)?ments?\\b|\\bdeposit (?:required|to)\\b|\\bminimum (?:i|we|you) (?:have|need) to order\\b',
    // Whether there is room, a place or the thing itself, and wanting to come and see it.
    '还有(?!什么|其他|其它|别的|问题|疑问|办法|方法|人|必要|机会|事|没有|效|用)[^\\s，,。？?!！]{1,8}(?:吗|么|没有?)(?=$|[？?，,。!！\\s])|(?:这|那)[^\\s，,。？?!！]{1,10}还在(?:吗|么|不)|(?:过去|过来|去|来|到店|现场|上门)看(?:一?下|看)?(?:车|房|货|样|店|场地|实物)|(?:想|能|可以)(?:过去|过来|到店|去店里)看',
    '提前(?:多久|几天)?(?:约|订|定(?!时)|预)|多少(?:钱)?一(?:[晚天月年次节位平斤桌套台件]|个月|平米)|招\\S{0,4}(?:插班生|新生|学生|学员)|(?:孩子|小孩|宝宝|女儿|儿子)\\S{0,4}(?:报|学|上(?!传))',
    '(?:我|直接)要?拍(?=$|[，,。？?!！\\s])|(?:想|要)(?:了解|咨询)(?:一?下)?\\S{0,8}(?:版|套餐|班|房|车|险|贷|机|券)|(?:今天|明天|后天|周[一二三四五六日天末])(?:能|可以)?做(?:好|完|出来)吗',
    '\\b(?:want|like|need|trying|hoping|looking|going|planning) to (?:book|reserve|order|enrol+|subscribe|get started|switch to)\\b|\\breserve (?:one|it|this|some)\\b|\\b(?:where|how) (?:do|can) i (?:check ?out|place an order|book|reserve (?:a|an|one|my)|enrol+|subscribe)\\b',
    '\\blooking for (?:a|an|some|something)\\b(?! (?:way|manual|setting|option|file|button|page|job|guide|solution|fix|answer|link))|\\blooking to (?:get|buy|book|order|hire|rent|start|sell|move)\\b|\\b(?:are|r) (?:you|u) (?:guys )?(?:free|available|taking|booked)\\b',
    "\\b(?:any|got|have) (?:\\w+ )?(?:openings?|availability|vacanc(?:y|ies)|slots?)\\b|\\bwhat(?:'s| is|s) your (?:commission|fee|rate|minimum)s?\\b|\\bwhat am i looking at\\b",
  ].join('|'),
  'i',
);

/** Bought already, or about how to use something that has to do with prices or orders. */
const NOT_BUYING = new RegExp(
  [
    '退货|退款|退换|换货|退[钱费了]|维修|修理|返修|保修|质保|售后|坏了|故障|投诉|赔|发票|物流|快递',
    '我的订单|订单号|取消|(?:已经?|刚|上次|之前|去年|上个?月|昨天)\\S{0,3}(?:买|下单|付款|订)|买(?:了|的|过|完|回来)|购买(?:记录|日期|凭证|后|的)|到货后|收到货|(?:还没|重新)(?:发|到|收)|少发|发错|不对|打不开|失败|用不了|不能用|没法用|理赔|注销|解绑|反馈|招聘',
    '(?:怎么|如何|怎样|在哪里?)(?:设置|修改|调整|更改|录入|导入|导出|配置|查看|统计)',
    '\\b(?:refunds?|returns?|returned|returning|exchange|repairs?|repaired|warranty|broken|defective|invoices?|receipts?|tracking|my order|cancel\\w*|bought|purchased|complain\\w*|failed|doesn.?t work|won.?t (?:load|open|work|start|let)|not (?:working|loading)|replacement|declined|jobs?|vacancies at|already (?:paid|ordered|booked))\\b',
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
