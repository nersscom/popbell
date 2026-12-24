---
title: Stop chatbot abuse and cap the daily AI bill
description: Which limits keep a script from flooding your chatbot, what the worst day and month cost with a worked example, and what visitors see once the limit is reached.
group: safety
order: 2
updated: 2026-12-23
---
Set a daily token budget you can afford to pay every day. In Popbell, it's under “Settings › Usage and abuse protection” as “Token budget per day”. Once it's used up, the AI model isn't called again until the next day, and the assistant keeps answering with your FAQ and quotes from your pages. You can't keep a determined script out completely, but you decide what it can cost.

## Which limits are already set

| Limit | Default | When it is reached |
|---|---|---|
| Questions per conversation per minute | 8 | The visitor has to wait and sees for how long |
| Questions per IP per minute | 15 | The same |
| Questions per IP per day | 200 | Visitors from this address can't ask for now |
| Questions per day, whole website | 5,000 | The model isn't used any more that day |
| Token budget per day | 2,000,000 | The model isn't used any more that day |
| Longest question | 500 characters | The visitor is asked to shorten it |
| Longest answer | 900 tokens | The answer ends there |

There is also a “Bot check”. Before a new conversation starts, the visitor's browser runs a small calculation in the background. When many questions come from one address or across the whole website, it has to do that for each question, and the calculation gets harder. People don't see a puzzle, but a script needs much more computing time.

An office or a school can share one IP address. Don't set the limits per IP so low that a whole company is locked out.

## What the worst day costs

A token is a piece of a word, and providers charge for what the model reads and for what it writes. Writing is the more expensive part. If you price the whole budget as written text, you get a figure the bill for answers stays below:

**budget ÷ 1,000,000 × output price per million tokens = most expensive day**

As an example, take DeepSeek's `deepseek-flash`. On December 23, 2026, [its price list](https://api-docs.deepseek.com/quick_start/pricing) listed $1.20 per million output tokens at peak times, the highest rate for this model.

| Token budget per day | Worst day | 30 such days |
|---|---|---|
| 2,000,000 (default) | $2.40 | $72 |
| 500,000 | $0.60 | $18 |
| 200,000 | $0.24 | $7.20 |

With a model that costs $15 per million output tokens, the default budget comes to $30 a day and $900 in 30 days. Check the budget again whenever you change models. If you use a backup model, calculate using the more expensive one, because both count toward the same budget.

Prep, which writes answers from your pages in advance, has a budget of its own: 3,000,000 tokens a day by default. In the example above, that's at most another $3.60 on a day when it uses the full budget. That limit applies no matter what starts Prep.

## How many answers the budget allows

In Popbell's tests, an answer took 2,000 to 4,500 tokens. So the default budget covers about 440 to 1,000 answers a day. FAQ answers don't use any tokens.

The same math shows how an attack works. One address can ask 200 questions a day, which is up to 900,000 tokens. Three addresses are enough to use up the default budget.

To pick your own number, watch “Tokens today” on the overview for a week or two, then set the budget to a few times a busy day's total. The overview warns you once 80% of it is used.

## What visitors see when it is used up

The chat stays open. Questions that match an FAQ entry are answered as always. For everything else, the assistant shows the closest matching passage from your website, along with the source. It can no longer combine several pages, and it doesn't handle follow-up questions well. Leads, messages and talking to a person keep working.

The budget resets at midnight UTC. That's 7 p.m. in New York in winter and 1 a.m. in Berlin.

The more questions your FAQ covers, the less an empty budget hurts. [Preparing answers in advance](train-on-your-own-content.html) helps on both fronts.

## When somebody floods the chat

1. Open “Conversations” and check whether the questions come from one conversation. If so, press “Block”. That stops only this conversation, and a script can still start a new one.
2. Lower “Questions per IP per day” and set the “Bot check” to “Always”.
3. Block the address in your firewall or at your CDN. Popbell doesn't store IP addresses, so look for the address in the access log of the web server in front of Popbell.
4. Make sure Popbell sees the real addresses. If you run behind a proxy, `POPBELL_TRUST_PROXY` needs to be set correctly. Otherwise, all visitors share one limit, or a script can fake addresses. The [guide to nginx and panels](behind-nginx-or-a-panel.html) shows how.

## Set a second limit at the provider

Popbell estimates the length of a request before it starts and reserves that amount, so lots of questions arriving at once can't push past the budget. It's still an estimate. An embedding model isn't counted at all. If your provider offers prepaid credit or a monthly limit, use that too, and give Popbell its own key. If that key is ever stolen, only a limit at the provider will protect you.

If you let an [AI agent](let-an-ai-agent-run-it.html) work in the console, it uses tokens at its own provider. None of the limits on this page cover them, so set one there too.

## What can't be prevented

- Your website ID is public, and a script can pretend to come from your pages.
- Someone with many addresses can use up the day's budget. Real visitors then only get the FAQ and quotes until midnight UTC.
- The bot check makes automation more expensive. It can't tell people from programs.
- The per-minute and per-IP limits are kept in memory and reset after a restart. The daily budget is stored, so it doesn't.
