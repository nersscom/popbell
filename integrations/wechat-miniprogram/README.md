# The assistant in a WeChat mini program

English | [中文](README.zh.md)

Copy one folder into your mini program, add one tag, and the lower right corner of its pages has the same assistant as your website: answers that appear word by word, sources that unfold the original text, a way to reach a person or leave a message. All pages share one conversation, which is still there when the mini program is closed and opened again.

The component is plain JS, WXML and WXSS, without dependencies and without a build step. It needs base library 2.26.1 or newer.

## Installed in three steps

**1. Copy the folder `popbell` to the root of the mini program**, next to `app.json`.

**2. Register the component in `app.json`**, so that every page can use it:

```json
"usingComponents": {
  "popbell": "/popbell/index"
}
```

**3. Add one line to each page that should have the assistant**, at the end of its WXML:

```xml
<popbell server="https://popbell.example.com" site="site_xxx" page-title="{{title}}" />
```

`server` is the address of your Popbell, and `site` is the site ID from its console. `page-title` tells the assistant what the visitor is looking at, such as the name of a product.

The mini program also has to be let through in two places, or it cannot reach the server:

- In the Popbell console, enter the AppID of the mini program under “Channels › WeChat mini program”.
- In the [WeChat admin platform](https://mp.weixin.qq.com/), open 开发管理 → 开发设置 → 服务器域名 (Development, Development settings, Server domains) and add `https://popbell.example.com` to the request 合法域名 (allowed request domains). The domain needs HTTPS and an ICP filing, and it cannot be an IP address.

If one of the two is missing, the component explains it in the development and trial versions. In the released version the button simply does not appear, so visitors never see an error.

### Projects that manage dependencies with npm

Run `npm pack` in this folder and install the `.tgz` in your mini program: `npm install ./popbell-miniprogram-0.7.0.tgz`. Then choose 工具 → 构建 npm (Tools, Build npm) in the WeChat developer tools, and write `"popbell-miniprogram"` as the path in step 2.

### uni-app and Taro

- uni-app: put `popbell` into `wxcomponents/`, and write `"usingComponents": { "popbell": "/wxcomponents/popbell/index" }` in `pages.json`, under the `style` of the page or under `globalStyle`. It works only in builds for WeChat.
- Taro: write `usingComponents` with a relative path in the `index.config.js` of the page.

## Look at the example first

Open this folder (`integrations/wechat-miniprogram`) in the WeChat developer tools. It is a mini program with two pages for a fictional shop called Gulu Roast (咕噜焙). First run `npm run demo` on the same computer. Then replace the AppID with your own, or get one on the [page for test accounts](https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login), and enter it in the console for the website 咕噜焙（演示）, under “Channels › WeChat mini program”. Guest mode has no AppID, so the server refuses it.

## Attributes

Only the first two are required. Without the others, the settings of the website in the console apply.

| Attribute | Meaning |
|---|---|
| `server` | Address of your Popbell, required |
| `site` | Site ID, required |
| `page-title` | The page or product the visitor is looking at, shown at the top of the panel |
| `page-url` | Address of the same content on your website. The questions of that page are then suggested here |
| `vars` | Facts about this page, such as `{ model: 'G2' }`, which the assistant takes into account. Up to 20, nothing private |
| `identity` | Signed token of a visitor who is signed in, see [Let the assistant recognise signed-in visitors](../../docs/INTEGRATE.md#let-the-assistant-recognise-signed-in-visitors) |
| `launcher` | The button: `bubble` is round, `bar` is a question bar, `none` shows nothing because a button of your own opens the panel |
| `label` | Text on the bar |
| `position` | `right` or `left` |
| `bottom` | Distance of the button from the bottom of the page in pixels, 24 by default. Choose more if the page has a purchase bar at the bottom |
| `accent` | Accent colour, such as `#c2410c` |
| `theme` | `auto`, `light` or `dark`. `auto` follows the system, but it turns dark only if `app.json` has `"darkmode": true` |
| `lang` | `zh` or `en` |

With `id="assistant"` on the tag, the page can call it:

```js
const assistant = this.selectComponent('#assistant');
assistant.open();                       // opens the panel; close() closes it
assistant.ask('Is the G2 too loud for the evening?');    // opens it and asks right away
assistant.talkToHuman();                // asks for a person; when nobody is there, opens the form for a message
assistant.identify(token);              // after the visitor has signed in; null when they sign out
```

There are three events: `bind:open`, `bind:close` and `bind:human`. The `detail` of the last one is `{ stage, unread }`, so a button of your own can show that there is a new message.

## Before you release, go through this list

WeChat has rules of its own for mini programs that answer with AI. **Accounts of individuals cannot release one.**

1. **Domain:** the domain in `server` has an ICP filing and is one of the allowed request domains.
2. **Category:** under 设置 → 基本设置 → 服务类目 (Settings, Basic settings, Service category), add 深度合成 → AI 问答 (Deep synthesis, AI Q&A). It takes one of two proofs:
   - With a model of your own: the algorithm filing (《互联网信息服务算法备案》) of the company that owns the mini program, of the type 生成合成类 (generation and synthesis).
   - With somebody else's model: their algorithm filing, together with your contract with them. The contract names the algorithm, what it is used for, or its filing number.
3. **Privacy:** declare the clipboard in the 用户隐私保护指引 (user privacy guide). It is used to copy answers and links, and copying does not work without the declaration. The questions and messages of visitors, and the phone numbers, WeChat IDs or email addresses that they enter, are stored on your server, so mention them as well.
4. **Label:** the component always shows “Written by AI, can be wrong”, and copied answers end with “(Written by AI)”. Do not cover the label, and explain it in your terms of use.
5. **Base library:** under 设置 → 基本设置 (Settings, Basic settings), set the lowest version of the base library to 2.26.1. Visitors whose WeChat is too old are asked to update it.
6. **Content checks:** if the reviewer asks for a check of what visitors type (`msgSecCheck`), it has to run on a server of your own. The component does not include it.

The component has automated tests, but we have not run it on real phones yet. Try it on an iPhone and an Android phone before you submit it: typing with the keyboard open, an answer that appears word by word, copying, and reopening the mini program.

These rules change. The [WeChat documentation](https://developers.weixin.qq.com/miniprogram/product/) has the current ones.

## Without the component: open the chat page in a web-view

One page and ten lines of code give you a chat that fills the whole page. In return you have one more domain to register, and the chat always takes a page of its own and cannot float above a product page.

```xml
<web-view src="{{src}}" />
```

```js
Page({
  data: { src: '' },
  onLoad({ title = '' }) {
    const query = `lang=en&title=${encodeURIComponent(title)}`;
    this.setData({ src: `https://popbell.example.com/chat/site_xxx?${query}` });
  },
});
```

First turn on the chat page for this website in the console. Then add the domain to the 业务域名 (business domains) in the WeChat admin platform. WeChat gives you a verification file, and accepts the domain once this file opens at the root of `https://popbell.example.com/`. You can place it there in the console, under “Channels › WeChat mini program”, without signing in to the server. Business domains also need HTTPS and an ICP filing, and are not available to individuals. In a `web-view`, a tap on the link of a source copies its address, because only pages on business domains can be opened there.

## What the component cannot do

- Open links to your website. Mini programs do not allow that, so a tap copies the address, and the visitor opens it in a browser.
- Notify visitors about new messages. WeChat ends the connection when they leave the mini program. Replies from your colleagues appear the next time they open it.
- Prove that a visitor comes from your mini program. The AppID that WeChat sends along can be forged. What protects you from abuse are the limits in the console.
