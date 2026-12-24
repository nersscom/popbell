import type { InstallCheck } from '../../../shared/api.ts';

/** Texts of one part of the console. Both languages have the same shape. */
export const channelsZh = {
  places: {
    web: '网站',
    page: '链接和二维码',
    app: 'App',
    wechat: '微信小程序',
    users: '已登录的访客',
    server: '服务器',
  },
  notSeen: '还没有打开过',
  seen: (when: string) => `${when}用过`,
  off: '没有开启',
  optional: '可选',
  owners: '部署检查',

  web: {
    title: '把助手放到网站上',
    body: '网页里加一行代码，全站都能用。访客换页面时，对话不会断。',
    how: '网站是怎么做的',
    ways: { html: '自己的网页', wordpress: 'WordPress', gtm: '标签管理工具' },
    steps: {
      html: '把这一行放在 </body> 之前。所有页面共用一个模板时，放进模板一次就够。用 Vue 或 React 做的网站放进 index.html。',
      wordpress:
        '在后台打开“外观 › 主题文件编辑器”，选择 footer.php，把这一行放在 </body> 之前，再更新文件。主题里没有 footer.php，或者不想在主题更新后重新贴，就装一个插入页眉页脚代码的插件（例如 WPCode），粘贴到它的页脚框里。',
      gtm: '在 Google Tag Manager 等工具里新建一个“自定义 HTML”代码，粘贴下面的内容，触发条件选“所有网页”，然后发布。这类工具会去掉代码里的站点编号，所以写法和上面不同。',
    },
    colleague: '复制给同事',
    colleagueText: (site: string, code: string) =>
      `请把下面的代码放到“${site}”每个页面的 </body> 之前，页面右下角就会出现问答助手：\n\n${code}`,
  },
  check: {
    title: '检查装好没有',
    body: '服务器会打开这个页面，看代码在不在、能不能用。',
    address: '页面网址',
    action: '检查',
    again: '再检查一次',
    results: {
      ok: ['装好了', '代码在页面上，访客现在就能提问。'],
      missing: [
        '页面上没有找到这行代码',
        '确认改动已经发布，并清掉网站的缓存。如果代码是由标签管理工具加上的，服务器看不到它，请直接打开网站看右下角。',
      ],
      later: [
        '代码在页面上，要等脚本来加载',
        '用 Next.js 做的网站，或者装了加速插件、Cookie 提示工具时是这样。服务器不运行脚本，请直接打开网站看右下角。',
      ],
      wrong_site: ['代码属于另一个站点', '把页面上的代码换成上面这一行。'],
      wrong_server: ['代码指向另一台服务器', '把页面上的代码换成上面这一行。'],
      csp: [
        '网站的安全设置拦住了助手',
        '在网站的 Content-Security-Policy 里，把这个地址加进 script-src 和 connect-src：',
      ],
      origin: ['这个网站不在允许的名单里', '加进名单以后，助手才会在那里工作。'],
      unreachable: [
        '打不开这个页面',
        '确认网址能在浏览器里打开。只能在公司内网访问的网站，服务器可能读不到。',
      ],
    } satisfies Record<InstallCheck['result'], [string, string]>,
    allow: (origin: string) => `允许 ${origin}`,
    allowed: '已加进允许的名单',
    detail: '给技术同事的细节',
  },

  page: {
    title: '用链接或二维码打开助手',
    body: '一个只有问答的页面，不需要网站。可以发到群里、放进公众号菜单，或者印成二维码贴在店里。',
    on: '开启聊天页',
    onHint: '开启后，知道链接的人都能提问。提问次数的限制和网站上一样。',
    link: '链接',
    open: '打开',
    qr: '二维码',
    save: '保存图片',
    frame: '嵌进另一个网页',
    frameHint: '页面里留出一块固定位置给助手时使用。只有允许的网站能嵌入。',
  },

  app: {
    title: '放进你的 App',
    body: '在 App 里用网页视图打开聊天页。关闭按钮、外部链接和未读数由页面发消息告诉 App。下面的例子处理了关闭和链接，未读数按你的界面来显示。',
    needsPage: '先开启聊天页，App 才能打开它。',
    platform: '平台',
    context: '在链接后面加上 title，助手就知道访客正在看哪个界面，例如：',
    contextTitle: '订单详情',
    platforms: {
      ios: 'iOS',
      android: 'Android',
      harmony: '鸿蒙',
      flutter: 'Flutter',
      'react-native': 'React Native',
    },
  },

  wechat: {
    title: '放进微信小程序',
    body: '用组件把助手放进小程序的任何页面，不需要跳转到网页。',
    ids: '小程序的 AppID',
    idInvalid: (id: string) => `“${id}”不是 AppID。它以 wx 开头，后面是 16 位字母和数字。`,
    save: '保存',
    steps: {
      allow: [
        '允许你的小程序',
        'AppID 在微信公众平台的“开发管理”里能找到，以 wx 开头。只有这里列出的小程序能使用助手，每行一个。',
      ],
      domain: [
        '登记服务器域名',
        '在微信公众平台的“开发管理 › 服务器域名”里，把这个地址加进 request 合法域名。它必须是 HTTPS，并且备过案。',
      ],
      copy: ['放进组件', '下载组件，解压后把 popbell 文件夹放到小程序的根目录，和 app.json 在一起。'],
      use: [
        '写进页面',
        '在 app.json 里登记一次，所有页面都能用；再把第二段放到要出现助手的页面，写在 wxml 的最后。page-title 告诉助手访客正在看什么。',
      ],
    } satisfies Record<string, [string, string]>,
    download: '下载组件',
    category:
      '微信审核时，提供 AI 问答的小程序要选“深度合成 › AI 问答”类目，并提交大模型的备案信息或合作协议。个人主体不能选这个类目。',
    verify: '校验文件',
    verifyHint: '微信要求在服务器上放一个校验文件时，把下载到的 txt 文件选到这里就行，不用登录服务器。',
    verifyAdd: '选择文件',
    verifyBad: '只能放微信给的 txt 校验文件。',
  },

  users: {
    title: '让助手认出已登录的访客',
    body: '访客在你的网站或 App 里登录后，换了设备也能接着原来的对话，你在后台能看到是谁在问。不做这一步，助手照样能用。',
    secret: '密钥',
    secretHint: '只放在你自己的服务器上，不要写进网页或 App。拿到它的人可以冒充任何访客。',
    show: '显示',
    hide: '隐藏',
    rotate: '更换密钥',
    rotateTitle: '更换密钥？',
    rotateBody: '旧密钥立刻失效。你的服务器换上新密钥之前，已登录的访客会被当成普通访客。',
    rotated: '密钥已更换',
    sign: '在你的服务器上签名',
    signHint: '每次打开页面时签一个新的，最长有效 24 小时。',
    language: '语言',
    pass: '交给助手',
    passHint: '在网页里执行。访客退出登录时传 null，助手会开始新的对话。',
  },
};

export const channelsEn: typeof channelsZh = {
  places: {
    web: 'Website',
    page: 'Link and QR code',
    app: 'App',
    wechat: 'WeChat mini program',
    users: 'Signed-in visitors',
    server: 'Server',
  },
  notSeen: 'Not opened yet',
  seen: (when) => `Used ${when}`,
  off: 'Off',
  optional: 'Optional',
  owners: 'Deployment check',

  web: {
    title: 'Put the assistant on your website',
    body: 'One line of code in the page, and it works on the whole website. The conversation goes on when the visitor changes pages.',
    how: 'How the website is made',
    ways: { html: 'Your own pages', wordpress: 'WordPress', gtm: 'Tag manager' },
    steps: {
      html: 'Put this line before </body>. If all pages share one template, once in the template is enough. For websites made with Vue or React, it goes into index.html.',
      wordpress:
        'Open “Appearance › Theme File Editor”, choose footer.php, put this line before </body>, and update the file. If the theme has no footer.php, or so that a theme update can’t remove the line, use a plugin that inserts header and footer code, such as WPCode, and paste it into the footer field.',
      gtm: 'In Google Tag Manager or a similar tool, create a “Custom HTML” tag, paste the text below, choose “All Pages” as its trigger, and publish. Such tools remove the site number from the usual line, so this one is written differently.',
    },
    colleague: 'Copy for a colleague',
    colleagueText: (site, code) =>
      `Please put this code before </body> on every page of “${site}”. The assistant then appears in the lower right corner:\n\n${code}`,
  },
  check: {
    title: 'Check the installation',
    body: 'The server opens this page and looks whether the code is there and can work.',
    address: 'Address of a page',
    action: 'Check',
    again: 'Check again',
    results: {
      ok: ['It is installed', 'The code is on the page. Visitors can ask questions now.'],
      missing: [
        'The code is not on this page',
        'Make sure the change is published and the website’s cache is cleared. If a tag manager adds the code, the server cannot see it; open the website and look at the lower right corner.',
      ],
      later: [
        'The code is on the page, and another script loads it',
        'That is usual with Next.js, plugins that speed up a website, and cookie consent tools. The server runs no scripts, so open the website and look at the lower right corner.',
      ],
      wrong_site: ['The code belongs to another site', 'Replace the code on the page with the line above.'],
      wrong_server: [
        'The code points to another server',
        'Replace the code on the page with the line above.',
      ],
      csp: [
        'The website’s security settings block the assistant',
        'Add this address to script-src and connect-src in the website’s Content-Security-Policy:',
      ],
      origin: [
        'This website is not on the list of allowed websites',
        'The assistant works there once it is on the list.',
      ],
      unreachable: [
        'This page cannot be opened',
        'Make sure the address opens in a browser. The server may not reach a website that only your company network can open.',
      ],
    },
    allow: (origin) => `Allow ${origin}`,
    allowed: 'Added to the allowed websites',
    detail: 'Details for a developer',
  },

  page: {
    title: 'Open the assistant from a link or QR code',
    body: 'A page with nothing but the assistant. It needs no website: send the link to a group, put it in a menu, or print the QR code for your shop.',
    on: 'Turn on the chat page',
    onHint: 'Everyone who has the link can then ask. The same limits apply as on the website.',
    link: 'Link',
    open: 'Open',
    qr: 'QR code',
    save: 'Save as picture',
    frame: 'Inside another page',
    frameHint: 'For a page that keeps a fixed place for the assistant. Only allowed websites can embed it.',
  },

  app: {
    title: 'Put it in your app',
    body: 'The app opens the chat page in a web view. The page tells the app when to close, which link to open and how many messages are unread. The examples below close it and open links; how to show the unread count is up to your app.',
    needsPage: 'Turn on the chat page first, so that the app can open it.',
    platform: 'Platform',
    context:
      'Add a title to the link, and the assistant knows which screen the visitor is looking at, for example:',
    contextTitle: 'Order details',
    platforms: {
      ios: 'iOS',
      android: 'Android',
      harmony: 'HarmonyOS',
      flutter: 'Flutter',
      'react-native': 'React Native',
    },
  },

  wechat: {
    title: 'Put it in a WeChat mini program',
    body: 'A component puts the assistant on any page of the mini program, without opening a web page.',
    ids: 'AppID of the mini program',
    idInvalid: (id) => `“${id}” is not an AppID. It starts with wx, followed by 16 letters and digits.`,
    save: 'Save',
    steps: {
      allow: [
        'Allow your mini program',
        'You find the AppID in the WeChat admin platform under “Development”. It starts with wx. Only the mini programs listed here can use the assistant, one per line.',
      ],
      domain: [
        'Register the server',
        'In the WeChat admin platform, add this address to the allowed request domains. It must use HTTPS and have an ICP filing.',
      ],
      copy: [
        'Add the component',
        'Download the component, unpack it, and put the folder popbell into the root of the mini program, next to app.json.',
      ],
      use: [
        'Place it on a page',
        'Register the component once in app.json for all pages. Then put the second piece at the end of the wxml of each page that should have the assistant. page-title tells it what the visitor is looking at.',
      ],
    },
    download: 'Download the component',
    category:
      'For review, a mini program with AI answers has to choose the category for AI question answering, listed under deep synthesis, and submit the filing of the AI model or an agreement with its provider. Mini programs registered to an individual cannot choose this category.',
    verify: 'Verification files',
    verifyHint:
      'When WeChat asks you to place a verification file on the server, choose the txt file here. You do not have to sign in to the server.',
    verifyAdd: 'Choose a file',
    verifyBad: 'Only the txt verification file from WeChat can be placed here.',
  },

  users: {
    title: 'Let the assistant know who is signed in',
    body: 'When a visitor signs in on your website or in your app, the conversation follows them to other devices, and you see who is asking. The assistant works without this step as well.',
    secret: 'Secret',
    secretHint:
      'Keep it on your own server, never in a web page or an app. Whoever has it can pretend to be any visitor.',
    show: 'Show',
    hide: 'Hide',
    rotate: 'Replace the secret',
    rotateTitle: 'Replace the secret?',
    rotateBody:
      'The old secret stops working at once. Until your server uses the new one, signed-in visitors are treated like everybody else.',
    rotated: 'The secret was replaced',
    sign: 'Sign on your server',
    signHint: 'Sign a new one each time a page opens. It is valid for 24 hours at most.',
    language: 'Language',
    pass: 'Hand it to the assistant',
    passHint:
      'Run this in the page. When the visitor signs out, pass null, and the assistant starts a new conversation.',
  },
};
