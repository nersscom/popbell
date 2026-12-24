/** Word lists behind tokenising, scoring and FAQ matching. */

const list = (text: string) => new Set(text.trim().split(/\s+/));

/** Carry no meaning for retrieval: never indexed, never scored. */
export const STOP_WORDS = list(`
  的 了 和 与 及 或 在 是 就 都 也 还 而 吧 吗 呢 啊 呀 哦 嘛 哈 么 之 其 着 被 把 对 对于 关于 以及 并 并且 但 但是
  因为 所以 如果 那么 然后 而且 或者 我 你 您 他 她 它 我们 你们 您们 他们 自己 咱们 这 那 这个 那个 这些 那些 这里 那里
  怎么 怎样 怎么样 怎么办 如何 咋 咋办 什么 啥 哪 哪个 哪些 哪里 哪儿 谁 几 多少 多久 是否 能否 可否 吗 能 会 可以 能够 可不可以 能不能
  是不是 有没有 会不会 要不要 想 要 请 请问 请教 麻烦 帮 帮忙 帮我 我想 想问 问 问下 一下 一个 一些 有 没 没有 不 很 太 最 更 比较 到 从 向 给
  为 为了 以 于 等 时 上 下 中 里 个 种 办 样 需要 应该 进行 通过 使用 用 你好 您好 谢谢 知道 告诉 介绍 说明 时候 什么时候 为什么 为何 时间
  意思 不想 不要 想要 出来 起来 一直 几个 几天 几年 几次 几月 几点 多长 是什么 分别 各自 时 后 前 内
  の は が を に で と も や へ から まで です ます ました ません か ください する した して いる ある こと もの これ それ この その どう どの いくら いつ どこ なに 何
  은 는 이 가 을 를 의 에 에서 와 과 도 로 으로 하다 입니다 있나요 어떻게 무엇 언제 어디 얼마 하나요 되나요
  a an the and or but if then else of to in on at by for from with as is are was were be been being am do does did done has have
  had having i me my we us our you your he him his she her it its they them their this that these those there here what which who
  whom whose when where why how can could may might will would shall should must not no nor so than too very just about into over
  under up down out off again more most some any all each both few other such only own same s t ll re ve d m im id ive dont please
  tell know want need like get got hi hello hey thanks thank ok okay use using
`);

/** Politeness and lead-ins in front of or behind the actual question. */
export const FILLER = [
  /^(你好|您好|哈喽|嗨|hi|hello|hey|good (morning|afternoon|evening))+/,
  /^亲(爱的)?(?![子人属情自友戚手密身])/,
  /^(请问(一下)?|请教(一下)?|问(一下|下)|咨询(一下|下)|麻烦(问(一下|下)?)?|打扰(一下|了)?)+/,
  /^((我|我们)?(想|想要|要|需要)?(请问|咨询|了解|知道|问|请教)(一下|下)?)/,
  /^(请|能|可以|能不能)?(帮我|帮忙|告诉我|跟我说|给我)(查|看|介绍|讲|说)?(一下|下)?/,
  /^(你们|贵司|贵公司|咱们|你家|您们|这边)(的|这边|这里|家)?/,
  /(谢谢(你|您)?|感谢|多谢|thanks|thank you|please)+$/,
  /(吗|呢|啊|呀|嘛|哦|哈|(?<![网酒贴])吧|(?<![什怎这那多要])么)+$/,
  /^(please|excuse me|sorry)\s+/,
  /^(can|could|would) you (please )?(tell|show|explain|help|let)( to)?( me| us)?( know)?( with)?( about)?\s+/,
  /^(i|we) (want|need|would like|d like|wanted) to (know|ask|understand|learn)( about)?\s+/,
  /^(i|we) (want|need|would like|d like) to\s+/,
  /^(i was |i am |im )?(just )?wondering( if| about)?\s+/,
  /^do you know\s+/,
];

const LIMIT_WORDS = ['限制', '上限', '最多', 'limit', 'maximum'];
const PRICE_WORDS = [
  '价格',
  '价钱',
  '售价',
  '收费',
  '费用',
  '定价',
  '资费',
  '报价',
  'price',
  'pricing',
  'cost',
  'fee',
];

/**
 * What a question word asks for. The answer to "多重" never says "多重": it says "重量" or just "7.8 kg".
 * `shows` recognises such an amount in lower-case text, which then counts a little as well.
 */
export const ASKS: { ask: RegExp | null; words: string[]; shows: RegExp }[] = [
  {
    ask: /多少钱|什么价|(一共|总共|合计|加起来)要?多少(?![天年月人个克次])|\bhow much (?=(is|are|was|do|does|will|would|for|to|per|a|an|each)\b|\d)|\bhow much$/g,
    words: PRICE_WORDS,
    shows: /[¥$€£]\s?\d|\d\s?(元|块|美元|usd|cny|rmb|eur)/,
  },
  {
    ask: /多重(?!身份|认证|验证|保)|多沉|\bhow heavy\b|\bweighs?\b/g,
    words: ['重量', '净重', '毛重', 'weight'],
    shows: /\d\s?(kg|g|公斤|千克|克|斤|lbs?|oz)(?![a-z])/,
  },
  {
    ask: /多[大宽高深]|多长(?!时间)|\bhow (big|large|wide|tall|deep)\b/g,
    words: ['尺寸', '大小', '容量', '面积', 'size', 'dimensions', 'capacity'],
    shows: /\d\s?(mm|cm|m|毫米|厘米|米|英?寸|平方米|平米|l|升|ml|毫升|[mgt]b|inch(es)?)(?![a-z])/,
  },
  {
    ask: /(几|多少)(天(?!内)|(?=天内))|\bhow many days\b/g,
    words: ['天数'],
    shows: /\d\s?(个?工作日|天|日|(business |working )?days?\b)/,
  },
  {
    ask: /多久|多长(时间)?|几个?(年|月|小时|分钟|星期|周)|多少(年|小时|分钟)|\bhow (long|soon|often)\b|\bhow many (hours|minutes|weeks|months|years)\b/g,
    words: ['时长', '期限', '周期', 'duration', 'period'],
    shows:
      /\d\s?(个?工作日|个?月|年|天|周|个?小时|分钟?|秒|((business |working )?days?|hours?|h|min(ute)?s?|weeks?|months?|years?)(?![a-z]))|每[天周月年]|\bdaily\b/,
  },
  {
    ask: /几点|什么时候|何时|\bwhen\b|\bwhat time\b/g,
    words: ['日期', 'date'],
    shows:
      /\d:\d\d|\d\s?([点号]|月|[ap]\.?m\b)|周[一二三四五六日末]|工作日|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/,
  },
  {
    ask: /多吵|吵不吵|多响|\bhow (loud|noisy)\b/g,
    words: ['噪音', '噪声', 'noise'],
    shows: /\d\s?(db|分贝)/,
  },
  {
    ask: /多少度|多热|多烫|\bhow hot\b/g,
    words: ['温度', 'temperature'],
    shows: /\d\s?(°|度)/,
  },
  {
    // No question word: "最多" stands in the texts as well.
    ask: null,
    words: LIMIT_WORDS,
    shows: /\d\s?[-~至到]\s?\d|不超过|以内|\bup to\b/,
  },
];

/**
 * What visitors call a product when they do not say its name. Texts use the name, so a passage that happens to have
 * one of these words is no better than another. In the form in which the index stores them.
 */
export const GENERAL = list('机器 设备 产品 商品 东西 machin devic product item thing');

/**
 * Different words for the same need. They widen the search and count slightly less than the visitor's own word,
 * which also lets a question in one language find a page in the other.
 */
export const SYNONYMS: string[][] = [
  PRICE_WORDS,
  ['退款', '退钱', '退费', 'refund', 'money back'],
  ['退货', '退换货', '退换', '退回', 'return'],
  ['换货', '更换', '退换货', '退换', 'exchange'],
  ['发货', '配送', '快递', '物流', '送货', '派送', 'shipping', 'delivery', 'dispatch', 'ship', 'deliver'],
  ['运费', '邮费', '快递费', '包邮', 'shipping fee', 'shipping cost', 'postage', 'free shipping'],
  ['到账', '原路返回', '退回', 'credited'],
  ['客服', '人工', '联系方式', '联系', '电话', '热线', 'contact', 'support', 'phone', 'hotline'],
  ['邮箱', '邮件', 'email', 'mail'],
  ['营业时间', '工作时间', '服务时间', '几点', '上班', '开门', 'opening hours', 'business hours', 'hours'],
  ['地址', '位置', '在哪', '在哪里', '怎么走', 'address', 'location', 'located'],
  ['注册', '开户', '创建账号', 'sign up', 'signup', 'register', 'create account'],
  ['登录', '登陆', '登入', 'log in', 'login', 'sign in', 'signin'],
  ['密码', '口令', 'password', 'passcode'],
  ['账号', '账户', '帐号', '帐户', 'account'],
  ['发票', '开票', '专票', '普票', 'invoice', 'receipt', 'vat'],
  ['优惠', '折扣', '打折', '折', '优惠券', '促销', '便宜', 'discount', 'coupon', 'promo', 'promotion'],
  ['试用', '免费体验', '体验', 'trial', 'try'],
  ['免费', '不要钱', 'free'],
  ['取消', '退订', '注销', 'cancel', 'unsubscribe'],
  ['付款', '支付', '付钱', '支付方式', '付款方式', 'pay', 'payment'],
  ['保修', '质保', '维修', '售后', 'warranty', 'guarantee', 'repair'],
  ['安装', '部署', '搭建', 'install', 'setup', 'set up', 'deploy'],
  ['升级', '更新', 'upgrade', 'update'],
  ['套餐', '版本', '方案', 'plan', 'edition', 'tier'],
  ['订阅', 'subscription', 'subscribe'],
  ['包月', '月付', '月订', '按月', 'monthly'],
  ['包年', '年付', '年订', '按年', 'yearly', 'annual', 'annually'],
  ['隐私', '个人信息', '数据安全', 'privacy', 'personal data'],
  ['坏了', '损坏', '破损', '故障', '碎了', 'broken', 'damaged', 'defective', 'faulty'],
  ['员工', '成员', '同事', '席位', '坐席', 'member', 'seat', 'teammate', 'team member', 'agent'],
  ['导出', '下载', 'export', 'download'],
  ['添加', '新增', '增加', '邀请', 'add', 'invite'],
  ['删除', '注销', '清除', 'delete', 'remove'],
  ['购买', '下单', '订购', '付款', 'buy', 'purchase', 'order'],
  ['包裹', '物流', '快递单号', 'package', 'parcel', 'shipment', 'tracking', 'track'],
  ['报错', '错误', '错误码', '出错', 'error'],
  ['离线', '断网', '没网', '没有网络', 'offline', 'no internet', 'without internet'],
  ['招聘', '招人', '岗位', '职位', 'job', 'career', 'hiring', 'vacancy'],
  ['国外', '海外', '境外', '国际', 'international', 'overseas', 'abroad'],
  ['备份', 'backup', 'back up'],
  // Rows of a table of specifications, which visitors rarely call by the name used there.
  ['尺寸', '大小', '体积', '长宽高', 'size', 'dimensions', 'measurements'],
  ['重量', '净重', 'weight'],
  ['功率', '瓦数', '耗电', '几瓦', '多少瓦', 'rated power', 'power consumption', 'wattage', 'watt', 'watts'],
  ['电压', '几伏', '多少伏', 'voltage', 'volt', 'power supply'],
  ['噪音', '噪声', '声音', '安静', 'noise', 'noisy', 'loud', 'quiet', 'sound'],
  LIMIT_WORDS,
];
