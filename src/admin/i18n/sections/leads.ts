/** Texts of one part of the console. Both languages have the same shape. */
export const leadsZh = {
  /** The second and every other second part is marked. `visitors` left the `leads`, some more than one. */
  statement: (interested: string, leads: string, _visitors: string): string[] => [
    `近 30 天，大约 ${interested} 位访客问过价格、定制或库存，`,
    `留下 ${leads} 条线索`,
    '。',
  ],
  intro: (days: number) =>
    `访客问过这类问题以后留下的联系方式。是否想买，是系统按问题里的用词推测的，可能猜错，也会漏掉一些人，联系前请先看他的原话。保留 ${days} 天，到期自动删除，要长期跟进的请先导出。`,
  empty: '还没有线索',
  emptyBody: '访客问价格、定制、库存或试用时，助手先回答，再在答案下面请他留个联系方式。留下的会出现在这里。',
  off: '现在没有请访客留联系方式。打开后，他们问价格、定制或库存时就会看到输入框。',
  offAction: '去打开',
  filterAll: '全部',
  filterOpen: '待联系',
  noneOpen: '都联系过了。',
  open: '待联系',
  asked: '问的是',
  markDone: '标为已联系',
  markOpen: '改回待联系',
  deleteTitle: '删除这条线索？',
  deleteBody: '联系方式也会一并删除，无法恢复。',
  exportTitle: '导出线索',
  /** On the overview. */
  task: (_n: number) => '条线索等你联系',
  taskBody: '系统推测他们可能想买，联系前请先看他们的原话。',
  taskAction: '去联系',
  settings: '线索',
  enabled: '访客可能想买时，请他留联系方式',
  enabledHint:
    '访客问价格、定制、库存或试用时，助手照常回答，再在答案下面放一个输入框。一个对话里只主动问一次；答不上来时会再问。是否想买按用词推测，会有猜错和漏掉的。',
  text: '提示文字',
  textPlaceholder: '想要报价或细聊？留个联系方式，我们来找你。',
  /** Of conversations. */
  interested: '可能想买',
  interestedHint: '“可能想买”是系统按问题里的用词推测的，会有猜错和漏掉的，请以访客的原话为准。',
  tryNote: '访客会在这里看到留联系方式的输入框。',
};

export const leadsEn: typeof leadsZh = {
  statement: (interested, _leads, visitors) => [
    `In the last 30 days, about ${interested} ${interested === '1' ? 'visitor' : 'visitors'} asked about prices, custom orders or stock, and `,
    `${visitors} left contact details`,
    '.',
  ],
  intro: (days) =>
    `What visitors left after such a question. Whether they want to buy is a guess from the words they used: it can be wrong, and it misses some, so read what they wrote before you get in touch. Leads are deleted after ${days} days, so export what you want to follow up for longer.`,
  empty: 'No leads yet',
  emptyBody:
    'When visitors ask about prices, custom orders, stock or a trial, the assistant answers first and then asks for their contact details. What they leave appears here.',
  off: 'Visitors are not asked for contact details now. Once this is on, those who ask about prices, custom orders or stock see a field for them.',
  offAction: 'Switch it on',
  filterAll: 'All',
  filterOpen: 'To contact',
  noneOpen: 'You have been in touch with everyone.',
  open: 'To contact',
  asked: 'Asked',
  markDone: 'Mark as contacted',
  markOpen: 'Mark as not contacted',
  deleteTitle: 'Delete this lead?',
  deleteBody: 'The contact details are removed as well. This cannot be undone.',
  exportTitle: 'Export leads',
  task: (n) => (n === 1 ? 'lead to contact' : 'leads to contact'),
  taskBody: 'They may want to buy. That is a guess from their words, so read what they wrote first.',
  taskAction: 'Get in touch',
  settings: 'Leads',
  enabled: 'Ask visitors who may want to buy for their contact details',
  enabledHint:
    'When a visitor asks about prices, custom orders, stock or a trial, the assistant answers as usual and shows a field below the answer. It asks once in a conversation, and again only when it has no answer. Who may want to buy is guessed from the words, so some guesses are wrong and some buyers are missed.',
  text: 'Text',
  textPlaceholder: 'Want a quote or more details? Leave your email or phone number and we will get in touch.',
  interested: 'May buy',
  interestedHint:
    '“May buy” is a guess from the words in the questions. It can be wrong, and it misses some buyers. Go by what the visitor wrote.',
  tryNote: 'Here visitors see a field for their contact details.',
};
