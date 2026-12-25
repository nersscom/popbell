# User guide

English | [中文](GUIDE.zh.md)

How the parts of Popbell work, and which options and limits they have. The [deployment guide](DEPLOY.md) covers installation and operation, and the [integration guide](INTEGRATE.md) says where the code goes in websites, apps and mini programs.

## Without a website, or with an app as well

| Where | How |
|---|---|
| A chat group, a menu, a poster in the shop | Switch on the chat page in the console and get a link and a QR code |
| A tablet or touch screen in the shop | Open the chat page full screen in a browser, and [decide how it is cleared between customers](INTEGRATE.md#on-a-tablet-or-touch-screen-in-a-shop) |
| A fixed place in another web page | Embed the chat page in an `<iframe>`; only the websites you allow can do that |
| An app for iOS, Android, HarmonyOS, Flutter or React Native | Open the chat page in a web view; the [samples](../integrations/app) take care of the close button and external links, and the page tells the app how many messages are unread |
| A WeChat mini program | Copy the [component](../integrations/wechat-miniprogram) into the project and write one tag in the page |

When visitors sign in to your website or app, the assistant can know who they are: the conversation follows them to another device, and your colleagues see whom they are talking to. Your server signs a short-lived JWT for that; the console shows how in Node.js, Python and PHP.

The [integration guide](INTEGRATE.md) says where the code goes in WordPress, Shopify, Next.js and others, what the link of the chat page can carry, and what each platform does not allow.

## Prep: AI writes the answers, and you deal with what it can’t settle

Once a model is connected, press “Start preparing” on the Prep page. AI reads all your content, lists what visitors are likely to ask and writes an answer to each question from your text. Every answer is then checked twice: a program verifies that its quotes really stand in your text and that numbers, dates, web addresses and product model names match, and the model judges it sentence by sentence in a fresh conversation. Only what passes both is published. Each page suggests the questions prepared for it first: a visitor who picks one sees the answer and its source at once, without spending a token. For questions in other words they are what the answer is based on.

Three things are left to you: places where your text contradicts itself, questions it does not answer, and answers that failed the check. One line each is enough. What you write or edit is yours, and Prep never touches it again.

![Prep](../website/images/en/prep.webp)

The picture shows the English demo website with its 6 pages. Qwen4 35B (35B-A3B) on our own server took 10 minutes and about 350,000 tokens to answer 95 of 102 questions, and left 7 to a person.

When content changes, only the changed parts are read again, and an answer whose source has changed is no longer used from that moment. Prep has its own daily token budget, so it takes nothing away from visitors; when the budget runs out it pauses and goes on the next day. You can stop it at any time and keep the answers written so far.

It also notices where your pages often link to, such as a help centre on another domain, and asks whether to read that too. Questions it couldn’t answer for visitors are added to the next run.

## What it can read

| Content | How it is read | What it needs |
|---|---|---|
| Website | Follows links and the sitemap, respects robots.txt; pages can be added when a visitor first opens them | Nothing |
| Pages that need JavaScript | Opened in Chrome on the server; the browser itself has no network access | Chrome or Chromium and `POPBELL_CHROME` |
| Word, Excel, PowerPoint, CSV | Read directly; table rows keep their column headings | Nothing. Save old .doc .xls .ppt files in the new format first |
| PDF, Markdown, TXT, HTML | Read directly | Nothing |
| Images and scans | Turned into text by the prep model; numbers that are not legible are left out | A model that reads images |

A file can have up to 10 MB. Office and PDF files and images are parsed in a process of their own, so one that fails or hangs affects only itself.

## What visitors see

There is one conversation for the whole website. It survives navigation, reloads and several tabs, and an answer that is still being written continues on the next page. Suggested questions follow the page, “how much is this” means the product on the screen, and a passage can be selected to ask about it.

Visitors choose how the assistant is shown: as a small window in the corner, as a large window or as a sidebar. With the sidebar, the page becomes narrower and stands next to the assistant, so that people can read and ask at the same time. Closing it gives the page its width back. A browser window of less than 1000 pixels has no room for a sidebar, so the small window is used there.

![The sidebar next to the page](../website/images/en/sidebar.webp)

While the assistant is working on an answer, the window says what is going on, and says so when it takes longer than usual.

Answers carry numbered sources. Clicking one opens the page and highlights the sentences the answer rests on, or the one row of a table. When there is no basis for an answer, the assistant says so instead of making one up. A line below the question field says that answers are written by AI, and can name the model as well. Next to it, the name Popbell links to the website of this project; you can switch it off under “Appearance”. The interface is available in Chinese and English, works on phones and has a dark mode.

## Leads: asking people who ask about prices for contact details

When a visitor asks about prices, custom orders, stock or a trial, the assistant answers as usual and then shows a field below the answer for a phone number, an email address or a WeChat ID. It asks once in a conversation. After that, the field comes back only if a later question of this kind gets no answer, and the assistant stops asking once the visitor has left contact details. If visitors type their number into the question itself, it is filled in for them, and you receive it only when they press Send.

![The field below an answer about prices](../website/images/en/lead.webp)

What they leave is listed under “Leads” in the console, together with the question they asked. If the console is open, a new lead appears there at once. If you’ve set a notification address, it’s also posted to your group chat. Mark the ones you have been in touch with, and what remains is your list of people to contact. Leads can be exported as CSV.

Before you rely on it:

- A lead, and “May buy” next to a conversation, is a guess and not a fact. It is made from the words in the question, without a model and without tokens. In our own test with 156 questions that the rules had not been written for, it recognised about six in ten of the buyers and took 2 of 82 other questions for buyers. People who ask about a price out of curiosity are counted too. Read what the visitor wrote before you get in touch, and don't let a program decide anything about a visitor by this mark alone.
- Leads are kept as long as conversations, 90 days by default, and then deleted. Export those you want to follow up for longer.
- The field says “Used only to answer this enquiry.” To send offers later, you need the visitor's consent for that.

You can switch it off, or change the text, under “Leads” in “Settings”.

## Handing over to a person, and messages

A visitor presses “Talk to a person”, or simply says so. Whoever is set to Available on the Live support page hears a sound and can take over the conversation. Staff can also step into a running conversation, and the visitor sees them at once. AI can draft a reply from the knowledge base for staff to check and send. What staff have answered waits in Prep for your confirmation, and the assistant answers it from then on.

When nobody is available, visitors can leave a message. New messages, new leads and waiting visitors can be announced in a WeCom, DingTalk, Feishu, Lark or Slack group.

![Live support](../website/images/en/live.webp)

## The overview and the weekly summary

The overview says in one sentence how much visitors asked and how much of it was answered, followed by the things that wait for a person. The knowledge map draws every question as a square, sorted by topic, so you see which are asked often and which still lack an answer. Ctrl K finds pages and content, or tries out a question.

You do not have to open the console to know how it is going. Every Monday the group chat that receives your notifications gets a summary of last week: how many questions were asked and answered, how many leads came in, and which question without an answer was asked most often. It can be switched off under “Settings › Notifications”, where a button also sends one right away.

![The overview of the console](../website/images/en/overview.webp)

## Your team and what each role can do

| Role | What they can do |
|---|---|
| Owner | Everything, including website settings, models, the team and backups |
| Editor | Prep and the knowledge base, and talking to visitors |
| Agent | Talks to visitors, reads conversations, leads and messages |

You invite people with a link and they choose their own password. Sign-ins, changes, deletions and exports are recorded for 180 days. Conversations, leads, messages and the FAQ can be exported as CSV that opens in Excel, or as JSON, and the whole server can be backed up with one download. One server can look after several websites.

## API keys: letting an AI agent work in the console

An API key lets a program use the console in place of a person, for example an AI agent that prepares material for Prep, answers open questions or reports the numbers every week. The agent isn't part of Popbell: you bring your own, and any that can send HTTP requests will do. These keys have nothing to do with the key of your AI provider, which belongs under “AI model”.

Owners make them on the “API keys” page:

| Field | What to enter |
|---|---|
| Name | What the key is for. The activity list shows this name |
| Role | Owner, editor or agent, as in the table above. The key never allows more than the account that made it. No role only reads: “Agent” can also reply to visitors and delete leads |
| Allowed IP addresses | Up to 20 IPv4 or IPv6 addresses or networks, such as `203.0.113.0/24`. Empty: from anywhere. Behind a proxy, [`POPBELL_TRUST_PROXY`](#environment-variables) has to be right |
| Valid for | 30, 90 or 365 days, or no end. 90 days is preset |
| Your password | To confirm that it is you |

The key is then shown once, together with instructions to hand to the agent. The server keeps only a hash and the last four characters, so a lost key can't be looked up; make a new one. You can change the name and the addresses later. For another role or another end, make a new key. There can be up to 50.

The instructions point the agent to `/agent.md` on your server, the [guide for AI agents](AGENT.md). It describes every request and how to prepare good material.

A key can't make or change keys, change passwords or your name, or touch owner accounts. That takes somebody who is signed in. Each key can send 600 requests a minute.

“Activity” on the Team page lists the settings that were changed with a key, the content that was added, changed or deleted, and exports, with the name of the key. It also shows when somebody tried a key from an address that isn't allowed. It says which entry was changed, not what its text was before. Reading isn't recorded. When you revoke a key, the next request with it is refused. The same happens at its end, and when the account that made it is disabled or removed.

What the agent reads goes to the provider of its model, including visitors' contact details if it reads leads. Its tokens are paid to that provider and don't count toward the limits in Popbell. The website has [a guide with tasks to copy](https://popbell.dev/guides/let-an-ai-agent-run-it.html).

## Why answers come quickly

- A question that is almost the same as an FAQ entry, or was asked a moment ago, is answered without waiting for a model.
- Search runs on your machine with SQLite full-text search. An embedding model can be added to find what is worded differently. There is no external database.
- Answers appear as they are written. The calculation that keeps bots away starts in the background as soon as a visitor is about to ask.
- The widget is one script without a framework, 47 KB compressed. It loads asynchronously, so the page appears without waiting for it.

## Privacy, limits and protection

Conversations, leads, messages and the knowledge base are in your SQLite file. Four things leave your server, and only if you set them up:

- **An AI model** receives each question with the passages that match it, the last few messages, what your website passes on with `setContext`, and the text the visitor has selected. If the visitor is on a page that isn't in the knowledge base and nothing better is found, up to 2,600 characters of what the browser shows there go along as well. On account and order pages that can include names and addresses. Mark such parts with `data-popbell-ignore`, or leave the assistant out of those pages under “Appearance”. With a model on your own machine, for example with Ollama, none of this goes to a provider.
- **An embedding model**, if you use one, receives the questions and all of your content.
- **The notification address** receives leads, messages and the page they came from.
- **An AI agent with an [API key](#api-keys-letting-an-ai-agent-work-in-the-console)** can read what its role allows, with every role also conversations, leads and messages. What it reads goes to the provider of its model.

Before a question is stored or sent, email addresses, card numbers, Chinese ID numbers and phone numbers in the usual Chinese, North American and international (+…) formats are masked. Other formats, names and postal addresses aren't. Staff see everything while they talk to a visitor, and it is masked when that conversation ends. Leads and messages are kept as they were written, so that you can reply.

IP addresses are stored only as hashes whose salt changes every day. Conversations are kept for 90 days, which you can change.

What is in place against abuse:

- Limits per conversation, IP (IPv6 also per /48 network) and website. The daily token budget for answers is a hard cap that parallel questions cannot overshoot. Prep has a budget of its own.
- Once the day's questions or tokens are used up, the model is no longer called; FAQ, cached and quoted answers continue. Questions are refused only at 10 times the daily number (at least 1,000), so that nobody can fill the disk.
- Every new conversation begins with a small calculation in the background of the visitor’s browser. It gets harder when many conversations or questions come from one address or arrive on the whole website, and then single questions need one too. There is no CAPTCHA. You can change this under “Bot check” in “Settings”.
- Only the websites on your allowed list may use the assistant, and each conversation is signed by your server so that nobody can read another visitor’s conversation by guessing an ID.
- The text that a browser sends about a page is used for that answer only and never stored as knowledge. The address and title of the page are kept with the conversation, and so are the passages that the answer cites. Automatic reading adds only public pages, so private links such as order pages stay out.
- The crawler and notifications reach only public addresses on ports 80 and 443 by default. Private networks are refused.

What it cannot do:

- **The site id is public, and scripts can forge the `Origin` header.** A determined script can ask questions; what is guaranteed is a ceiling on the cost.
- An attacker with many IP addresses can use up the website's daily allowance; real visitors then get quoted answers for the rest of the day. Set budgets to the worst bill you would accept.
- The bot check raises the cost of automation. It does not tell people from programs.
- Models can be wrong. For prices and refunds, your web pages are what counts.
- Rate counters live in memory and start again after a restart (daily budgets are in the database). Only one process is supported.

## Connecting an AI model

It works without one: FAQ entries answer as usual, and other questions get the most relevant passages with their sources. It then cannot combine several passages, understands follow-up questions only partly and cannot prepare.

Enter the model in the console under “AI model”, where keys are stored encrypted, or use environment variables. Once saved in the console, the console wins.

```sh
# Anthropic
POPBELL_LLM_PROVIDER=anthropic
POPBELL_LLM_API_KEY=...

# DeepSeek, or any OpenAI-compatible service
POPBELL_LLM_BASE_URL=https://api.deepseek.com
POPBELL_LLM_MODEL=deepseek-flash
POPBELL_LLM_API_KEY=...

# Ollama on the same machine, no key needed. With Docker, see below
POPBELL_LLM_BASE_URL=http://127.0.0.1:11434
POPBELL_LLM_MODEL=qwen3:8b
```

You can add one or two backup models. They answer visitors when the first model fails, and the console tells you when that happens; see the [deployment guide](DEPLOY.md#backup-models).

Prep uses the same model by default. Nobody waits for it, so a stronger one is worth it, often with a single line such as `POPBELL_PREP_MODEL=...`; see the [deployment guide](DEPLOY.md#a-model-for-prep).

Prefer local models of 7B or larger. Smaller ones work, but miss sources more often and may take similar content for the answer. DeepSeek, Qwen and Ollama reason before answering by default; this is switched off for visitors, so the first words come sooner.

When Popbell runs in Docker and Ollama on the same machine without it, the address is `http://host.docker.internal:11434`. On Linux, Ollama accepts only connections from the machine itself at first. Start it with `OLLAMA_HOST=172.17.0.1`, the address of the machine in Docker's own network, rather than `0.0.0.0`, which would open it to everybody who can reach the machine. Also set `OLLAMA_CONTEXT_LENGTH=32768`: with less than 24 GiB of video memory, Ollama [reads only 4k tokens](https://docs.ollama.com/context-length) by default, and Prep needs more.

## Options of the widget and the JavaScript API

Attributes of the `<script>` tag:

| Attribute | Effect |
|---|---|
| `data-site` | Site id |
| `data-lang` | `zh` or `en`, fixes the interface language |
| `data-domain` | Parent domain such as `example.com`, so that subdomains share a conversation |
| `data-hidden` | No floating button; you call `open()` yourself |
| `data-sidebar` | `off` removes the sidebar, for websites whose pages should keep their width |

Page markup:

| Markup | Effect |
|---|---|
| `<div data-popbell-ask></div>` | An ask box in the page; `data-placeholder` changes the hint, `data-suggestions="off"` removes the suggestions |
| `data-popbell-ignore` | This part is not read, and selecting text in it offers nothing |

API (`push` works before and after the script has loaded):

```js
window.Popbell ||= [];
Popbell.push(['ask', 'How long is the warranty?']);
Popbell.push(['setContext', { sku: 'G2' }]); // facts about the current page
Popbell.push(['open', 'side']); // 'small', 'wide' or 'side'; without it, the way the visitor chose last
Popbell.push(['talkToHuman']); // for example on your own support button
Popbell.push(['identify', jwt]); // a visitor who is signed in; null when they sign out
// After loading:
// Popbell.open() / close() / toggle()
// const off = Popbell.on('answer', (detail) => {})
// Events: ready open close ask answer human contact feedback
// "human" comes with { state, unread }: whether staff is involved, and whether a message has not been seen
```

Title, colours, position, suggested questions, pages without the assistant, handing over and limits are set in the console.

So is the time zone, under Settings › Answers. The assistant goes by the date there when someone asks whether you are open today or whether an offer still runs. A website that you add in the console starts with the time zone of your browser. Without one, the clock of the server counts, and in a container that is usually UTC.

## Environment variables

All of them are optional; [.env.example](../.env.example) explains each one.

| Variable | Default | Meaning |
|---|---|---|
| `POPBELL_PUBLIC_URL` | from the request | Public address without a path; set it in production |
| `POPBELL_HOST` | `127.0.0.1` | Listen address |
| `POPBELL_PORT` | `8787` | Port (`PORT` also works) |
| `POPBELL_DATA_DIR` | `./data` | Data directory (`/data` in the image) |
| `POPBELL_ADMIN_PASSWORD` | none | Password of the first owner, at least 10 characters; otherwise set on the first visit |
| `POPBELL_SECRET` | generated | At least 32 characters; signs tokens and encrypts keys |
| `POPBELL_TRUST_PROXY` | `0` | Number of reverse proxies in front. Required behind a proxy, otherwise all visitors share one rate limit |
| `POPBELL_ALLOW_PRIVATE_NETWORK` | `0` | Lets the crawler reach private addresses; development only |
| `POPBELL_DEMO` | `0` | Creates the demo website, in English at `/demo/` and in Chinese at `/demo/zh/` |
| `POPBELL_WEBSITE` | `0` | Shows the website of the Popbell project at `/` and a trial console at `/try/`. You do not need it for your own website |
| `POPBELL_LLM_PROVIDER` | `none`, or `openai` when `POPBELL_LLM_BASE_URL` is set | `anthropic`, `openai`, `none` |
| `POPBELL_LLM_BASE_URL` `POPBELL_LLM_MODEL` `POPBELL_LLM_API_KEY` | none | OpenAI-compatible services need a model name |
| `POPBELL_LLM2_PROVIDER` `POPBELL_LLM2_BASE_URL` `POPBELL_LLM2_MODEL` `POPBELL_LLM2_API_KEY` | none | Backup model for answers. A second one goes into the same variables with `POPBELL_LLM3_` |
| `POPBELL_PREP_PROVIDER` `POPBELL_PREP_BASE_URL` `POPBELL_PREP_MODEL` `POPBELL_PREP_API_KEY` | same as for answers | Model for Prep and for reading images |
| `POPBELL_EMBED_BASE_URL` `POPBELL_EMBED_MODEL` `POPBELL_EMBED_API_KEY` | none | Embedding model, used once a model is named |
| `POPBELL_CHROME` | none | `auto` or the full path of a browser, for pages that need JavaScript |
| `POPBELL_CHROME_NO_SANDBOX` | `0` | Runs the browser without its sandbox; only when the whole server is isolated |

## If your website has a Content Security Policy

Merge this into it:

```
script-src https://popbell.example.com; connect-src https://popbell.example.com;
```

Very old browsers without Constructable Stylesheets also need `style-src 'unsafe-inline'`.
