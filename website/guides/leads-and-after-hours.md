---
title: Collect leads with a website chatbot, even after hours
description: What a visitor sees after asking about a price, how leads reach your Slack or Lark group, what happens outside working hours, and when you need consent.
group: daily
order: 1
updated: 2026-12-23
---
When a visitor asks about a price, custom orders, stock or a trial, Popbell answers from your website and then shows a field for an email address or phone number. This works at night too, because the assistant answers instead of a person. The contact details appear under “Leads” in the console together with the question, and Popbell can also post them to a group chat.

## What the visitor sees

The answer comes first. Below it is one line of text and a field. The visitor can ignore it and keep asking.

![The field for contact details below an answer about a price](images/en/lead.webp)

The field appears once in a conversation. It comes back only if the assistant has no answer to a later question of this kind. If a visitor types an email address directly into the chat, Popbell fills in the field for them, though you only receive it when they press “Send”.

Popbell spots these questions by phrases such as “how much”, “in stock” or “wholesale”. That doesn't use an AI model and costs nothing, but it makes mistakes in both directions: a buyer who phrases the question differently won't see the field, and someone who is only curious will. Questions about returns, repairs or an existing order don't trigger it.

You can switch the field off, or change the text above it, under “Settings › Leads”.

## Get new leads in a group chat

Open “Settings › Notifications” and paste a group bot's address into “Notification address”. Here is where to find it:

| Chat tool | Where the address comes from |
|---|---|
| Slack | [Create an app](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks), switch on “Incoming Webhooks”, then “Add New Webhook to Workspace” and choose the channel |
| Lark | In the group, [“Settings”, then the group bots, then add a “Custom Bot”](https://open.larksuite.com/document/client-docs/bot-v3/add-custom-bot) |
| DingTalk, WeCom, Feishu | Add a custom bot to the group and copy its webhook address |
| Anything else | An address of your own that accepts JSON |

Save, then press “Send one now”. A summary of the last seven days should arrive in the group. If it doesn't, the console shows what the chat tool sent back.

Some tools ask for a security setting. Choose keywords and enter your website's name exactly as it appears in Popbell, since every message starts with it. Don't choose signature verification, because Popbell doesn't support it.

Keep the bot address private, because anyone who has it can post to your group. Each lead message includes the contact details and the question, so everyone in the group can read them, and the chat provider stores them.

## What happens outside working hours

The assistant doesn't follow working hours, and there is no schedule to set. It answers at any time of day. What changes when you go home is whether a person can be reached:

- **The answer is on your website.** The visitor gets it, just like during the day.
- **It isn't, and the question is about buying.** The assistant says so and asks for contact details.
- **It isn't, and the question is about something else.** The visitor can leave a message, which appears under “Messages” and in the group chat.
- **The visitor wants a person.** They're told that nobody is online and can leave a message.

For that last case, switch to “Away” or close the console when you leave. If an office computer stays on with the console open and set to “Available”, visitors can still ask for you at night and end up waiting three minutes for nothing. See [handing over to a person](hand-over-to-a-person.html) for the details.

Two things help the assistant give better answers at night. Put your opening hours on your website so it can quote them, and set your time zone under “Settings › Answers”. Without a time zone, “are you open today” is answered using the server's clock.

## Work through the leads in the morning

Under “Leads”, choose “To contact”, and press “Mark as contacted” once you've replied. Any leads left on the list are still waiting for a reply.

Once a week, on Monday at 01:00 UTC, the group also gets a summary of the past seven days. In the Americas, that's Sunday evening. It lists questions asked, questions answered, new leads and the unanswered question that came up most often. If a week has no questions or leads, nothing is sent. You can switch it off with “Send a summary every week”.

Leads are deleted after 90 days, or after the number of days you set under “Settings › Privacy”. Export any you want to keep longer.

## Don't put these contacts on your newsletter list

Below the field it says “Used only to answer this enquiry”, and you can't change that line. Someone who asked for a price has agreed to a reply and nothing else. In the EU, [Article 13 of the ePrivacy Directive](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02002L0058-20091219) only allows email marketing with prior consent, apart from an exception for your own customers and similar products. If you want to send offers, ask for permission in your reply and keep their answer. This isn't legal advice, and other countries have different rules.

## What Popbell doesn't do here

- It doesn't send emails to you or to the visitor. New leads are sent to a group chat or as JSON.
- You can't reply to the visitor from the group chat. Call or write to them yourself.
- It doesn't connect to a CRM. You can export leads as CSV, or have a developer forward the JSON.
- It doesn't check whether an email address or phone number is real.
- A group can receive at most eight messages of the same kind per minute. Any extra leads still appear in the console.
