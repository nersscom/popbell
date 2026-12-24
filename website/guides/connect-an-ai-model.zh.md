---
title: 网站 AI 客服接入 DeepSeek、通义千问等大模型
description: DeepSeek、通义千问、Claude、OpenAI、Gemini 的接口地址和模型名怎么填，怎么加备用模型，不接大模型时能做什么。
group: start
order: 3
updated: 2026-12-23
---
在 Popbell 后台打开“大模型”，选服务商，粘贴 API 密钥，点“保存并测试”就接好了。DeepSeek、通义千问、Claude 和 Gemini 的接口地址已经替你填好，用 OpenAI 或其他兼容 OpenAI 接口的服务时，选“其他”。费用由你直接付给服务商，密钥加密保存在你自己的服务器上。

## 各家的地址和模型名

除了 OpenAI，下面都是 Popbell 自带的选项。模型名也可以自己填，只要服务商提供就能用。

| 后台里的服务商 | 接口地址 | 先试哪个模型 | 密钥在哪里申请 |
|---|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`、`deepseek-v4-pro` | [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-flash`、`qwen-plus` | 阿里云百炼控制台 |
| Claude | `https://api.anthropic.com` | `claude-haiku-5-5`、`claude-sonnet-5-6`、`claude-opus-5-6` | [Claude Console](https://platform.claude.com/) |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-3.5-flash-lite`、`gemini-helium` | [Google AI Studio](https://aistudio.google.com/apikey) |
| 其他（填 OpenAI） | `https://api.openai.com/v1` | `gpt-6-luna` | OpenAI 开发者平台 |

模型名取自各家的列表，例如 [DeepSeek](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)、[Google](https://aistudio.google.com/docs/models) 和 [OpenAI](https://developers.openai.com/api/docs/models)，这三家是 2026 年 12 月 23 日查看的。

表里通义千问的地址对应北京地域。[百炼的密钥按地域绑定](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope)，在新加坡地域申请的密钥，地址要改成 `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`。百炼的文档现在推荐带业务空间编号的新域名，同时写明原来的域名仍可正常使用。

表里没有的服务，选“其他”，到它的文档里找 base URL，填到 `/chat/completions` 之前为止。模型跑在自己机器上的，看[接 Ollama 的那一篇](run-with-ollama.zh.html)。

## 看一眼多久开始回答

测试成功会显示“已连通”，以及多久以后开始回答。访客盯着的就是这段时间，所以回答访客的模型，快比强更要紧。太慢的话，测试结果里会提醒你。

不少模型会先“深度思考”再动笔。回答访客时，Popbell 会替 DeepSeek、通义千问和 Ollama 关掉思考，让 Claude 和 Gemini 尽量少想。OpenAI 和 Popbell 不认识的服务会保持模型自己的设置，测出来太慢的话，换一个模型试试。

## 显示“没有连通”时

下面会写明原因，服务商返回的原文也会一起附上，多半是英文。

| 原因 | 怎么办 |
|---|---|
| 模型服务不接受这个 API 密钥 | 重新复制一次，确认是这家的；通义千问还要确认地域。Gemini 有时密钥没错，是账号还不能用：在一些国家或项目里，Google [要求先开通付费或完成验证](https://aistudio.google.com/docs/api-errors?generate-content=true) |
| 模型账户没有余额了 | 去服务商那里充值 |
| 找不到这个模型或接口地址 | 模型名或地址写错了，逐个字母核对 |
| 模型服务嫌请求太频繁 | 被服务商限流了，等一会儿，或去服务商那里提高限额 |
| 连不上模型服务 | 先看地址有没有写错，再看服务器能不能访问它，国外的服务尤其要确认 |
| 模型没有给出内容 | 再测一次。每次都这样，就换一个模型 |

## 加一个备用模型

回答模型下面就是“备用模型”，还可以再加第二个。最好选另一家服务商，免得两个一起出故障。第一个模型报错、8 秒内没有开始回答，或者什么都没写就结束了，就由备用模型来答。半分钟后 Popbell 会拿一个提问再试第一个，其他访客不用陪着等。一直失败的话，间隔逐渐拉长到 10 分钟。后台会显示上一次失败的时间和原因。

如果回答到一半断了，备用模型不会接着写，需要访客重新问一次。

## 备课换一个更强的模型

备课是让 AI 读你的网站，列出问题，写好答案再核对。没有人在等它，慢一点没关系，可以在“备课模型”里另选一个能力更强的。在那里点测试，还会顺便确认它能不能读图片。备课不会切到备用模型。备课模型出故障时，备课会停下来，等模型恢复后接着做。

## 不接大模型能做什么

常见问答照常回答。遇到其他问题，Popbell 会找出网站上最相关的一段，连同出处原样给访客看，提问再多也不会产生模型费用。线索、留言和人工接待都能用。

它做不到把几处内容合起来回答，基本听不懂追问，也不能备课、不能读图片。模型出了故障又没有备用模型，或者[当天的 token 额度](stop-abuse-and-limit-costs.zh.html)用完时，访客看到的同样是原文摘录。

## 接入之前要知道的

访客的问题、网站上对得上的几段原文和最近几句对话，会发给你选的服务商。如果备用模型选了另一家，就等于多一家公司会收到这些内容，隐私说明里记得一起写上。完整清单见[访客的数据去了哪里](where-visitor-data-goes.zh.html)。使用 Gemini 的免费额度时，Google 可能会用你发送的内容改进它的产品。

一台 Popbell 上的所有网站共用同一套模型和密钥，没法按网站分开计费。再好的模型也会答错，所以每个回答都附上出处，价格和退款以网页原文为准。

不想在后台填，也可以写进 `.env`，再运行一次 `./start.sh`：

```sh
POPBELL_LLM_BASE_URL=https://api.deepseek.com
POPBELL_LLM_MODEL=deepseek-flash
POPBELL_LLM_API_KEY=...
```

只要在后台的“大模型”里保存过，就以后台为准，这几行不再起作用。
