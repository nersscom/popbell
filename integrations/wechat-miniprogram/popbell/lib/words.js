/** `page`: texts that WXML shows as they are. The rest needs a number or a name, or is chosen by code. */

const zh = {
  page: {
    open: '提问',
    close: '关闭',
    menu: '更多',
    resize: '展开或收起',
    back: '返回对话',
    onPage: '正在看',
    aboutPage: '关于这一页',
    popular: '大家常问',
    greeting: '想了解什么？',
    intro: '回答都有依据，点开出处就能看到原文。',
    send: '发送',
    stop: '停止',
    latest: '回到最新',
    notice: '内容由 AI 生成，可能有误',
    sources: '出处',
    copy: '复制回答',
    copyCode: '复制',
    copyLink: '复制链接',
    good: '有帮助',
    bad: '没帮助',
    why: '哪里不对？',
    reasons: ['内容有误', '没有回答我的问题', '信息过时'],
    reasonOther: '其他',
    thanks: '谢谢，我们会据此改进回答。',
    stopped: '已停止',
    retry: '重试',
    talk: '转人工',
    leaveMessage: '给我们留言',
    contactUs: '联系我们',
    newChat: '新对话',
    notSent: '还没发出去',
    contact: '手机、微信或邮箱',
    message: '留言内容',
    name: '称呼（选填）',
    submit: '提交留言',
    leadUse: '只用来答复这次咨询。',
    contactDone: '留言已收到',
    contactDoneText: '我们会尽快回复你。',
  },
  placeholder: '想问什么？',
  placeholderHuman: '输入消息',
  searching: '正在查找资料',
  verifying: '正在做安全验证',
  reading: '正在看',
  comma: '、',
  reasonText: '说说哪里不对',
  notFound: '没找到想要的答案？',
  lead: '想要报价或细聊？留个联系方式，我们来找你。',
  leadInvalid: '这看起来不像手机号、微信号或邮箱，请检查一下。',
  leadDone: (contact) => `收到了，我们会通过 ${contact} 联系你。`,
  contactIntro: '请留下联系方式，方便我们回复。',
  nobody: '现在没有客服在线。请留下联系方式，方便我们回复。',
  required: '请填写联系方式和留言内容。',
  moreSources: (n) => `另有 ${n} 条`,
  connecting: '正在为你转接',
  ahead: (n) => `，前面还有 ${n} 位`,
  serving: '正在为你服务',
  typing: '正在输入…',
  reconnecting: '网络中断，正在重新连接',
  cancel: '取消',
  end: '结束人工对话',
  unread: '有新消息',
  newChatConfirm: '开始新对话？',
  newChatText: '当前对话会结束并删除，服务器上的记录也会一并删除。',
  newChatYes: '重新开始',
  copied: '已复制',
  linkCopied: '链接已复制，可以在浏览器里打开',
  notCopied: '没有复制成功，请长按文字复制',
  /** Goes along with a copied answer: the label must not get lost on the way. */
  copiedNotice: '（内容由 AI 生成）',
  wait: (seconds) => `${seconds < 90 ? `${seconds} 秒` : `${Math.ceil(seconds / 60)} 分钟`}后可以继续提问。`,
  oldTitle: '请更新微信',
  oldText: '当前微信版本较旧，打不开助手。更新微信后再试一次。',
  notices: {
    'human.waiting': () => '你请求了人工服务，可以先写下问题',
    'human.joined': (name) => `${name} 已加入对话`,
    'human.left': () => '人工对话已结束，接下来由助手回答',
    'human.missed': () => zh.nobody,
  },
  errors: {
    network: '网络中断了，你的问题还在。',
    rate_limited: '提问有点频繁。',
    limit: '当前的提问次数已用完。',
    busy: '现在提问的人较多。',
    too_long: '问题太长了，请缩短后再发。',
    challenge_required: '安全验证没有通过。',
    unauthorized: '这个对话已被关闭。',
    other: '我们这边出了点问题，请稍后重试。',
  },
  start: {
    network: '没有连上助手，请检查网络后重试。',
    other: '助手暂时不能用，请稍后重试。',
  },
};

const en = {
  page: {
    open: 'Ask a question',
    close: 'Close',
    menu: 'More options',
    resize: 'Larger or smaller',
    back: 'Back to the conversation',
    onPage: 'Reading',
    aboutPage: 'About this page',
    popular: 'Often asked',
    greeting: 'What would you like to know?',
    intro: 'Tap a source under an answer to read the original text.',
    send: 'Send',
    stop: 'Stop',
    latest: 'Go to latest',
    notice: 'Written by AI, can be wrong',
    sources: 'Sources',
    copy: 'Copy answer',
    copyCode: 'Copy',
    copyLink: 'Copy link',
    good: 'Helpful',
    bad: 'Not helpful',
    why: 'What went wrong?',
    reasons: ['Incorrect', 'Does not answer my question', 'Out of date'],
    reasonOther: 'Something else',
    thanks: 'Thank you. This helps us improve the answers.',
    stopped: 'Stopped',
    retry: 'Try again',
    talk: 'Talk to a person',
    leaveMessage: 'Leave a message',
    contactUs: 'Contact us',
    newChat: 'New conversation',
    notSent: 'Not sent yet',
    contact: 'Phone, WeChat or email',
    message: 'Message',
    name: 'Name (optional)',
    submit: 'Send message',
    leadUse: 'Used only to answer this enquiry.',
    contactDone: 'Message sent',
    contactDoneText: 'We will get back to you soon.',
  },
  placeholder: 'What would you like to ask?',
  placeholderHuman: 'Write a message',
  searching: 'Looking for the answer',
  verifying: 'Running a security check',
  reading: 'Reading',
  comma: ', ',
  reasonText: 'Tell us what went wrong',
  notFound: 'Not what you were looking for?',
  lead: 'Want a quote or more details? Leave a way to reach you, and we will get in touch.',
  leadInvalid: 'This does not look like a phone number, a WeChat ID or an email address.',
  leadDone: (contact) => `Got it. We will reach you at ${contact}.`,
  contactIntro: 'Leave a way to reach you, so we can reply.',
  nobody: 'Nobody is available right now. Leave a way to reach you, so we can reply.',
  required: 'Please fill in how to reach you and your message.',
  moreSources: (n) => `${n} more`,
  connecting: 'Connecting you to a person',
  ahead: (n) => `, ${n} ahead of you`,
  serving: 'is talking with you',
  typing: 'is typing…',
  reconnecting: 'Connection lost, trying again',
  cancel: 'Cancel',
  end: 'End conversation',
  unread: 'New message',
  newChatConfirm: 'Start over?',
  newChatText: 'This ends the current conversation and deletes it, also on the server.',
  newChatYes: 'Start over',
  copied: 'Copied',
  linkCopied: 'Link copied. Open it in a browser.',
  notCopied: 'Could not copy. Press and hold the text instead.',
  copiedNotice: ' (Written by AI)',
  wait: (seconds) =>
    `You can ask again in ${seconds < 90 ? `${seconds} s` : `${Math.ceil(seconds / 60)} min`}.`,
  oldTitle: 'Please update WeChat',
  oldText: 'This version of WeChat is too old for the assistant. Update it and try again.',
  notices: {
    'human.waiting': () => 'You asked for a person. You can already write.',
    'human.joined': (name) => `${name} joined the conversation`,
    'human.left': () => 'Conversation ended. The assistant answers from here.',
    'human.missed': () => en.nobody,
  },
  errors: {
    network: 'The connection was lost. Your question is still here.',
    rate_limited: 'That was a lot of questions in a short time.',
    limit: 'The question limit for now has been reached.',
    busy: 'The assistant is busy at the moment.',
    too_long: 'This question is too long. Please shorten it.',
    challenge_required: 'The security check did not succeed.',
    unauthorized: 'This conversation has been closed.',
    other: 'Something went wrong on our side. Please try again in a moment.',
  },
  start: {
    network: 'The assistant could not be reached. Check your connection and try again.',
    other: 'The assistant is not available right now. Please try again later.',
  },
};

const wordsFor = (lang) => (lang === 'zh' ? zh : en);

function errorText(t, { code, retryAt }) {
  if (code === 'rate_limited' && retryAt && retryAt - Date.now() > 10 * 60000) return t.errors.limit;
  return t.errors[code] || t.errors.other;
}

/** Empty for a notice that this version does not know. */
function noticeText(t, turn) {
  const words = t.notices[turn.text];
  return words ? words(turn.author || '') : '';
}

/**
 * For whoever builds the mini program, about the mistakes that are made when setting it up. `where` holds the server,
 * the site id and the AppID.
 */
function setupHint(lang, code, where) {
  const { server, site, appId } = where;
  const hints = {
    domain: [
      `微信不允许这个小程序访问 ${server}。请登录微信公众平台，在“开发管理 → 开发设置 → 服务器域名”里，把它加到“request 合法域名”。在开发者工具里调试时，也可以在“详情 → 本地设置”里勾选“不校验合法域名”。`,
      `WeChat does not let this mini program call ${server}. In the WeChat console, add it to the "request" domains under Development settings. While testing in the developer tools, you can turn off the domain check under Details, Local settings.`,
    ],
    origin_not_allowed: [
      `服务器还没有允许这个小程序。请在 Popbell 后台的“接入 › 微信小程序”里，加上 AppID ${appId}。`,
      `The server does not allow this mini program yet. Add the AppID ${appId} under "Channels, WeChat mini program" in the Popbell console.`,
    ],
    unknown_site: [
      `服务器上没有站点“${site}”。请从 Popbell 后台复制站点 ID，填到 site 属性里。`,
      `There is no site "${site}" on the server. Copy the site ID from the Popbell console into the attribute "site".`,
    ],
    missing: [
      '缺少 server 或 site 属性。server 填 Popbell 的地址，例如 https://popbell.example.com，site 填后台给出的站点 ID。',
      'The attribute "server" or "site" is missing. "server" is the address of your Popbell, such as https://popbell.example.com, and "site" the site ID from its console.',
    ],
    library: [
      '基础库版本低于 2.26.1，助手不能完整显示。请在微信公众平台“设置 → 基本设置”里，把基础库最低版本设为 2.26.1。',
      'The base library is older than 2.26.1, so the assistant is not shown properly. Set the minimum version to 2.26.1 in the WeChat console.',
    ],
    clipboard: [
      '复制没有成功。请在微信公众平台的“用户隐私保护指引”里声明使用剪切板。',
      'Copying did not work. Declare the use of the clipboard in the privacy guide of the mini program in the WeChat console.',
    ],
  };
  const hint = hints[code];
  return hint ? hint[lang === 'zh' ? 0 : 1] : '';
}

module.exports = { wordsFor, errorText, noticeText, setupHint };
