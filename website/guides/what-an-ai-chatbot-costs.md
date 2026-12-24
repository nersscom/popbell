---
title: What does an AI chatbot for your website cost?
description: Server, AI model and your own time, with a 1,000-answer calculation you can redo with your own numbers, and how hosted services charge.
group: choose
order: 1
updated: 2026-12-23
---
If you run Popbell yourself, a small website costs about $8 a month for 1,000 answers: $6 for a server and less than $2 for the AI model. The software is free. You also need to factor in your own time, most of it in the first week. The calculation below uses prices from December 23, 2026, and you can plug in your own numbers.

## The server

Popbell needs a Linux server with 1 GB of memory. At DigitalOcean, for example, that size costs [$6 a month](https://www.digitalocean.com/pricing/droplets) (checked on December 23, 2026). There is no separate database to pay for. If your website shows its text [only with JavaScript](train-on-your-own-content.html), plan for 2 GB, which is $12 there.

You also need a domain. A subdomain of the one you already have, such as `chat.example.com`, costs nothing extra, and the HTTPS certificate is free.

## The AI model

Providers charge for tokens, which are pieces of words. What you send to the model and what it writes back are priced differently. In our tests, one answer took 2,000 to 4,500 tokens in total. Most of those tokens are sent alongside the question: passages from your website and the instructions for the model.

Here is the calculation at the upper end, using 4,000 tokens sent and 500 written. That split is an assumption. The prices come from [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing) for `deepseek-flash` during peak hours, checked on December 23, 2026: $0.30 per million tokens sent and $1.20 per million written.

| Step | Calculation | Result |
|---|---|---|
| Sent | 4,000 ÷ 1,000,000 × $0.30 | $0.0012 |
| Written | 500 ÷ 1,000,000 × $1.20 | $0.0006 |
| One answer | $0.0012 + $0.0006 | $0.0018 |
| 1,000 answers | 1,000 × $0.0018 | $1.80 |

With the larger model `deepseek-v4-pro` listed on the same page ($1.32 and $3.96), 1,000 answers cost $7.26. Outside peak hours, DeepSeek charges half. To compare another provider, put its two prices into the first two rows.

Questions that match an FAQ entry use no tokens, so each one lowers the bill. If you run [a model on your own machine](run-with-ollama.html), you don't pay a provider, though you need a machine powerful enough to run it.

## Preparing the knowledge base

Before you open, you can let AI write answers from your content. For our English demo shop with 6 pages, a Qwen4 35B model used about 350,000 tokens. Another model will use a different number. Even if every token were charged at the higher rate for written text, that would come to 0.35 × $1.20 = $0.42 with `deepseek-flash`. When a page changes, only the changed parts are read again.

## The highest bill you can get

Under “Settings”, you set separate daily token limits for answers and for Prep. Once the limit for answers is reached, visitors get FAQ answers and quotes from your pages until the next day begins at midnight UTC.

The default for answers is 2,000,000 tokens a day. At the prices above, that can't cost more than 2 × $1.20 = $2.40 a day. The default for Prep is 3,000,000, or at most $3.60 a day. If that's more than you want to risk, lower the limits. At 200,000 tokens a day, there is room for about 44 long answers, costing at most $0.24. For more on this, see [how to stop abuse and limit costs](stop-abuse-and-limit-costs.html).

An embedding model, which you can add for searching by meaning, doesn't count toward these limits.

## Your own time

This is the part that price lists leave out:

- **Installing:** someone needs to be able to log in to a server and [run a few commands](install-on-your-server.html).
- **Content:** you decide what the right answer is where your pages contradict each other or say nothing. In the demo shop, 7 of 102 questions were left over. A website that has grown for ten years will have more.
- **Every week:** read conversations, answer open questions and [correct mistakes](when-an-answer-is-wrong.html). An [AI agent of your own](let-an-ai-agent-run-it.html) can take over much of this. Its provider charges you for the tokens it uses, and somebody still has to check its work.
- **Now and then:** upgrades and backups. Nobody does them for you.

If you'd rather not install it yourself, [we can do it for a fee](../services.html). The price depends on your website, and you get it in writing before anything starts. It doesn't cover the server or the AI model.

## How hosted services charge

With a hosted service, someone else looks after the server, upgrades and backups. Their pricing follows four patterns. All examples are from the providers' own pages, checked on December 23, 2026:

| You pay for | Example | What to estimate first |
|---|---|---|
| Each person who answers | [Chatwoot Cloud](https://www.chatwoot.com/pricing): $19 to $99 per agent and month in the paid plans | How many colleagues need an account |
| Each solved conversation | [Intercom](https://www.intercom.com/pricing): $0.99 per outcome of its AI agent Fin. Seats cost extra if you also use its helpdesk | How many conversations a month the AI will finish |
| Credits for AI answers | [Chatbase](https://www.chatbase.com/pricing): $40 a month, or $32 if you pay for a year, with 700 message credits a month. The model you choose decides how many credits an answer takes | Answers per month times credits per answer |
| The whole workspace | [Crisp](https://crisp.chat/en/pricing/): $45, $95 or $295 a month, with a number of seats and AI credits included | Which plan has the functions you need |

For a fair comparison, take your conversation count from last month and work out the cost under all four. Then add your own hours to the Popbell side. If nobody in your company looks after a server, a hosted service can be the cheaper choice. For which option fits which situation, see [open-source live chat compared](open-source-live-chat-compared.html).

## What this calculation can't tell you

This calculation can't tell you how many visitors will ask, how long your pages are, or what providers will charge next year. Start with a low daily limit, and check “Tokens today” in the overview after a week.
