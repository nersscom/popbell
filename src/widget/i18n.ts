import type { ChatMessage, ErrorCode, HumanState, NoticeCode, WidgetTexts } from '../shared/api.ts';

/**
 * Each text in English, then in Chinese. The keys and the names in braces are what interface languages from outside
 * have to follow. In one string, because the bar is a good deal shorter than a list, some hundred times.
 */
export const TEXTS = {
  open: 'Ask a question|提问',
  panel: 'Questions and answers|问答',
  close: 'Close|关闭',
  menu: 'More options|更多',
  small: 'Small window|小窗口',
  wide: 'Large window|大窗口',
  side: 'Sidebar|侧边栏',
  greeting: 'What would you like to know?|想了解什么？',
  intro: 'Answers come from this website, with links to the source.|回答来自本站内容，并附上出处。',
  aboutPage: 'About this page|关于这一页',
  popular: 'Often asked|大家常问',
  onPage: 'Reading|正在看',
  signedIn: 'You are signed in|已登录',
  signedInAs: 'Signed in as {name}|以 {name} 的身份登录',
  placeholder: 'Ask about this page or site|问问这一页，或整个网站',
  placeholderAny: 'Type your question|输入你的问题',
  placeholderQuote: 'What about this passage?|关于这段内容，想问什么？',
  send: 'Send|发送',
  stop: 'Stop|停止',
  'phase.sending': 'Sending your question|正在发送问题',
  'phase.verifying': 'Checking your browser|正在验证浏览器',
  'phase.searching': 'Looking through the site|正在查找本站内容',
  'phase.thinking': 'Thinking about the answer|正在思考怎么回答',
  'phase.preparing': 'Working on the answer|正在准备回答',
  'phase.slow': 'This is taking longer than usual.|这次花的时间比平时长。',
  'phase.long': 'Still working on the answer.|还在准备回答。',
  'phase.stalled': 'The answer is still being written|回答还没写完，正在继续',
  mayStop: 'You can wait, or stop and ask in other words.|你可以再等等，也可以先停止，换个说法再问。',
  mayLeave: 'You can wait, stop, or leave a message.|你可以再等等，也可以先停止，或者给我们留言。',
  sendingMessage: 'Sending your message|正在发送消息',
  sources: 'Sources|出处',
  thisPage: 'this page|本页',
  moreSources: '{n} more|另有 {n} 条',
  goToPassage: 'Show on this page|在本页查看',
  openPage: 'Open page|打开页面',
  openOriginal: 'Open original|打开原文',
  linkCopied: 'Link copied. Paste it into your browser to open it.|链接已复制，请粘贴到浏览器打开',
  source: 'Source {n}|出处 {n}',
  copy: 'Copy answer|复制回答',
  copied: 'Copied|已复制',
  copyCode: 'Copy|复制',
  good: 'Helpful|有帮助',
  bad: 'Not helpful|没帮助',
  why: 'What went wrong?|哪里不对？',
  'reason.1': 'Incorrect|内容有误',
  'reason.2': 'Does not answer my question|没有回答我的问题',
  'reason.3': 'Out of date|信息过时',
  reasonOther: 'Tell us more (optional)|补充说明（选填）',
  thanks: 'Thank you. This helps us improve the answers.|谢谢，我们会据此改进回答。',
  notSaved: 'Your feedback was not saved. Please try again.|反馈没有保存，请再试一次。',
  stopped: 'Stopped|已停止',
  retry: 'Try again|重试',
  latest: 'Go to latest|回到最新',
  notFound: 'Not what you were looking for?|没找到想要的答案？',
  leaveMessage: 'Leave a message|给我们留言',
  contactUs: 'Contact us|联系我们',
  contactIntro: 'Leave your email or phone number so that we can reply.|请留下联系方式，方便我们回复。',
  name: 'Name|称呼',
  optional: 'optional|选填',
  contact: 'Email or phone|邮箱、手机或微信',
  message: 'Message|留言内容',
  submit: 'Send message|提交留言',
  lead: 'Want a quote or more details? Leave your email or phone number and we will get in touch.|想要报价或细聊？留个联系方式，我们来找你。',
  leadUse: 'Used only to answer this enquiry.|只用来答复这次咨询。',
  leadInvalid:
    'This does not look like an email address or a phone number.|这看起来不像手机号、微信号或邮箱，请检查一下。',
  leadDone: 'Got it. We will reach you at {contact}.|收到了，我们会通过 {contact} 联系你。',
  contactDone: 'Message sent|留言已收到',
  contactDoneText: 'We will get back to you soon.|我们会尽快回复你。',
  backToChat: 'Back to the conversation|返回对话',
  required: 'Please fill in this field.|请填写这一项。',
  newChat: 'New conversation|新对话',
  newChatConfirm: 'Start over?|开始新对话？',
  newChatText:
    'This ends the current conversation and deletes it, also on the server.|当前对话会结束并删除，服务器上的记录也会一并删除。',
  cancel: 'Cancel|取消',
  delete: 'Delete and start over|删除并重新开始',
  notice: 'Written by AI, can be wrong|内容由 AI 生成，可能有误',
  noticeTranslated:
    'Written by AI and translated automatically. It can be wrong.|内容由 AI 生成并自动翻译，可能有误',
  translated: 'Translated automatically|自动翻译',
  showOriginal: 'Show original|查看原文',
  showTranslation: 'Show translation|查看译文',
  untranslated: 'This could not be translated, so it is shown in the original.|这段没能翻译，先显示原文。',
  language: 'Language|语言',
  noSecrets: 'Do not enter passwords|请勿填写密码、证件号',
  byAi: '(Written by AI)|（内容由 AI 生成）',
  selectionAsk: 'Ask about this|问问这段',
  remove: 'Remove quote|移除引用',
  dismiss: 'Dismiss|不再提示',
  you: 'You|你',
  answer: 'Answer|回答',
  askButton: 'Ask|提问',
  wait: 'You can ask again in {time}.|{time}后可以继续提问。',
  seconds: '{n} s|{n} 秒',
  minutes: '{n} min|{n} 分钟',
  talk: 'Talk to a person|转人工',
  nobody:
    'Nobody is available right now. Leave your email or phone number so that we can reply.|现在没有客服在线。请留下联系方式，方便我们回复。',
  connecting: 'Connecting you to a person|正在为你转接',
  ahead: ', {n} ahead of you|，前面还有 {n} 位',
  reconnecting: 'Connection lost, trying again|网络中断，正在重新连接',
  serving: 'is talking with you|正在为你服务',
  end: 'End conversation|结束人工对话',
  typing: 'is typing|正在输入',
  placeholderHuman: 'Write a message|输入消息',
  notSent: 'Not sent yet|还没发出去',
  unread: 'New message|有新消息',
  'human.waiting':
    'The team has been notified. You can type your question while you wait.|已通知客服，你可以先把问题写下来',
  'human.joined': '{name} joined the conversation|{name} 已加入对话',
  'human.left': 'Conversation ended. The assistant answers from here.|人工对话已结束，接下来由助手回答',
  'error.network': 'The connection was lost. Your question is still here.|网络中断了，你的问题还在。',
  'error.rate_limited': 'That was a lot of questions in a short time.|提问有点频繁。',
  'error.limit': 'You have reached the question limit.|你的提问次数已到上限。',
  'error.busy': 'The assistant is busy at the moment.|现在提问的人较多。',
  'error.too_long': 'This question is too long. Please shorten it.|问题太长了，请缩短后再发。',
  'error.challenge_required': 'We could not verify your browser.|浏览器验证没有通过。',
  'error.unauthorized': 'This conversation has been closed.|这个对话已被关闭。',
  'error.other':
    'Something went wrong on our side. Please try again in a moment.|我们这边出了点问题，请稍后重试。',
} satisfies Record<string, `${string}|${string}`>;

type Strings = Record<keyof typeof TEXTS, string>;

/** Current strings. There are none before the first setLang(). */
export let t: Strings;
/** The language of the strings, as a code from LANGUAGES. */
export let uiLang: string;

/** `words` are for a language that the widget does not bring along. What is missing in them stays English. */
export function setLang(tag: string, words?: WidgetTexts): void {
  const isZh = !words && /^zh/i.test(tag);
  uiLang = words?.lang ?? (isZh ? 'zh-Hans' : 'en');
  const own = Object.entries(TEXTS).map(([key, both]) => [key, both.split('|')[+isZh]]);
  t = { ...Object.fromEntries(own), ...words?.texts };
}

/** Puts a value into the one place that a text has for it. Only such a text may have plural forms. */
export function fill(text: WidgetTexts['texts'][string], value: string | number): string {
  const form =
    typeof text === 'string'
      ? text
      : (text[new Intl.PluralRules(uiLang).select(value as number)] ?? text.other!);
  return form.replace(/\{\w+\}/, () => String(value));
}

/** Chinese and Japanese put no space between sentences and have a comma of their own. */
export const isDense = () => /^(zh|ja)/.test(uiLang);

const LETTERS: [string, RegExp][] = [
  ['ja', /[\u3040-\u30ff]/g],
  ['ko', /[\uac00-\ud7a3]/g],
  ['zh', /[\u4e00-\u9fff]/g],
];

/** For fonts and screen readers. Where nobody has said it, the letters tell what language this is, as far as they can. */
export const langOf = (text: string, known?: string) =>
  known ??
  // Japanese has short texts without any letters of its own.
  LETTERS.find(
    ([code, letters]) =>
      (text.match(letters) ?? '').length * 8 > text.length && !(code === 'zh' && isDense()),
  )?.[0] ??
  uiLang;

export function errorText(code: ErrorCode | 'network', retryAt?: number): string {
  if (code === 'rate_limited' && retryAt && retryAt - Date.now() > 10 * 60_000) return t['error.limit'];
  return t[`error.${code}` as 'error.other'] ?? t['error.other'];
}

/** Words for a notice. Empty for one that this version does not know. */
export function noticeText(message: ChatMessage): string {
  const code = message.text as NoticeCode;
  return fill(t[code === 'human.missed' ? 'nobody' : code] ?? '', message.author ?? '');
}

/** The state of a conversation with a person in one line, after the name of that person if there is one. */
export function stateText(state: HumanState | null): string {
  if (state?.stage === 'active') return t.serving;
  const ahead = (state?.position ?? 1) - 1;
  return t.connecting + (ahead > 0 ? fill(t.ahead, ahead) : '');
}

export function duration(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  return s < 90 ? fill(t.seconds, s) : fill(t.minutes, Math.ceil(s / 60));
}
