# 微信小程序里的助手

[English](README.md) | 中文

把一个文件夹放进小程序，写一行标签，页面右下角就有了和网站上一样的助手：逐字出现的回答，能展开原文的出处，转人工，留言。对话在所有页面之间共用，关掉小程序再打开还在。

组件是普通的 JS、WXML 和 WXSS，没有依赖，不用编译。基础库最低 2.26.1。

## 三步装好

**1. 把 `popbell` 文件夹复制到小程序的根目录**，和 `app.json` 放在一起。

**2. 在 `app.json` 里登记组件**，之后每个页面都能用：

```json
"usingComponents": {
  "popbell": "/popbell/index"
}
```

**3. 在要出现助手的页面写一行**，放在 WXML 的最后：

```xml
<popbell server="https://popbell.example.com" site="site_xxx" page-title="{{title}}" />
```

`server` 是你的 Popbell 地址，`site` 是后台给出的站点 ID。`page-title` 告诉助手访客正在看什么，例如商品名。

还有两处要放行，否则小程序连不上服务器：

- 在 Popbell 后台的“接入 › 微信小程序”里，填上小程序的 AppID。
- 在[微信公众平台](https://mp.weixin.qq.com/)的“开发管理 → 开发设置 → 服务器域名”里，把 `https://popbell.example.com` 加到“request 合法域名”。域名要有 HTTPS 和 ICP 备案，不能是 IP。

漏了哪一处，组件会在开发版和体验版里写明原因；正式版里只是不显示按钮，访客看不到报错。

### 用 npm 管理依赖的项目

在这个文件夹里运行 `npm pack`，把得到的 `.tgz` 装进小程序：`npm install ./popbell-miniprogram-0.7.0.tgz`。然后在开发者工具里点“工具 → 构建 npm”，第二步的路径改写成 `"popbell-miniprogram"`。

### uni-app 和 Taro

- uni-app：把 `popbell` 放进 `wxcomponents/`，在 `pages.json` 里那一页的 `style` 或 `globalStyle` 下写 `"usingComponents": { "popbell": "/wxcomponents/popbell/index" }`。只在编译到微信小程序时有效。
- Taro：在页面的 `index.config.js` 里用相对路径写 `usingComponents`。

## 先看看示例

用微信开发者工具打开这个文件夹（`integrations/wechat-miniprogram`），就是一个两页的小程序，用的是虚构的商店“咕噜焙”。先在电脑上运行 `npm run demo`，再把 AppID 换成你自己的，或在[测试号页面](https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login)申请一个，并填到后台“咕噜焙”网站的“接入 › 微信小程序”里。游客模式没有 AppID，服务器不会放行。

## 属性

除了前两个，都可以不写；不写时用后台里网站的设置。

| 属性 | 说明 |
|---|---|
| `server` | Popbell 的地址，必填 |
| `site` | 站点 ID，必填 |
| `page-title` | 访客正在看的页面或商品，会显示在面板顶部 |
| `page-url` | 同一内容在网站上的网址。写了以后，会推荐那个网页的问题 |
| `vars` | 这一页的事实，例如 `{ 型号: 'G2' }`，助手回答时会参考。最多 20 项，不要放隐私 |
| `identity` | 已登录访客的签名，见[已登录的访客](../../docs/INTEGRATE.zh.md#让助手认出已登录的访客) |
| `launcher` | 按钮样式：`bubble` 圆形，`bar` 输入条，`none` 不显示，由你自己的按钮打开 |
| `label` | 输入条上的文字 |
| `position` | `right` 或 `left` |
| `bottom` | 按钮离页面底部多少像素，默认 24。页面底部有购买栏时调大 |
| `accent` | 强调色，例如 `#c2410c` |
| `theme` | `auto`、`light`、`dark`。`auto` 跟随系统，但只有 `app.json` 写了 `"darkmode": true` 才会变深 |
| `lang` | `zh` 或 `en` |

给标签加上 `id="assistant"`，就能在页面里调用它：

```js
const assistant = this.selectComponent('#assistant');
assistant.open();                       // 打开面板，close() 关闭
assistant.ask('G2 晚上用会不会太吵？');    // 打开并直接提问
assistant.talkToHuman();                // 转人工，没人在时打开留言表单
assistant.identify(token);              // 访客登录后；退出登录时传 null
```

事件有三个：`bind:open`、`bind:close`，以及 `bind:human`，它的 `detail` 是 `{ stage, unread }`，可以在你自己的按钮上显示有新消息。

## 上线前逐项核对

微信对带 AI 问答的小程序有专门的要求，**个人主体不能上线**。

1. **域名：** `server` 的域名已备案，并加进了“request 合法域名”。
2. **类目：** 在“设置 → 基本设置 → 服务类目”里添加“深度合成 → AI 问答”。资质二选一：
   - 用自己的模型：小程序主体的《互联网信息服务算法备案》，类型是“生成合成类”。
   - 用别家的模型：对方的算法备案，加上你和对方的合作协议，协议里写明算法名称、使用场景或备案编号。
3. **隐私：** 在“用户隐私保护指引”里声明剪切板，用于复制回答和链接，不声明就复制不了。访客的提问、留言，以及他们填写的手机号、微信号或邮箱会存到你的服务器，也要写进去。
4. **标识：** 组件始终显示“内容由 AI 生成，可能有误”，复制出去的回答末尾也注明“（内容由 AI 生成）”。不要遮住这个标识。用户协议里要说明这个标识。
5. **基础库：** 在“设置 → 基本设置”里，把基础库最低版本设为 2.26.1。版本太旧的微信会提示访客更新。
6. **内容安全：** 如果审核员要求检测访客输入的内容（`msgSecCheck`），需要在你自己的服务器上做，组件没有接入这项检测。

组件有自动化测试，但我们还没有在真机上跑过。提交审核前，请用苹果和安卓手机各试一遍：弹出键盘打字、回答逐字出现、复制、关掉小程序再打开。

规则会变，以[微信开放文档](https://developers.weixin.qq.com/miniprogram/product/)为准。

## 不想放组件时，用 web-view 打开聊天页

一个页面、十行代码，得到的是占满整页的聊天。代价是多一项域名配置，而且只能单独占一页，不能浮在商品页上。

```xml
<web-view src="{{src}}" />
```

```js
Page({
  data: { src: '' },
  onLoad({ title = '' }) {
    const query = `lang=zh&title=${encodeURIComponent(title)}`;
    this.setData({ src: `https://popbell.example.com/chat/site_xxx?${query}` });
  },
});
```

先在后台为这个网站打开聊天页，再把域名加进“业务域名”：微信会给你一个校验文件，放到 `https://popbell.example.com/` 的根目录下能打开才算通过。在后台的“接入 › 微信小程序”里就能放，不用登录服务器。业务域名同样要求 HTTPS 和备案，个人主体不能用。`web-view` 里点出处的链接会复制网址，因为它只能打开业务域名里的网页。

## 组件做不到的事

- 打开网站的链接：小程序不允许，所以点链接是复制网址，访客到浏览器里打开。
- 新消息提醒：访客离开小程序后，微信会断开连接。同事的回复会在访客下次打开时显示。
- 证明访客来自你的小程序：微信附带的 AppID 可以伪造，防止滥用靠的是后台的限额。
