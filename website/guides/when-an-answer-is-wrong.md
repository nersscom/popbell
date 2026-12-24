---
title: AI chatbot gives wrong answers: find, correct, prevent
description: How to find wrong answers from your website's chatbot, fix them so they stay fixed, make them rarer, and know who is responsible.
group: knowledge
order: 3
updated: 2026-12-23
---
Look at the source of the wrong answer first. If the page it came from is wrong, correct the page. If the page is right and the AI misread it, write the correct answer yourself as an FAQ entry. Both take a few minutes. You can make wrong answers rarer, but no system that uses a language model can rule them out.

## Find the wrong answers

Open “Conversations” in the console and choose the “Not helpful” filter. It shows every conversation where a visitor gave a thumbs-down. Next to each answer, you'll see the passages it's based on and a label showing whether it came from the AI model, the FAQ, or a quoted passage.

Most visitors don't rate answers, and someone who gets a wrong answer often doesn't realize it. Read through some unfiltered conversations as well, every week at first. Search for words that cost money when an answer is wrong, such as “refund”, “price”, “warranty”, and “delivery”.

You can also test it yourself. Press “Try a question”, set the page the visitor is on, and ask. The answer is the same one a visitor would get.

## Correct it where the mistake is

**The page is wrong or out of date.** Correct it on your website, then press “Read again” under “Knowledge”. If the text comes from an uploaded file, upload the new version under the same name.

**Two pages say different things.** The AI might pick either one. Correct the wrong one, or delete the old content from the knowledge base. An outdated PDF is a common cause.

**The page is right, but the answer isn't.** Write the answer yourself. Below an answer rated “Not helpful”, or where an answer is missing, you'll see “Add an answer”. For anything else, go to “Knowledge › FAQ” and press “Add an entry”.

**The answer was prepared by AI.** Those entries are labeled “Prepared by AI” in the FAQ. Edit the text and save it. From then on, the entry is yours, and Prep leaves it alone.

## Make sure that the correction works

Your entry is used word for word when a visitor asks the same question, apart from polite phrasing and filler words. “Please tell me, how long does shipping take?” matches “How long does shipping take?”. “When will my order arrive?” doesn't. For a question like that, the AI model answers and only sees your entry as one passage among several.

Add the other ways visitors ask this under “Other phrasings”, one per line. Then press “Try a question” and ask it in three different ways. If one of them still gets a wrong answer, there's usually a passage in your content that supports it.

## Tell the visitor

If the visitor left contact details, you'll find them under “Leads” or “Messages” and can write to them. For 24 hours after the last activity, you can also [step into the conversation](hand-over-to-a-person.html) from the console. They'll see your message if they're still on your website or come back to it. If they didn't leave contact details and don't return, you can't reach them.

## Make wrong answers rarer

- Run [Prep](train-on-your-own-content.html) and settle everything under “Needs you”. Many contradictions in your text turn up there before a visitor finds them.
- Write your own FAQ entries for prices, returns, and warranty. No model is involved when the question matches.
- Under “Settings › Answers”, you can give instructions such as “Never promise a delivery date”. The model usually follows them, but they aren't a guarantee.
- [Use a stronger model](connect-an-ai-model.html). Models below 7B mistake similar content for the answer more often.
- Keep “Let visitors talk to a person” switched on so there's always a way out.

## What Popbell does by itself, and where that ends

The model is only allowed to answer from the passages it's given, and it has to say so when the answer isn't there. [Every answer shows its source](answers-with-sources.html). Answers prepared in advance are checked twice before they're published. When the original text changes, they're taken down.

An answer the model writes while the visitor waits doesn't go through those two checks. It can misread a condition, combine two rules that don't belong together, or leave out an exception. Showing a source below it doesn't change that. That's why the chat window says “Written by AI, can be wrong”.

## You are responsible for what it says

In 2024, a tribunal in British Columbia, Canada, decided a case where Air Canada's chatbot gave a customer wrong information about refunds. The airline argued that it wasn't liable for what the chatbot said. The tribunal didn't accept that: the chatbot was part of the airline's website, and the airline was responsible for the information on it. The passages are quoted in [this article by a lawyer](https://barrysookman.com/2024/02/16/moffatt-v-air-canada-a-misrepresentation-by-an-ai-chatbot/) (read on December 23, 2026).

Other countries may decide differently, and this guide isn't legal advice. Plan as if a customer could hold you to every answer. For questions where a mistake would be expensive, let a person reply.
