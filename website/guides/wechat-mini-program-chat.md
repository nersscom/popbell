---
title: Add an AI chatbot to a WeChat mini program
description: What a foreign company has to clear before release, how the native component and the web-view differ, and why official account messages stay unanswered.
group: connect
order: 5
updated: 2026-12-23
---
Popbell has a component for WeChat mini programs: you copy one folder into the project and add one tag to each page. The code is the easy part. Whether you can release it depends on who the mini program is registered to, so check that before a developer starts.

One thing it doesn't do: it doesn't answer messages sent to your WeChat official account, and it isn't connected to WeChat Customer Service (微信客服) or to a mini program's customer service button. It answers questions asked in its own chat window.

## Check first whether you can release it

WeChat puts AI answers under the service category 深度合成 → AI 问答 (deep synthesis, AI Q&A). Which categories you can choose depends on who holds the registration. Here is what [WeChat's list](https://developers.weixin.qq.com/miniprogram/product/material/) (in Chinese) showed on 23 December 2026:

| Your mini program is registered to | AI Q&A |
|---|---|
| A company in mainland China, such as your subsidiary | Can be chosen, with the documents below |
| A company outside mainland China (境外主体) | Isn't in the list of categories |
| An individual | Isn't in the list of categories |

A company in mainland China has to submit one of these:

- **If you use another company's AI model:** the provider's algorithm filing (《互联网信息服务算法备案》) and your contract with the provider. The contract has to name the algorithm, what it is used for, or the filing number. Ask your provider for both before you choose a model.
- **If you use your own AI model:** the algorithm filing for the company that owns the mini program.

Your Popbell server also needs a domain with an ICP filing, because a mini program [can only send requests to domains that have one](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html). An IP address isn't accepted.

If your company is registered outside mainland China, skip to [the link and the QR code](#use-a-link-or-a-qr-code-instead). They don't go through mini program review. Rules change and reviewers have the final say, so check with WeChat when in doubt.

## Install the component

1. In the Popbell console, open “Channels › WeChat mini program”, enter the AppID and save.
2. In the WeChat admin platform, open 开发管理 → 开发设置 → 服务器域名 (Development, Development settings, Server domains). Add `https://popbell.example.com` to the request 合法域名 (allowed request domains).
3. Back in the console, press “Download the component”. Unpack it and put the `popbell` folder next to `app.json`.
4. Register the component once in `app.json` using the first snippet below.
5. Add the second snippet to the end of the WXML file for each page where you want the chat to appear.

```json
"usingComponents": {
  "popbell": "/popbell/index"
}
```

```html
<popbell server="https://popbell.example.com" site="site_xxx" page-title="{{title}}" />
```

After you compile, the button appears in the bottom-right corner. If it doesn't, the development and trial versions tell you what is missing, usually the AppID or the domain. The released version shows neither an error nor a button, so ask a question in the trial version before you submit it for review.

`page-title` tells the assistant which product is on the screen. If a purchase bar sits at the bottom of the page, raise the button with `bottom="{{80}}"`. Everything else, such as colours, custom buttons, and using the component with uni-app or Taro, is in the [component guide](https://github.com/nersscom/popbell/blob/main/integrations/wechat-miniprogram/README.md).

## Give it Chinese content

The Popbell server can't read mini program pages. It learns from your website or from files you upload. Even if your content is in English, the assistant answers in the language of the question, though product names and terms come out as the model translates them. If you have a Chinese price list or manual, [upload it](train-on-your-own-content.html). The chat buttons are available in Chinese, which you can set with `lang="zh"`.

## Prepare the review

- Keep the line “Written by AI, can be wrong” visible. WeChat requires a label on AI content.
- Declare the clipboard in the 用户隐私保护指引 (user privacy guide), or visitors can't copy answers.
- State in the same guide that questions and contact details are stored on your server.
- Set the minimum base library version to 2.26.1.

## Use a link or a QR code instead

Every website in Popbell can have its own chat page. Turn it on under “Channels › Link and QR code” to get a link and a QR code that open the chat inside WeChat as an ordinary web page.

- **Official account menu:** in the admin platform, open 内容与互动 → 自定义菜单 (Content and interaction, Custom menu) and add an item that opens a web page. If your account doesn't allow external links, put the QR code in an article or an automatic reply.
- **Packaging, trade fairs, shops:** print the QR code. For a single product, add `?title=` and the encoded product name to the link and generate a QR code from it. The assistant then knows which product the visitor is asking about.

The same link also works in any other browser. When WeChat clears its cache, visitors who aren't signed in lose their earlier conversation.

There is a third option: embedding the chat page in a `web-view` inside the mini program. It fills the whole screen and requires a registered business domain (业务域名) in addition to everything above. Mini programs registered to individuals [can't use it](https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html).

## What visitors won't get

- **Notifications.** WeChat closes the connection when a visitor leaves the mini program, so a reply from your staff appears the next time they open it. If you want conversations in WeChat's own chat list with notifications, use [WeChat Customer Service](https://kf.weixin.qq.com/), which can sit next to Popbell as a second button.
- **Links to your website.** Sources expand inside the chat, and tapping a link copies the address because a mini program can't open external websites.
- **Staff replying from their phone in WeChat.** Your staff answer in the Popbell console. When nobody is there, visitors [leave their contact details](leads-and-after-hours.html), and a WeCom group can be notified.
