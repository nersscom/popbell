/** Texts beside the small drawings of the console. Both languages have the same shape. */
export const schemaZh = {
  prep: {
    label: '备课做了什么',
    /** After the number. */
    read: (_n: string) => '篇内容已读',
    found: (_n: string) => '个可能被问到的问题',
    answered: (_n: string) => '个已按原文写好答案',
    needs: (_n: string) => '个等你定',
  },
  handoff: {
    title: '访客怎么找到你',
    steps: [
      ['访客点“转人工”', '你接待时打开的网页，助手菜单里有这个按钮；助手答不上时，答案下面也会出现。'],
      ['你听到提示音', '对话出现在“等待中”，能看到访客正在看的页面和已经说过的话。'],
      ['你点“接待”后回答', '访客看到你的名字。在你结束接待前，助手不再插话。'],
    ],
  },
  lead: {
    title: '访客看到的样子',
    /** As in the assistant itself. */
    field: '邮箱、手机或微信',
    send: '发送',
    body: '助手先回答问题，再在答案下面放这个输入框，一个对话里只主动问一次。',
    rate: (left: string, asked: string) => `${asked} 位问过的访客里，${left} 位留了联系方式`,
  },
  channels: {
    installed: '装好以后',
    web: '每个页面角落都有一个入口按钮，点开即可提问。用侧边栏时网页会自动收窄让位，答案标黄的原文不会被挡住。',
    page: '链接和二维码打开同一个独立问答页，页面上只有对话窗口。',
    app: '聊天页占 App 的一个界面。关闭、打开链接和未读数由 App 来处理。',
    wechat: '助手是小程序页面的一部分，访客不用离开微信。',
    users: '登录的访客在手机和电脑上看到同一个对话，后台显示是谁在问。',
    server: '访客浏览器只和这台服务器通信；只有知识库里没有现成答案时，服务器才会调用大模型。',
    parts: [
      ['访客浏览器', '网页与客服窗口'],
      ['这台服务器', '内容、答案、对话'],
      ['大模型', '你接入的大模型'],
    ],
  },
};

export const schemaEn: typeof schemaZh = {
  prep: {
    label: 'What Prep did',
    read: (n) => (n === '1' ? 'document read' : 'documents read'),
    found: (n) => (n === '1' ? 'question visitors may ask' : 'questions visitors may ask'),
    answered: () => 'answered from your text',
    needs: (n) => (n === '1' ? 'needs you' : 'need you'),
  },
  handoff: {
    title: 'How a visitor reaches you',
    steps: [
      [
        'The visitor asks for a person',
        'On pages opened while you are available, the button is in the assistant’s menu. It is also below an answer when the assistant has none.',
      ],
      [
        'You hear a sound',
        'The conversation appears under “Waiting”, showing the page the visitor is viewing and the chat so far.',
      ],
      [
        'You take over and answer',
        'The visitor sees your name. The assistant stays quiet until you end the conversation.',
      ],
    ],
  },
  lead: {
    title: 'What visitors see',
    field: 'Email or phone',
    send: 'Send',
    body: 'The assistant answers the question first. The input appears below the answer, once per conversation.',
    rate: (left, asked) => `${left} of the ${asked} who asked left contact details`,
  },
  channels: {
    installed: 'Once installed',
    web: 'A corner button on every page opens the chat. In sidebar mode, the page narrows beside it so the highlighted source sentence stays in view.',
    page: 'The link and QR code open the same standalone chat page, with nothing else on screen.',
    app: 'The chat page fills a screen of your app. Closing it, opening links and the unread count are handled by the app.',
    wechat: 'The chat embeds directly inside your mini program page, so visitors never leave WeChat.',
    users:
      'Signed-in visitors see the same conversation across phone and desktop, and the console shows who is asking.',
    server:
      'Visitors’ browsers talk only to this server, which calls the AI model only when no prepared answer matches.',
    parts: [
      ['Visitor’s browser', 'your page with the assistant'],
      ['This server', 'content, answers, conversations'],
      ['AI model', 'the one you set up'],
    ],
  },
};
