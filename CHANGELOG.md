# Changelog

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
