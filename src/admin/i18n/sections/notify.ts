/** Texts of one part of the console. Both languages have the same shape. */
export const notifyZh = {
  title: '通知',
  weekly: '每周发一份小结',
  weeklyHint: (time: string) =>
    `每${time} 左右发到上面的地址：访客问了多少，助手答上了多少，来了几条线索，没答上的是什么。一周没有提问也没有线索就不发。`,
  test: '现在发一份看看',
  saveFirst: '地址改过了，先保存再试。',
  sent: '已经送到。去群里看一眼。',
  refused: '对方收到了，但没有接受。请检查地址是否完整，群机器人的安全设置里有没有填网站名称作为关键词。',
  unreachable: '连不上这个地址。请检查地址，以及服务器能不能访问外网。',
  busy: '一分钟内发得太多了，过一会儿再试。',
  detail: (text: string) => `对方的说明：${text}`,
  /** On pages that are still empty. */
  offer: '新线索和新留言还可以发到你的群里。',
  offerAction: '设置通知',
};

export const notifyEn: typeof notifyZh = {
  title: 'Notifications',
  weekly: 'Send a summary every week',
  weeklyHint: (time) =>
    `Goes to the address above around ${time}: how many questions visitors asked, how many were answered, how many leads came in and what is still unanswered. Nothing is sent for a week without questions or leads.`,
  test: 'Send one now',
  saveFirst: 'The address has changed. Save it first.',
  sent: 'It has arrived. Have a look at the group chat.',
  refused:
    'The address was reached, but it rejected the message. Check that the address is complete, and that the security settings of the bot list the name of this website as a keyword.',
  unreachable:
    'There is no connection to this address. Check it, and whether the server can reach the internet.',
  busy: 'Too many messages in a minute. Try again in a moment.',
  detail: (text) => `Its reply: ${text}`,
  offer: 'New leads and messages can be posted to your group chat as well.',
  offerAction: 'Set up notifications',
};
