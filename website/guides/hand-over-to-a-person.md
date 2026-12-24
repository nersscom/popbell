---
title: Chatbot to human handoff: how a person takes over
heading: How a person takes over from the chatbot
description: What the visitor sees when they ask for a person, how you take over the conversation in the console, and what happens when nobody is available.
group: daily
order: 2
updated: 2026-12-23
---
A visitor presses “Talk to a person” or types that they want one. Anyone set to “Available” in the Popbell console hears a sound, presses “Take over” and answers in the same chat window. If nobody is available, or nobody responds within three minutes, the visitor is asked to leave a message.

## Make yourself available

Open “Live support” in the console and switch from “Away” to “Available”. You stay marked as available only while the console is open in a browser. You can work on any page of the console, or in another window, and still hear a sound when someone asks for a person.

Press “Allow notifications” the first time, so the browser also shows a notification when another window is in front. Browsers only allow this on HTTPS pages.

If a colleague only talks to visitors, invite them under “Team” with the role “Agent”. They can see conversations, leads and messages, and can't change settings. The name on their account is the name visitors see. An account without a name shows up as “Support”.

## What the visitor sees

While someone is available, “Talk to a person” appears in the chat window menu and below every answer where the assistant had to pass. Once the visitor presses it, they see “Connecting you to a person”, along with how many people are ahead of them if there are any. They can start typing their question right away.

When you take over, the chat says “Mia joined the conversation”. From then on, you reply and the assistant stays quiet. The visitor can move to another page on your website without losing the conversation.

## Take over the conversation

Waiting visitors appear at the top of “Live support”, showing their question, the page they are on and how long they have waited.

![Live support with one visitor waiting and one talking to a colleague](images/en/live.webp)

After you press “Take over”, you can read everything said so far, so the visitor doesn't have to repeat anything. “Draft with AI” puts a suggested reply from your knowledge base into the box, along with the passages it rests on. It isn't sent until you press “Send”.

You don't have to wait to be asked. If you spot an answer going wrong in “Conversations”, you can take over there up to 24 hours after the visitor's last message. If the visitor has already closed the page, they'll only see your reply when they come back in the same browser.

Press “End” when you are done. The assistant then starts answering again and knows what you told this visitor. When your replies give clear answers, Prep suggests them so you can [add them to the knowledge base](train-on-your-own-content.html).

## Nobody is available

| Situation | What happens |
|---|---|
| Everybody is “Away” or has closed the console | “Talk to a person” isn't offered. If the visitor writes that they want a person, they are asked to leave a message |
| Somebody is available but doesn't react | After three minutes, the visitor is asked for an email address or phone number |
| You close the console during a conversation | After two minutes, the assistant answers again |
| Neither side writes anything | After 30 minutes, the conversation goes back to the assistant |

Messages are listed under “Messages”. If you have a [notification address](leads-and-after-hours.html), they also go to your Slack or Lark group, along with alerts when a visitor is waiting.

## Can I answer from my phone?

There is no app for iPhone or Android. The console works in a phone browser, but phones stop pages running in the background. When you switch to another app, you are marked as away shortly afterwards and won't hear anything.

One setup works if you have a computer that stays on: leave the console open there and set to “Available”. When a visitor asks for a person, the group chat on your phone gets a message with a link. Open it, sign in and take over. You have three minutes from the moment the visitor asked. Without an open console, visitors can't ask for a person, and the group only gets the messages they leave.

## What it can't do

- You can't reply from Slack, Lark, WhatsApp or by email. Replies are written in the console.
- Conversations aren't distributed among colleagues. Whoever presses first gets the visitor, and only an owner can take a conversation away from a colleague.
- There are no working hours to set. You switch to “Away” yourself.
- There are no tickets, phone support or file transfers.

If you don't want live conversations at all, switch off “Let visitors talk to a person” under “Settings › Reaching a person”. Visitors can still leave a message.

What visitors write to you is stored in full while the conversation is open, so you can read an order number or a phone number. Once it ends, email addresses, phone numbers and card numbers are masked. You can read more in [where visitor data goes](where-visitor-data-goes.html).
