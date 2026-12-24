---
title: 网站怎么接入 AI 客服：一行代码放在哪里
description: WordPress、宝塔、Vue、静态网页等各种网站，AI 客服的代码贴在什么位置，怎么确认装好了，看不到按钮时查什么。
group: connect
order: 1
updated: 2026-12-23
---
把一行代码贴进所有页面共用的页脚，每个页面右下角就会出现聊天按钮。访客换页以后，刚才的对话还在。动手之前，要先有一台装好 Popbell 的服务器，并且能用 HTTPS 访问。还没有的话，先看[怎么安装](install-on-your-server.zh.html)。

## 从后台复制代码

打开后台的“接入 › 网站”，把那一行复制下来。服务器的地址和网站的编号已经替你填好，大概是这样：

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

这个编号不是密码，谁打开网页源代码都能看到，没关系：只有在“允许使用的网站”里填过的网址，服务器才会响应。

## 贴到公共页脚里

代码贴在 `</body>` 之前，大多数网站改一个地方就够：

| 网站用什么做的 | 贴在哪里 |
|---|---|
| 自己写的网页 | 各页面共用的页脚文件 |
| 宝塔面板上的静态网站，没有公共页脚 | 不用逐页改，让 nginx 代劳，写法见下面 |
| WordPress | 装插件 WPCode，在“Code Snippets → Header & Footer”里贴进 Footer 一栏 |
| Vue、React 单页应用 | `index.html`，不要写进组件 |
| Shopify | “在线商店 → 模板 → ⋯ → 编辑代码”，`layout/theme.liquid` 里 `</body>` 之前。先复制一份模板备用 |

静态页面很多、又没有公共页脚时，打开宝塔的“网站 → 设置 → 配置文件”，在 `server { }` 里加下面两行，nginx 返回网页时会自动带上这段代码：

```nginx
sub_filter '</body>' '<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script></body>';
sub_filter_once on;
```

如果这个网站是反向代理，再加一行 `proxy_set_header Accept-Encoding "";`，否则网页是压缩过的，nginx 改不了。

Next.js、Nuxt、VitePress、Docusaurus 和 Google 跟踪代码管理器的写法见[接入指南](https://github.com/nersscom/popbell/blob/main/docs/INTEGRATE.zh.md)。

## 确认装好了

在代码下面点“检查”，服务器会打开你的网页，告诉你有没有找到这行代码。然后自己打开网站问一句，再点答案下面的出处，页面应该会跳到原文那一段，用到的那句话也会标成黄色。

## 看不到按钮，先查这三处

多数时候，“检查”会直接说出原因。常见原因有这三种：

- **网址没有加进去。** `www.example.com` 和 `shop.example.com` 算两个网址，测试环境也要单独加，都填在“允许使用的网站”里。
- **网站设置了内容安全策略（CSP）。** 浏览器会拦下其他服务器的脚本，把 Popbell 的地址加进 `script-src` 和 `connect-src` 就行。
- **网站是 HTTPS，Popbell 却是 HTTP。** 浏览器不会加载这个脚本。给 Popbell 也配上证书：安装时写上域名，`./start.sh` 会自动申请。

## 有些地方放不了

Shopify 的结账页不经过模板文件，所以那里不会出现助手。无论放在哪一页，它都不能查订单，也不能改订单。账户页、订单页上有访客的个人信息，可以让助手不在这些页面显示，或者[不让它读到那部分文字](where-visitor-data-goes.zh.html)。

没有网站，或者网站不归你改，就在“接入 › 链接和二维码”里打开聊天页，把链接发出去，或者放进公众号菜单。
