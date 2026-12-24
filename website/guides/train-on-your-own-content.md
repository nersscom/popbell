---
title: Train an AI chatbot on your own website and documents
description: How Popbell reads your pages and files, writes answers from them and leaves gaps to you, and what to do about pages that need JavaScript.
group: knowledge
order: 1
updated: 2026-12-23
---
Enter your website address, upload any files that aren't on it, and press one button to have AI write answers from both. Anything your text doesn't settle comes back as a list, and one line per question is enough. No model is trained in the technical sense: whenever a visitor asks a question, Popbell finds the matching passages in your text and has the model answer from them.

You need a [running Popbell server](install-on-your-server.html). Reading works without an AI model, but writing answers in advance requires [one connected](connect-an-ai-model.html).

## Let it read your website

If you entered your address while setting up Popbell, it has already read up to 500 pages. If your website has more, “Knowledge” in the console says how many were left out: press “Read again” and enter a higher limit. The server follows links and your sitemap, and skips anything excluded by `robots.txt` or a `noindex` tag. PDF, Word, Excel and CSV files that your pages link to are read as well.

When it finishes, the list shows every page with its character count. Open two or three and compare them with the live page. Three things are often missing:

- **Text in the footer or sidebar.** These parts repeat on every page, so they're left out. If your opening hours appear only in the footer, put them on the contact page too.
- **Text inside images.** A price list saved as an image on the page won't be read. Upload the image as a file, or type the prices into the page.
- **Pages behind a sign-in.** The server visits your website the same way a visitor who isn't signed in does.

A help centre on another domain isn't read automatically. If your pages link to it often, the “Prep” page will ask later whether you want to read it too.

## Upload what isn't on the website

Drop the files into the same list, or press “Upload files”. Each file can be up to 10 MB.

| File | What to know |
|---|---|
| Word, Excel, PowerPoint | Save old .doc, .xls and .ppt files in the new format first |
| PDF, Markdown, TXT, HTML, CSV | Read directly |
| Images and scans | Need a model that can read images. Numbers that aren't legible are left out |

Everything you upload can end up in an answer to a visitor. Leave out purchase prices and internal notes. To replace a file, upload the new one under the same name.

If your facts are spread over emails, old price lists and people's heads, an [AI agent with an API key](let-an-ai-agent-run-it.html) can turn them into documents and upload them. That guide also lists what the material should contain, which is worth reading if you write it yourself.

## Let AI write the answers

Go to “Prep” and press “Start preparing”. AI reads everything, lists what visitors are likely to ask, and writes an answer to each question from your text. Then every answer is checked. A program compares its quotes, numbers and dates against your text, and the model reviews it once more in a fresh conversation. Answers that pass both checks are published.

![The Prep page after a run: 102 questions, 95 of them answered from the text, 7 left to the owner](images/en/prep.webp)

The picture shows our English demo shop with 6 pages. A Qwen4 35B model on our own server took 10 minutes and about 350,000 tokens. Your numbers will vary depending on the amount of text and the model you use. Prep has its own daily token budget under “Settings”. When that runs out, Prep pauses and picks up again the next day.

## Answer what it leaves to you

Under “Needs you”, you'll find the questions Prep didn't publish, along with the reason for each:

- **Conflicting:** two places in your text say different things. Pick the right one, and correct the wrong page as well.
- **Not in your text:** visitors are likely to ask it, but your website doesn't say. Write one line, or press “No answer needed”.
- **Not certain:** there is an answer, but it didn't pass the check. Publish it as it is, or edit it.

Anything you write or edit stays yours, and Prep won't overwrite it. That also means you have to update it yourself when a price in it changes.

Add the questions you already answer by email every day under “Knowledge › FAQ”, either one by one or as a CSV file. When a visitor asks the same question, they get your exact wording and no model is called.

Then press “Try a question” and ask the way your visitors do. Each answer shows [the passage it came from](answers-with-sources.html).

## Pages that need JavaScript

On some websites, mostly single-page apps built with React, Vue or Angular, the server sends an almost empty page and a script fills in the text. These pages aren't read at first, and “Knowledge” tells you how many there are. To read them, the server needs a browser. With Docker, run this in your Popbell folder:

```sh
./start.sh --browser
```

This switches to an image that includes Chromium, which is several hundred MB larger. Plan for 2 GB of memory. Then press “Read again”. Without Docker, the steps are in the [deployment guide](https://github.com/nersscom/popbell/blob/main/docs/DEPLOY.md#pages-that-need-javascript).

## Keep it up to date

Popbell re-reads a page it already knows when a visitor opens it and it hasn't been read for more than a day. If you change a price, press “Read again” so the new price takes effect right away. As soon as the sentence behind a prepared answer disappears from your text, that answer stops being used, and the next run rewrites it. Uploaded files don't update on their own, so an old price list stays in use until you replace it.

## What it can't read or know

- Live data, such as stock levels or order status. It only knows what's written in your text.
- Pages that load their text with POST requests, even with the browser enabled.
- More than 600 prepared questions for a website, or 80 for a single document. For a very long document, Prep only reads about the first 90,000 tokens.
- Which of two pages that contradict each other is right. Someone who knows the business has to decide.
