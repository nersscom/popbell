# Changelog

## 0.9.2

- Website: a button leads back to the top of a long page, also after a jump from the menu to a part of it.
- Website: the title of the English guide to a screen in a shop no longer stands in quotation marks.
- The deployment guide names an image that exists. The command for running only the image asked for 0.8.0, which was never published.

## 0.9.1

- Short questions in another language, such as “¿Cómo lo instalo?” on a Chinese website, are no longer turned away as if they had nothing to do with the website.
- The chat page shows nothing of the last conversation once the browser has deleted what it stored. This matters on a screen that customers of a shop share. [A new guide](https://popbell.dev/guides/chat-on-a-shop-screen.html) explains how to set one up.
- The console asks before you leave a page with a new API key on it, also at the very moment the key appears.
- The README and the website say more clearly what Popbell is for, how long it takes to get a small website online, and how an AI agent can install it.

## 0.9.0

0.8.0 was not published on its own, so this release brings its changes as well: API keys and a guide for AI agents, events for monitoring, reports for any period, and a chat window that shows it is working. [The changelog](https://github.com/nersscom/popbell/blob/main/CHANGELOG.md) lists them under 0.8.0.

- **Better answers for visitors who write in another language**: a question is first put into the language of your website and then looked up. Before, a French or German visitor of a Chinese shop could be told the price of the bundle instead of that of the product. Answers name the currency and keep limits such as “mainland China only”.
- Answers come in the language of the question more reliably. Portuguese is no longer taken for Italian, Arabic no longer answered in English, and traditional Chinese no longer in simplified characters.
- Search finds words in Vietnamese, Thai and Hindi. Thai pages have to be read again for this.
- Messages in the group chat and the weekly summary now follow the language of your team, and no longer that of the visitors.
- The chat window marks the language of each message for screen readers, and shows numbers and links correctly inside text that is written from right to left.
- Popbell can be extended by an add-on in a directory of its own. `docs/ARCHITECTURE.md` describes how. Without one, nothing changes.
- On a website with many pages, Prep gives each page its share of the 600 questions. Before, the first pages used them up, and the last ones were not read.
- An answer by Prep keeps its source when you change a few words of it, or pick one of the versions that Prep offers. It loses the source when your answer has another figure or another meaning.
- The guide for AI agents says which pages are worth reading and what to write in addition, and what Prep costs on a larger website.
- After the upgrade, stored answers are written once more when somebody asks again.

## 0.8.0

This version was not published on its own. Its changes come with 0.9.0.

- **API keys for AI agents and scripts**: with a key, an AI agent of your choice can look after the console in place of a person: collect and upload material, run Prep, work through what it leaves open, answer unanswered questions, change settings and read the numbers for a report. A key has one of the three roles, an end date and, if you like, a list of IP addresses it may be used from. It is shown once, when it is made, and the server keeps only a hash of it. Keys, passwords and owner accounts stay with people. The new page “API keys” is for owners.
- **A guide that an AI agent can work from**: every Popbell server has it at `/agent.md`, in Chinese at `/agent.zh.md`. It describes every request with its answer, and in detail how to prepare good material for Prep.
- **Events for unattended monitoring**: `GET /admin/api/events` tells a program what has happened since it last asked, each thing once: leads, messages, visitors who ask for a person, bad ratings, unanswered questions, a failing model, a finished Prep. The key of an “Agent” is enough for most of it, and asking changes nothing.
- **Reports for any period**: the overview takes a first and a last day, and also has figures by channel, by kind of answer and for live support.
- **Reading only a part of a website**: a program can name the paths to read or leave out, such as `/en/`, or up to 200 single pages. The choice is kept for later readings.
- **Links for your own documents**: a document that was typed in or uploaded can be given the address of a page, and sources then link to it.
- **Trying out questions without leaving traces**: `POST /admin/api/sites/:id/try` answers as a visitor would be answered, without a conversation, an unanswered question or a change in the statistics.
- **The chat window shows that it is working**: three moving dots appear as soon as a question is sent, and a text says what is being done. After 8 seconds it says that this takes longer than usual, after 20 seconds that the visitor can wait, stop or leave a message. When an answer stalls halfway, the dots show that it goes on. The ask box and the mini program do the same.
- The activity list also names changes to existing answers and content, and the key that made a change.
- On websites in two languages, a question like “What is FlowMic?” no longer gets the prepared answer of the other language.
- Answers written by Prep keep code such as `<script>`, and an answer that has lost its code is never published.
- While visitors ask, or while the model fails, Prep works more slowly and leaves the model to them.
- When changed content is read again, Prep is told the questions it already has, so that it writes fewer of them twice.
- On a console without https, “Copy” in a dialog said “Copied” but copied nothing. This also concerned invitation links.
- The website of Popbell is now at <https://popbell.dev> instead of `popbell.nerss.dev`.
- After an upgrade with Docker by unpacking a new release, the image no longer keeps the old `package.json`. The program itself was always the new one.

## 0.7.2

- Popbell recognises more ways of asking about prices, stock, bookings, trials and offers, and so asks more of the visitors who may want to buy for their contact details.
- The console, the notifications and the guides now say that a lead or “May buy” is a guess from the words a visitor used, and not a fact.
- The answers and settings of the websites that come with Popbell are updated with each release. Whatever you have changed, switched off or deleted stays as it is.

### Security

The code was reviewed as a whole for this release. These are the changes that came out of it:

- When someone is made an owner, links for choosing a password that were created for them before no longer work.
- A signed-in visitor whom your team has blocked can no longer lift the block by deleting the conversation.
- An answer with a very long run of spaces in a heading or a table no longer freezes the page.
- A page made for the purpose can no longer stop the server while the installation is checked, or use the built-in browser to send large amounts of data.
- An API key with a line break in it is refused, and no longer appears in the log.
- Exported spreadsheets also protect cells that begin with spaces or full-width characters before a formula sign.
- Looking at the trial console can no longer interrupt a backup that is being made.
- The release archive never includes the Compose file of whoever packs it, and the log contains no control characters.

## 0.7.1

- When every AI model is down, questions that the search finds nothing for now appear under Unanswered questions.
- A question that failed and was asked again no longer appears twice after the page is reloaded.
- Stopping or restarting the server waits at most 3 seconds, instead of 8, for an AI model that has not begun to answer.
- When the Chrome that reads pages crashes, the next page waits until it has been cleaned up.
- In Prep, the number keys of a question work as soon as the numbers are shown.

## 0.7.0

The first public release.

- **Answers from your own content**: Popbell reads your website and the Word, Excel, PowerPoint, PDF and image files you upload. Every answer names the passage it rests on, and a click on it marks the passage on the page. Without an AI model it answers from the FAQ and by quoting your pages.
- **One conversation on the whole website**: it goes on from page to page and across tabs, in a small window, a large one or a sidebar. Each page suggests questions of its own.
- **Prep**: AI lists what visitors are likely to ask, writes the answers from your text and checks them twice. What the text leaves open is listed for you.
- **Leads**: whoever asks about prices, stock or large orders is asked for contact details.
- **Live support**: your team takes over conversations in the console. When nobody is there, visitors can leave a message.
- **Notifications** to WeCom, DingTalk, Feishu, Lark, Slack or a program of your own, and a summary every Monday.
- **AI models**: Claude, and services with an OpenAI-compatible interface such as OpenAI, DeepSeek, Gemini, Qwen and Ollama. One or two backup models answer when the first one fails.
- **Limits and protection**: limits per conversation, address and website, daily token budgets, a calculation in the browser that slows scripts down, and masking of the usual phone number and email formats.
- **More places to ask**: a chat page for links, QR codes and apps, an ask box inside a page, a component for WeChat mini programs, and samples for iOS, Android, HarmonyOS, Flutter and React Native.
- **One command to install**: `./start.sh` with Docker or with Node, with HTTPS, backup and restore.

The widget and the console are available in English and Chinese.
