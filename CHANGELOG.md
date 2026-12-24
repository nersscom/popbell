# Changelog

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
