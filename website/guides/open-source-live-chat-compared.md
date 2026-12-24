---
title: Open-source live chat compared: Popbell or Chatwoot?
description: Which open-source or hosted live chat fits which case, what each needs to run, and when Popbell is the wrong choice.
group: choose
order: 2
updated: 2026-12-23
---
If most of the questions you get can be answered from your website and you want AI to handle them on a small server of your own, pick Popbell. If a team answers people across email, WhatsApp and social media and needs all of that in one inbox, Chatwoot is the better fit. If nobody in your company wants to look after a server, use a hosted service.

We write Popbell, so read this page with that in mind. What it says about others comes from their own pages, checked on December 23, 2026.

## Popbell and Chatwoot side by side

Both can run on your own server, and in both a person can take over from a bot.

| | Popbell | Chatwoot, self-hosted |
|---|---|---|
| Made for | AI answers from your content, with a person as backup | A support team with one inbox for many channels |
| Channels | Website, chat page with link and QR code, your own app, WeChat mini program | [Website, email, Facebook, Instagram, WhatsApp, Telegram, Line, SMS and more](https://github.com/chatwoot/chatwoot) |
| AI answers | Included, with a model of your choice, also one on your own machine | Its AI agent Captain comes with the [paid plans, from $19 per agent and month](https://www.chatwoot.com/pricing/self-hosted-plans). In every edition you can [connect a bot of your own](https://www.chatwoot.com/features/chatbots) |
| Sources below answers | Yes, with the sentence marked on your page | We haven't tested it |
| Memory | 1 GB | [4 GB is the required minimum](https://developers.chatwoot.com/self-hosted/deployment/requirements) |
| Also needed | Nothing, the data is in one SQLite file | [PostgreSQL and Redis](https://developers.chatwoot.com/self-hosted/deployment/requirements) |
| License | MIT | [MIT, except for the folder `enterprise/`](https://github.com/chatwoot/chatwoot/blob/develop/LICENSE) |
| Price of the software | Free | The Community Edition is [free](https://www.chatwoot.com/pricing/self-hosted-plans) |

Chatwoot also has things Popbell does not have at all: labels, teams, automation rules, a help centre you can publish, reports for each agent and campaigns. Its requirements page says 4 GB is enough for up to 10,000 conversations a day.

## When Popbell is the wrong choice

- **Your customers write by email, WhatsApp or Instagram.** Popbell doesn't receive any of these.
- **You need tickets.** There are no ticket numbers, no deadlines for replies and no assignment between departments.
- **You need the chat to do things, not just answer.** Popbell can't look up an order, change a booking or start a refund. It only answers from text.
- **You get a lot of visitors.** It runs as a single process on one server and can't be spread across several.
- **Your staff want an app on their phone.** They answer in the console, in a browser.
- **Your staff don't read English or Chinese.** The console and the chat window are only available in those two languages.
- **Your website says very little.** The assistant has nothing to answer from until you write that content yourself.
- **Nobody can look after a server.** Upgrades and backups are your job.

## When a hosted service fits better

With a hosted service such as Intercom, Crisp or Chatbase, you open an account and paste a line of code. There is nothing to install, and the provider takes care of the servers and upgrades.

In return, you pay every month: by seat, by solved conversation, by credits or for the workspace. [What an AI chatbot costs](what-an-ai-chatbot-costs.html) shows an example of each. Your conversations are stored with the provider, so check where they are kept and how you can get them out again.

With Popbell, conversations stay on your server. If you connect an AI provider, though, questions and matching passages go to that provider as well. [Where visitor data goes](where-visitor-data-goes.html) lists exactly what gets sent.

## Three cases

**A shop with 80 products and two people.** Most questions are about shipping, returns and which size fits, and the answers are on the website. Popbell is a good fit here. When somebody asks about a price, it [asks for contact details](leads-and-after-hours.html), even at night.

**A travel agency with six people who answer WhatsApp and email all day.** Chatwoot or a hosted service that supports those channels is the better choice. Popbell would only cover questions on the website.

**A software company with long documentation and its own ticket system.** Popbell can answer from the documentation while the ticket system stays as it is. Messages that visitors leave go to an address you set, so turning them into tickets takes a small program on your side.

## Try both before you decide

1. Write down 20 questions that customers actually asked last month.
2. Try the [demo shop](../demo/) to see how Popbell answers. For your own questions, install it on a computer or a small server and let it read your website.
3. Ask the same questions in the other tools you're considering. Some hosted services offer a trial period or a free plan.
4. Count the right answers, the wrong ones and the ones where the chat said it didn't know. Wrong ones count most.

You can always switch later. In Popbell, you can export the FAQ, conversations, leads and messages as CSV or JSON.
