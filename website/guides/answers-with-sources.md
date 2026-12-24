---
title: AI chatbot with sources: how visitors check an answer
description: What visitors see below an answer, how the jump to the marked sentence works, and why some sources can't be marked on a page.
group: knowledge
order: 2
updated: 2026-12-23
---
Below an answer, Popbell lists the pages it came from. Clicking one opens that page, scrolls to the passage, and marks the sentences in yellow. The visitor can read the original in a few seconds and decide whether the answer is right.

![An answer with one source, and the sentence it rests on marked in yellow on the page behind it](images/en/answer.webp)

## What the visitor sees

Each cited statement is followed by a small number. Hovering over it shows the passage in a small card, and the same number appears in the list below the answer with the page and section name.

What happens when someone clicks an entry in that list depends on where the source is:

| The source is | What happens |
|---|---|
| On the page the visitor is reading | The page scrolls to the passage and marks it |
| On another page of the website | That page opens in the same tab and the passage is marked. The conversation goes on there |
| On another address, such as a help centre | The passage unfolds in the chat. “Open original” leads to the page in a new tab |
| A file you uploaded | The passage unfolds in the chat. There is no link |

The yellow highlight disappears after about nine seconds. On a phone, the chat closes first because it would cover the page. If the answer comes from a table, only the row that was used is marked.

## How it finds the sentence

When Popbell [reads your content](train-on-your-own-content.html), it splits the text into passages. For each question, it looks up the relevant passages and gives them to the AI model, each with a number. The model has to put the passage's number after each statement. Once the answer is finished, the server compares it with those passages and picks the sentences that share the most words and numbers with the answer.

In the visitor's browser, the script then searches the page for those sentences. It ignores spaces and punctuation, and a changed word here and there doesn't matter. Your page itself isn't changed.

Prepared answers, which AI writes before anyone asks, come with their quotes attached. A program has checked that each quote appears in your text word for word.

## When nothing is marked

Sometimes the page opens with nothing marked in yellow. Here are the usual reasons:

- **The page has changed since it was read.** Press “Read again” under “Knowledge” in the console.
- **The passage is hidden**, for example in a tab that isn't open. Sections made with the HTML element `<details>` are opened automatically.
- **The source is a PDF on your website.** The browser opens the file, but the script that marks passages runs only on your web pages.
- **The source is at another web address.** In that case, the visitor's browser handles the marking, and older browsers open the page without it.

If visitors often ask about something that only appears in an uploaded file, put that text on a page of your website. Then the answer can lead there.

## Why some answers have no source

Any answer you wrote under “FAQ” is shown exactly as it is, without a source, because you are the source. The same goes for prepared answers once you have edited them. If the assistant uses your entry to answer a similar question, that entry is listed as the source.

If nothing in your content fits, the assistant tells the visitor that your website doesn't mention it and offers to take a message. The question then appears under “Unanswered” in the console.

## Check it on your own website

1. Ask a question you already know the answer to, such as your return period.
2. Click the source and check what is marked.
3. Ask about a number from a table, and then about something your website doesn't mention.

In the console, “Conversations” shows the same passages next to every answer, so you can check what visitors were told without opening each page.

## What a source doesn't prove

A source shows where an answer comes from. It doesn't show that the page is up to date or that the model understood it correctly. A model can also put the wrong number after a statement, and small models leave numbers out more often. If that happens, see [when an answer is wrong](when-an-answer-is-wrong.html) for what to do.
