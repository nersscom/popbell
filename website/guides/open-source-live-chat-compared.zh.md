---
title: 开源客服系统怎么选：Popbell、Chatwoot 和现成服务
description: 开源在线客服系统和现成的客服服务各适合什么情况，要多大的服务器，AI 回答要不要另付钱，以及什么时候不该选 Popbell。
group: choose
order: 2
updated: 2026-12-23
---
如果访客问的事大多已经写在网站上，你想让 AI 照着回答，手上又只有一台小服务器，选 Popbell。如果你有一组客服，要在一个收件箱里处理邮件、WhatsApp 和各种社交媒体，选 Chatwoot。要是公司里没人愿意管服务器，就买现成的服务。

Popbell 是我们写的，看这一页时请把这点考虑进去。关于别家的内容，都来自它们自己的网页，2026 年 12 月 23 日查看。

## Popbell 和 Chatwoot 对照

这两个系统都能装在自己的服务器上，机器人答不了时也都能换人来接。

| | Popbell | Chatwoot 自己部署 |
|---|---|---|
| 主要用途 | AI 照着你的内容回答，人在后面接应 | 客服团队用一个收件箱处理多个渠道 |
| 渠道 | 网站、带链接和二维码的聊天页、自己的 App、微信小程序 | [网站、邮件、Facebook、Instagram、WhatsApp、Telegram、Line、短信等](https://github.com/chatwoot/chatwoot) |
| AI 回答 | 自带，模型自己选，也可以用本机的模型 | 自家的 AI 客服 Captain 在[付费版里，每位客服每月 19 美元起](https://www.chatwoot.com/pricing/self-hosted-plans)；各版本都能[接自己写的机器人](https://www.chatwoot.com/features/chatbots) |
| 回答附出处 | 有，点一下跳到网页，把那句话标黄 | 我们没有测过 |
| 内存 | 1 GB | [最低 4 GB](https://developers.chatwoot.com/self-hosted/deployment/requirements) |
| 还要装什么 | 不用，数据都在一个 SQLite 文件里 | [PostgreSQL 和 Redis](https://developers.chatwoot.com/self-hosted/deployment/requirements) |
| 许可证 | MIT | [MIT，`enterprise/` 目录除外](https://github.com/chatwoot/chatwoot/blob/develop/LICENSE) |
| 软件价格 | 免费 | 社区版[免费](https://www.chatwoot.com/pricing/self-hosted-plans) |

Chatwoot 还有不少 Popbell 完全没有的功能：标签、分组、自动化规则、可以公开发布的帮助中心、按客服统计的报表、营销活动。它的文档说，4 GB 内存每天最多能支持 1 万段对话。

## 这些情况不要选 Popbell

- **客户主要在微信里找你。** Popbell 能放进小程序，也能把聊天页的链接放到公众号菜单里，但收不到公众号消息，也接不了微信客服。
- **客户用邮件、WhatsApp 或抖音联系你。** 这些渠道它都没有。
- **要用工单。** 没有工单号，没有回复时限，也不能在部门之间派单。
- **想让它办事。** 查订单、改预约、发起退款都做不到，它只会照着文字回答。
- **访问量很大。** 它是一台服务器上的一个进程，不能分到几台机器上。
- **客服要用手机 App 接待。** 没有 App，只能在浏览器里打开后台。
- **网站上没写多少内容。** 没有内容，助手就没有可以回答的依据，得先补上。
- **没有人管服务器。** 升级和备份都要自己来。

## 什么时候买现成的服务更合适

国内的 53快服，国外的 Intercom、Crisp，都是注册账号、往网站里贴一段代码就能用，不用自己安装，服务器和升级由对方负责。

不过这些服务每个月要付费：有的按坐席算，有的按对话量算，也有的按解决了多少段对话收费。具体的计价例子可以看[智能客服系统多少钱](what-an-ai-chatbot-costs.zh.html)。对话记录放在对方那里，签约前问清楚存在哪里、以后怎么导出来。如果你的网站主要给国内访客看，还要在国内的网络里试一下，看看国外服务的聊天窗口打开得快不快。

用 Popbell 的话，对话留在你自己的服务器上。不过接入云端大模型以后，访客的问题和相关的几段原文会发给那家服务商，具体会发哪些内容，见[访客的数据会传到哪里](where-visitor-data-goes.zh.html)。

## 三个例子

**两个人的小店，80 种商品。** 访客问得最多的是运费、退换货和怎么选型号，答案网站上都有。这种情况适合用 Popbell。有人问价时，它会[请对方留下联系方式](leads-and-after-hours.zh.html)，半夜也一样。

**六个人的外贸团队，整天回 WhatsApp 和邮件。** 适合用 Chatwoot，或者支持这些渠道的现成服务。Popbell 只能管网站上的提问。

**软件公司，文档很长，已经有工单系统。** 可以让 Popbell 照着文档回答，原来的工单系统照旧用。访客的留言能发到你指定的地址，要变成工单，得自己写一小段程序来接。

## 先拿真问题试一遍

1. 写下上个月客户真正问过的 20 个问题。
2. 到[演示商店](../demo/zh/)里问几句，看看 Popbell 怎么回答。要试自己的问题，就把它装到电脑或小服务器上，让它读一遍你的网站。
3. 拿同样的问题去试其他几款。现成的服务里，有些可以先试用。
4. 数一数答对几个、答错几个、直说不知道的有几个。最要紧的是答错的那几个。

以后想换也可以。Popbell 的常见问答、对话、线索和留言都能导出成 CSV 或 JSON。
