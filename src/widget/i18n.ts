import type { ChatMessage, ErrorCode, HumanState, Lang, NoticeCode } from '../shared/api.ts';

const en = {
  open: 'Ask a question',
  panel: 'Questions and answers',
  close: 'Close',
  menu: 'More options',
  small: 'Small window',
  wide: 'Large window',
  side: 'Sidebar',
  greeting: 'What would you like to know?',
  intro: 'Answers come from this website, with links to the source.',
  aboutPage: 'About this page',
  popular: 'Often asked',
  onPage: 'Reading',
  signedIn: 'You are signed in',
  signedInAs: (name: string) => `Signed in as ${name}`,
  placeholder: 'Ask about this page or site',
  placeholderAny: 'Type your question',
  placeholderQuote: 'What about this passage?',
  send: 'Send',
  stop: 'Stop',
  searching: 'Looking through the site',
  verifying: 'Checking your browser',
  sources: 'Sources',
  thisPage: 'this page',
  moreSources: (n: number) => `${n} more`,
  goToPassage: 'Show on this page',
  openPage: 'Open page',
  openOriginal: 'Open original',
  linkCopied: 'Link copied. Paste it into your browser to open it.',
  source: (n: number) => `Source ${n}`,
  copy: 'Copy answer',
  copied: 'Copied',
  copyCode: 'Copy',
  good: 'Helpful',
  bad: 'Not helpful',
  why: 'What went wrong?',
  reasons: ['Incorrect', 'Does not answer my question', 'Out of date'],
  reasonOther: 'Tell us more (optional)',
  thanks: 'Thank you. This helps us improve the answers.',
  notSaved: 'Your feedback was not saved. Please try again.',
  stopped: 'Stopped',
  retry: 'Try again',
  latest: 'Go to latest',
  notFound: 'Not what you were looking for?',
  leaveMessage: 'Leave a message',
  contactUs: 'Contact us',
  contactIntro: 'Leave your email or phone number so that we can reply.',
  name: 'Name',
  optional: 'optional',
  contact: 'Email or phone',
  message: 'Message',
  submit: 'Send message',
  lead: 'Want a quote or more details? Leave your email or phone number and we will get in touch.',
  leadUse: 'Used only to answer this enquiry.',
  leadInvalid: 'This does not look like an email address or a phone number.',
  leadDone: (contact: string) => `Got it. We will reach you at ${contact}.`,
  contactDone: 'Message sent',
  contactDoneText: 'We will get back to you soon.',
  backToChat: 'Back to the conversation',
  required: 'Please fill in this field.',
  newChat: 'New conversation',
  newChatConfirm: 'Start over?',
  newChatText: 'This ends the current conversation and deletes it, also on the server.',
  cancel: 'Cancel',
  delete: 'Delete and start over',
  notice: 'Written by AI, can be wrong',
  noSecrets: 'Do not enter passwords',
  byAi: '(Written by AI)',
  selectionAsk: 'Ask about this',
  remove: 'Remove quote',
  dismiss: 'Dismiss',
  you: 'You',
  answer: 'Answer',
  askButton: 'Ask',
  wait: (time: string) => `You can ask again in ${time}.`,
  seconds: (n: number) => `${n} s`,
  minutes: (n: number) => `${n} min`,
  talk: 'Talk to a person',
  nobody: 'Nobody is available right now. Leave your email or phone number so that we can reply.',
  connecting: 'Connecting you to a person',
  ahead: (n: number) => `, ${n} ahead of you`,
  reconnecting: 'Connection lost, trying again',
  serving: 'is talking with you',
  end: 'End conversation',
  typing: 'is typing…',
  placeholderHuman: 'Write a message',
  notSent: 'Not sent yet',
  unread: 'New message',
  notices: {
    'human.waiting': () => 'The team has been notified. You can type your question while you wait.',
    'human.joined': (name: string) => `${name} joined the conversation`,
    'human.left': () => 'Conversation ended. The assistant answers from here.',
    'human.missed': () => en.nobody,
  },
  errors: {
    network: 'The connection was lost. Your question is still here.',
    rate_limited: 'That was a lot of questions in a short time.',
    limit: 'You have reached the question limit.',
    busy: 'The assistant is busy at the moment.',
    too_long: 'This question is too long. Please shorten it.',
    challenge_required: 'We could not verify your browser.',
    unauthorized: 'This conversation has been closed.',
    other: 'Something went wrong on our side. Please try again in a moment.',
  },
};

type Strings = typeof en;

const zh: Strings = {
  open: '提问',
  panel: '问答',
  close: '关闭',
  menu: '更多',
  small: '小窗口',
  wide: '大窗口',
  side: '侧边栏',
  greeting: '想了解什么？',
  intro: '回答来自本站内容，并附上出处。',
  aboutPage: '关于这一页',
  popular: '大家常问',
  onPage: '正在看',
  signedIn: '已登录',
  signedInAs: (name) => `以 ${name} 的身份登录`,
  placeholder: '问问这一页，或整个网站',
  placeholderAny: '输入你的问题',
  placeholderQuote: '关于这段内容，想问什么？',
  send: '发送',
  stop: '停止',
  searching: '正在查找本站内容',
  verifying: '正在验证浏览器',
  sources: '出处',
  thisPage: '本页',
  moreSources: (n) => `另有 ${n} 条`,
  goToPassage: '在本页查看',
  openPage: '打开页面',
  openOriginal: '打开原文',
  linkCopied: '链接已复制，请粘贴到浏览器打开',
  source: (n) => `出处 ${n}`,
  copy: '复制回答',
  copied: '已复制',
  copyCode: '复制',
  good: '有帮助',
  bad: '没帮助',
  why: '哪里不对？',
  reasons: ['内容有误', '没有回答我的问题', '信息过时'],
  reasonOther: '补充说明（选填）',
  thanks: '谢谢，我们会据此改进回答。',
  notSaved: '反馈没有保存，请再试一次。',
  stopped: '已停止',
  retry: '重试',
  latest: '回到最新',
  notFound: '没找到想要的答案？',
  leaveMessage: '给我们留言',
  contactUs: '联系我们',
  contactIntro: '请留下联系方式，方便我们回复。',
  name: '称呼',
  optional: '选填',
  contact: '邮箱、手机或微信',
  message: '留言内容',
  submit: '提交留言',
  lead: '想要报价或细聊？留个联系方式，我们来找你。',
  leadUse: '只用来答复这次咨询。',
  leadInvalid: '这看起来不像手机号、微信号或邮箱，请检查一下。',
  leadDone: (contact) => `收到了，我们会通过 ${contact} 联系你。`,
  contactDone: '留言已收到',
  contactDoneText: '我们会尽快回复你。',
  backToChat: '返回对话',
  required: '请填写这一项。',
  newChat: '新对话',
  newChatConfirm: '开始新对话？',
  newChatText: '当前对话会结束并删除，服务器上的记录也会一并删除。',
  cancel: '取消',
  delete: '删除并重新开始',
  notice: '内容由 AI 生成，可能有误',
  noSecrets: '请勿填写密码、证件号',
  byAi: '（内容由 AI 生成）',
  selectionAsk: '问问这段',
  remove: '移除引用',
  dismiss: '不再提示',
  you: '你',
  answer: '回答',
  askButton: '提问',
  wait: (time) => `${time}后可以继续提问。`,
  seconds: (n) => `${n} 秒`,
  minutes: (n) => `${n} 分钟`,
  talk: '转人工',
  nobody: '现在没有客服在线。请留下联系方式，方便我们回复。',
  connecting: '正在为你转接',
  ahead: (n) => `，前面还有 ${n} 位`,
  reconnecting: '网络中断，正在重新连接',
  serving: '正在为你服务',
  end: '结束人工对话',
  typing: '正在输入…',
  placeholderHuman: '输入消息',
  notSent: '还没发出去',
  unread: '有新消息',
  notices: {
    'human.waiting': () => '已通知客服，你可以先把问题写下来',
    'human.joined': (name) => `${name} 已加入对话`,
    'human.left': () => '人工对话已结束，接下来由助手回答',
    'human.missed': () => zh.nobody,
  },
  errors: {
    network: '网络中断了，你的问题还在。',
    rate_limited: '提问有点频繁。',
    limit: '你的提问次数已到上限。',
    busy: '现在提问的人较多。',
    too_long: '问题太长了，请缩短后再发。',
    challenge_required: '浏览器验证没有通过。',
    unauthorized: '这个对话已被关闭。',
    other: '我们这边出了点问题，请稍后重试。',
  },
};

const STRINGS = { en, zh };

/** Current strings. Switched once the site's language setting is known. */
export let t: Strings = en;
export let lang: Lang = 'en';

export function setLang(next: Lang): void {
  lang = next;
  t = STRINGS[next];
}

export function detectLang(preferred: string | undefined): Lang {
  const value = preferred || document.documentElement.lang || navigator.language || '';
  return /^zh/i.test(value) ? 'zh' : 'en';
}

export function errorText(code: ErrorCode | 'network', retryAt?: number): string {
  if (code === 'rate_limited' && retryAt && retryAt - Date.now() > 10 * 60_000) return t.errors.limit;
  return (t.errors as Record<string, string>)[code] ?? t.errors.other;
}

/** Words for a notice. Empty for one that this version does not know. */
export function noticeText(message: ChatMessage): string {
  return t.notices[message.text as NoticeCode]?.(message.author ?? '') ?? '';
}

/** The state of a conversation with a person in one line, after the name of that person if there is one. */
export function stateText(state: HumanState | null): string {
  if (state?.stage === 'active') return t.serving;
  const ahead = (state?.position ?? 1) - 1;
  return t.connecting + (ahead > 0 ? t.ahead(ahead) : '');
}

export function duration(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  return s < 90 ? t.seconds(s) : t.minutes(Math.ceil(s / 60));
}
