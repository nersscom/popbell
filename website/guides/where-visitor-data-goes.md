---
title: GDPR and your AI chatbot: where visitor data goes
description: What a self-hosted Popbell stores and for how long, what it keeps in the browser, what the AI model receives, and which GDPR duties stay with you.
group: safety
order: 1
updated: 2026-12-23
---
Popbell stores conversations and contact details in one database file on your own server and deletes them after 90 days unless you choose another period. If you connect a cloud model, its provider receives each question together with passages from your website. That provider belongs in your privacy notice. Running the software yourself doesn't make the chat compliant with the GDPR.

This guide describes what the program does. It is not legal advice.

## What is stored on your server

| What | How long |
|---|---|
| Questions and answers, with the passages they cite, the address and title of the page and the language | 90 days after the last question in the conversation |
| A value calculated from the visitor's IP address, never the address itself | As long as the conversation |
| Leads and messages, with the contact details as they were typed | 90 days after they arrived |
| The ID and name of visitors who are signed in, if your website passes them on | As long as the conversation |
| Questions without an answer | 90 days after they were last asked |
| What your team did in the console | 180 days |

You can change the 90-day period under “Settings › Privacy” using “Keep conversations for, in days”. You can also delete a single conversation or lead in the console at any time.

The value calculated from the IP address changes every day. Because your server holds the key to it, though, don't call it anonymous. Two places aren't covered by this table: backups keep what they contain until you delete them, and a web server in front of Popbell, such as nginx, usually writes full IP addresses to its own log.

## What stays in the visitor's browser

We checked this in Chrome on the demo website in this repository on December 23, 2026:

| When | What the browser keeps | Until |
|---|---|---|
| The page loads, and nobody uses the chat | Nothing | |
| The visitor opens the chat or answers its suggestion | The settings of the chat window, in `sessionStorage` | The tab is closed |
| The visitor asks something | The last 40 messages and an unsent draft, in `sessionStorage` | The tab is closed |
| The visitor asks something | A signed ID of the conversation, in `localStorage` | It is valid for 30 days, and “New conversation” deletes it |

No cookie is set unless you add `data-domain` so that several subdomains share a conversation. In that case, the ID is also kept in a cookie for 90 days.

When a page loads, the script sends its address to your server. If your knowledge base has no questions for that page and the chat could suggest one there, it sends the title and headings as well. None of this is stored with a visitor.

## What a cloud model receives

- The question and the last few messages of the conversation, including what your staff wrote.
- The matching passages from your website.
- Text that the visitor selected, and facts your website passes on with `setContext`.
- The title and address of the page, if the question is about that page.
- Up to 2,600 characters from the page the visitor is looking at, if that page isn't in the knowledge base and nothing better was found.

The provider sees your server's address, not the visitor's. The contact field isn't sent to it. If you set up a backup model, the same data goes to that provider. An embedding model receives the questions and your whole knowledge base.

If you have entered a notification address, leads and messages go to that chat tool too, along with the contact details.

## What an AI agent with an API key receives

If you [give an AI agent an API key](let-an-ai-agent-run-it.html), it can read what its role allows. With every role, that includes conversations, leads and messages with the contact details. What it reads goes to the provider of the agent's model, unless that model runs on your own machine. This provider then belongs in your privacy notice as well. Without a key, no agent can read anything.

## What is masked, and what isn't

Before a question is stored or sent, Popbell replaces email addresses, card numbers, Chinese ID numbers and phone numbers in common Chinese, North American and international formats. “My number is +1 415 555 0132” is stored as “My number is [phone]”.

Names, postal addresses, order numbers, health details and phone numbers in other formats stay readable. While a visitor is talking to someone on your team, nothing is masked; masking runs when that conversation ends. Leads and messages are never masked, because you need them to reply.

## Keep account and order pages out

On pages like those, the 2,600 characters may contain a name and an address. Mark those parts of your template:

```html
<div data-popbell-ignore>
  Jordan Miller, 12 Harbor Street
</div>
```

The text inside isn't read or sent. To leave out whole pages, list them under “Appearance” in “Pages without the assistant”, for example `/account/**`. The chat won't appear there, but the script still sends the page address to your server. If you don't want that either, remove the script from those pages.

## Keep questions away from any provider

Run a model on your own machine, for example [with Ollama](run-with-ollama.html), or use none at all. Questions then stay on your server, as long as you haven't set an embedding service or a notification address, or given an API key to an AI agent.

## What the GDPR still asks of you

You decide why and how the data is used, so the duties are yours. These are the ones that come up first, with the relevant articles in the [official text](https://eur-lex.europa.eu/eli/reg/2016/679/oj):

- **Tell visitors** (Article 13). Your privacy notice needs to name you, the purposes and legal basis, the recipients, the storage period and any transfers outside the EU. The tables above cover most of those facts.
- **Have a contract with processors** (Article 28). This covers the company hosting your server and usually the providers of the models, also the one behind an AI agent.
- **Check where the model runs** (Articles 44 to 49). A provider outside the EU needs one of the grounds listed there.
- **Answer requests** (Articles 15 and 17). You can find a lead by its contact details. Conversations are masked, so ask the person when they wrote and what they asked about.

There is also the rule on storing data on a visitor's device, [Article 5(3) of the ePrivacy Directive](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02002L0058-20091219). It requires consent, except for what is strictly necessary for a service the visitor has explicitly asked for. Popbell stores nothing until the visitor uses the chat. Ask your data protection adviser whether the exception covers that. If your website opens the chat automatically with `Popbell.open()`, data is stored before the visitor has asked for anything.

## What Popbell doesn't do for you

It has no consent banner, doesn't write your privacy notice and doesn't sign a contract with your provider. It can't recognize every piece of personal data that visitors type. The line “Do not enter passwords” that appears while someone is typing is only a request; nothing checks it.
