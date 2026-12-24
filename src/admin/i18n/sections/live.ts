import type { NoticeCode } from '../../../shared/api.ts';

/** What happened in a conversation. `who` is empty when it is not known. */
type Notices = Record<NoticeCode, (who: string) => string>;

/** Texts of one part of the console. Both languages have the same shape. */
export const liveZh = {
  on: '接待中',
  off: '休息',
  introOn: '后台开着时，访客可以找你对话。你在哪个页面都会收到提醒。',
  introOff: '现在访客找不到你。切换到“接待中”后，后台开着时访客就可以找你对话。',
  noAlerts: '浏览器不能弹出通知，切到别的窗口时请留意提示音和标签页标题。',
  askAlerts: '还没有允许浏览器通知，切到别的窗口时可能会错过访客。',
  allowAlerts: '允许通知',
  mute: '关闭提示音',
  unmute: '打开提示音',
  lost: '连接断开了，正在重新连接。恢复之前访客找不到你。',
  closed: '所有网站都关闭了人工对话，访客看不到这个入口。',
  openSettings: '去“设置”里打开',

  alertWaiting: '有访客在等',
  alertMessage: '访客发来新消息',
  alertLead: '有新线索',
  alertContact: '有新留言',
  look: '去看看',

  idleTitle: '你在休息',
  idleBody: '助手答不上，或访客想找真人时，由你接着聊。',
  start: '开始接待',
  emptyTitle: '现在没有访客在等',
  emptyBody: '有访客找你时会响一声，并显示在这里。你可以先去忙别的，不用守着这个页面。',
  pick: '从左侧选择一位访客',

  waiting: '等待中',
  mine: '我的对话',
  others: '同事的对话',
  /** Names of the others who are available. */
  colleagues: (names: string[]) => `同事在接待：${names.join('、')}`,
  duration: (minutes: number, seconds: number) => (minutes ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`),
  waited: (time: string) => `已等 ${time}`,
  unread: (n: number) => `${n} 条未读`,
  with: (name: string) => `${name} 接待`,
  typing: '正在输入…',

  onPage: '正在看',
  noPage: '访客',
  langs: { zh: '说中文', en: '说英文' },
  startedAt: (time: string) => `${time} 开始`,
  newMessages: '有新消息',

  take: '接待',
  takeFrom: '由我接手',
  taken: '已经有同事接待了',
  waitingNote: (time: string) => `访客等了 ${time}。接待后由你回答，助手不再插话。`,
  otherNote: (name: string) => `${name} 正在接待这位访客。`,
  takenOver: (name: string) => `${name} 接手了这位访客。`,
  releasedNote: '已结束接待，之后由助手回答。',
  leftNote: '这次接待已经结束，之后由助手回答。',
  assistantNote: '现在由助手回答。需要时你可以接过来，访客会马上看到你。',
  overNote: '这段对话已经结束。',
  kept: '没发出去的内容还留着。',
  again: '重新接待',
  release: '结束接待',
  releaseHint: '交回给助手，之后由 AI 回答',

  write: '输入回复',
  send: '发送',
  sendHint: 'Enter 发送，Shift + Enter 换行',
  sending: '正在发送',
  notSent: '没有发出去',
  draft: 'AI 拟稿',
  drafting: '正在拟稿',
  draftCheck: '拟稿依据，发送前请核对',
  draftNoSource: '这份拟稿没有找到依据，请仔细核对。',
  draftNearest: '知识库里没有现成的答案，下面是最接近的内容',
  draftNone: '知识库里没有相关内容，拟不出来',
  draftUndo: '撤销拟稿',

  notices: {
    'human.waiting': () => '访客想和真人对话',
    'human.joined': (who) => `${who || '同事'} 开始接待`,
    'human.left': () => '人工接待结束，之后由助手回答',
    'human.missed': () => '当时没有人接待，已请访客留言',
  } as Notices,

  /** In the list of conversations and in a transcript. */
  staff: (names: string[]) => `${names.join('、')} 接待过`,
  stepIn: '由我接待',
  stepInHint: '这位访客刚刚还在。接待后由你回答，助手不再插话。',
  mineNote: '你正在接待这位访客。',
  waitingHere: '这位访客在等人接待。',
  openLive: '打开接待页',
};

export const liveEn: typeof liveZh = {
  on: 'Available',
  off: 'Away',
  introOn: 'While the console is open, visitors can ask for you. You are alerted on every page.',
  introOff:
    'Visitors cannot reach you now. Once you switch to Available, they can ask for you while the console is open.',
  noAlerts:
    'The browser cannot show notifications. In other windows, rely on the sound and the title of this tab.',
  askAlerts:
    'Browser notifications are not allowed yet. You may miss visitors while you are in another window.',
  allowAlerts: 'Allow notifications',
  mute: 'Turn sound off',
  unmute: 'Turn sound on',
  lost: 'The connection is lost. Reconnecting. Until then visitors cannot reach you.',
  closed: 'Talking to a person is switched off for all websites, so visitors do not see it.',
  openSettings: 'Switch it on in “Settings”',

  alertWaiting: 'A visitor is waiting',
  alertMessage: 'New message from a visitor',
  alertLead: 'New lead',
  alertContact: 'A visitor left a message',
  look: 'Open',

  idleTitle: 'You are away',
  idleBody: 'You take over when the assistant has no answer or a visitor wants a person.',
  start: 'Switch to Available',
  emptyTitle: 'Nobody is waiting',
  emptyBody:
    'When a visitor asks for you, you hear a sound and see them here. You do not have to stay on this page.',
  pick: 'Choose a visitor on the left',

  waiting: 'Waiting',
  mine: 'Mine',
  others: 'With colleagues',
  colleagues: (names) => `Also available: ${names.join(', ')}`,
  duration: (minutes, seconds) => (minutes ? `${minutes} min ${seconds} s` : `${seconds} s`),
  waited: (time) => `waiting ${time}`,
  unread: (n) => `${n} unread`,
  with: (name) => `with ${name}`,
  typing: 'Typing…',

  onPage: 'Looking at',
  noPage: 'Visitor',
  langs: { zh: 'Chinese', en: 'English' },
  startedAt: (time) => `started ${time}`,
  newMessages: 'New messages',

  take: 'Take over',
  takeFrom: 'Take over from them',
  taken: 'A colleague has already taken over',
  waitingNote: (time) =>
    `The visitor has waited ${time}. Once you take over, you answer and the assistant stays quiet.`,
  otherNote: (name) => `${name} is talking to this visitor.`,
  takenOver: (name) => `${name} has taken over this visitor.`,
  releasedNote: 'You have ended the conversation. The assistant answers from now on.',
  leftNote: 'The conversation has ended. The assistant answers from now on.',
  assistantNote:
    'The assistant is answering. You can take over when needed, and the visitor sees you at once.',
  overNote: 'This conversation is over.',
  kept: 'What you did not send is still here.',
  again: 'Take over again',
  release: 'End',
  releaseHint: 'Back to the assistant, which answers from now on',

  write: 'Write a reply',
  send: 'Send',
  sendHint: 'Enter to send, Shift + Enter for a new line',
  sending: 'Sending',
  notSent: 'Not sent',
  draft: 'Draft with AI',
  drafting: 'Drafting',
  draftCheck: 'What the draft is based on. Check before you send.',
  draftNoSource: 'Nothing was found to support this draft. Check it carefully.',
  draftNearest: 'The knowledge base has no answer. These passages come closest.',
  draftNone: 'The knowledge base has nothing on this, so there is no draft',
  draftUndo: 'Undo draft',

  notices: {
    'human.waiting': () => 'The visitor asked for a person',
    'human.joined': (who) => `${who || 'A colleague'} joined`,
    'human.left': () => 'Back with the assistant',
    'human.missed': () => 'Nobody was free. The visitor was asked to leave a message',
  },

  staff: (names) => `with ${names.join(', ')}`,
  stepIn: 'Take over',
  stepInHint:
    'The visitor was active a moment ago. Once you take over, you answer and the assistant stays quiet.',
  mineNote: 'You are talking to this visitor.',
  waitingHere: 'This visitor is waiting for a person.',
  openLive: 'Open in Live support',
};
