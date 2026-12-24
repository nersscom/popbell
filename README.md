# Popbell

English | [中文](README.zh.md)

Popbell is a support chat for your website. Visitors ask, and AI answers from your own pages.

Your website probably already says what shipping costs, how long delivery takes and whether something can be returned. Visitors just don't always find it. With Popbell they can ask on any page and get an answer within seconds. A click on the source takes them to the sentence it came from. If they ask about prices or a large order, Popbell also asks for their contact details so that you can follow up.

It is open source and runs on your own server, as one Node process with one SQLite file. You choose the AI model. Without one, Popbell answers from your FAQ and by quoting your pages.

![The guide of the demo shop, in the corner the small window that answers a visitor. The sentence behind the answer is marked in yellow on the page.](website/images/en/clip.webp)

You can try it without installing anything. Ask questions as a visitor of the [demo shop](https://popbell.dev/demo/), or see the owner's side in the [trial console](https://popbell.dev/try/?lang=en) with the name `guest` and the password `popbell-guest`.

## Run it on your own computer, without a model key

You need Node 22 (22.20 or later), 24 (24.7 or later) or 26.

```sh
git clone https://github.com/nersscom/popbell.git && cd popbell
npm ci
npm run demo
```

The terminal prints the address of the demo shop, by default <http://localhost:8787/demo/>, and a one-time link. Open the link and choose a password to get into the admin console. Without a model, Popbell answers from the prepared FAQ and by quoting the pages.

## Install it on a server and add one line to your website

Take a Linux server with Docker, point a domain at it, open ports 80 and 443, and run:

```sh
git clone https://github.com/nersscom/popbell.git && cd popbell
./start.sh popbell.example.com
```

It checks the machine, gets an HTTPS certificate and prints a link where you choose the password for the console. If nginx or another web server already runs there, use `./start.sh --behind-proxy https://popbell.example.com`. Without Docker, use `./start.sh --no-docker --behind-proxy https://popbell.example.com`; HTTPS is then up to your own web server. To upgrade later, put the new version in place and run `./start.sh` again. The [deployment guide](docs/DEPLOY.md) covers every step, backups and what to do when something goes wrong.

Enter the address of your website in the console. Popbell starts to read the site and gives you one line of code:

```html
<script src="https://popbell.example.com/popbell.js" data-site="YOUR_SITE_ID" async></script>
```

Put it before `</body>` on every page. If your website uses a template or a website builder, once in the shared footer is enough. The [integration guide](docs/INTEGRATE.md) shows how it is done in WordPress, Shopify, apps and WeChat mini programs, and what to do without a website.

## Where the answers come from, and what happens when there is none

Popbell reads your web pages, and the Word, Excel and PDF files and images that you upload. Before you go live, you can run Prep: AI lists what visitors are likely to ask and writes each answer from your text. Every answer is checked twice: a program compares its quotes and numbers with your pages, and then the model goes through it sentence by sentence. Questions that your text doesn't answer, or answers in two different ways, are listed for you, and you pick one version or add a sentence. For the demo shop, AI answered 95 of 102 questions.

![The Prep page of the console, with questions that have an answer and a few that wait for a person](website/images/en/prep.webp)

If a visitor asks for a person, someone on your team can take over the conversation in the console. If nobody is available, or nobody picks up within 3 minutes, the visitor is asked to leave a message. Your team's answers are saved as suggestions, and once you confirm one, it becomes part of the knowledge base.

When someone asks about prices, custom orders, stock or a trial, a field for an email address or a phone number appears below the answer. The leads are listed in the console and announced in your Slack, Lark, DingTalk or WeCom group. Once a week, the group also gets a summary of the last seven days.

![A visitor asks what a machine costs. Below the answer there is a field for contact details.](website/images/en/lead.webp)

Somebody has to look after all this every week. You can do it in the console, or make an API key and let an AI agent of your own do it: prepare material for Prep, add missing answers, or report how many questions and leads there were. You choose what the key may do, from which addresses it works and when it ends. The [guide for AI agents](docs/AGENT.md) tells the agent how, and your server also has it at `/agent.md`.

The [user guide](docs/GUIDE.md) describes each part with its options and limits.

## Cost, data, and what it can't do

- **The software is free.** It's under the MIT license, including for commercial use, with no fee per visitor or team member. You pay the provider of the AI model directly. You can set a limit per day in the console, and once it's used up, Popbell answers from the FAQ and by quoting your pages.
- **The data stays on your server.** If you connect an AI model, each question goes to the provider you chose, together with matching passages of your content and the last few messages. If the visitor is on a page Popbell hasn't read, such as an order page, part of its text can go along; keep parts out of it with [`data-popbell-ignore`](docs/GUIDE.md#privacy-limits-and-protection). Email addresses, card numbers and the usual phone number formats are masked first, but names and postal addresses aren't. With a model on your own machine, Popbell sends no question to a provider. An AI agent with an API key passes on what it reads to its own model.
- **AI models make mistakes.** That's why answers come with their sources. You can also write the right answer as an FAQ, and Popbell uses yours from then on.
- **It only answers questions.** It can't place or change an order, or track a parcel.
- **It runs on a single server.** It isn't meant for websites with so many visitors that several machines have to share the work.
- **Scripts that ask questions are hard to keep out completely.** There are limits for each conversation, each IP address and the whole website. In the worst case, a script uses up that day's limit. The model costs nothing more for answers that day, but real visitors get only FAQ answers and quotes from your pages until the next day.

## Connect an AI model

Enter it under "AI model" in the console. Popbell works with Claude and with services that have an OpenAI-compatible interface, such as OpenAI, DeepSeek, Gemini, Qwen, and Ollama on your own machine. You can also use environment variables:

```sh
POPBELL_LLM_BASE_URL=https://api.deepseek.com
POPBELL_LLM_MODEL=deepseek-flash
POPBELL_LLM_API_KEY=...
```

If you add a second model as a backup, it answers whenever the first one is down. The [user guide](docs/GUIDE.md#connecting-an-ai-model) has more examples and says what a model needs to be able to do.

## Documentation

- [User guide](docs/GUIDE.md): Prep, leads, handing over to a person, roles, API keys, limits, the JavaScript API, environment variables
- [Deployment guide](docs/DEPLOY.md): reverse proxies, upgrades, backup and restore, troubleshooting
- [Integration guide](docs/INTEGRATE.md): websites, the chat page, apps, WeChat mini programs, signed-in visitors
- [Guide for AI agents](docs/AGENT.md): how an AI agent works in the console with an API key, and how it prepares good material
- For developers: [architecture](docs/ARCHITECTURE.md), [HTTP API](docs/API.md), [writing and visual style](docs/STYLE.md), [contributing](CONTRIBUTING.md)

If you find a security problem, please report it as described in [SECURITY.md](SECURITY.md) and don't open a public issue.

## Development

```sh
npm run dev      # builds on every change and starts with the demo website; may read private network addresses
npm run check    # types, code style, unit tests
npm run build && npm run test:e2e   # needs Google Chrome
node scripts/mock-llm.mjs --port 8790   # a fake model that costs nothing, see the top of the file
```

Maintained by Nerss Digital Intelligence · [Website](https://popbell.dev) · [MIT license](LICENSE)
