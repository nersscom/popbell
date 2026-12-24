# Writing and visual style

Follow this guide whenever you change text that visitors, website owners or developers read, or the look of the console and the widget. The aim is to sound like a colleague who thinks clearly and explains something in person: no praise for the product, and no half sentences for the sake of sounding casual.

`tests/unit/style.test.ts` checks the rules marked “checked by a test”. The rest is up to review.

## Languages

English is the first language of everything public: code, comments, commit messages and guides. Chinese is the second. All texts of the console and the widget exist in both, and so do the README, the [user guide](GUIDE.md), the [deployment guide](DEPLOY.md), the [integration guide](INTEGRATE.md) and the [guide of the mini program component](../integrations/wechat-miniprogram/README.md). Their Chinese versions end in `.zh.md`. Whoever changes one changes the other as well.

## Change the structure first, then the sentences

- **Tell a process in a paragraph, list specifications.** When to use something, what to do and what comes out of it belong in one connected paragraph, not in boxes labelled “When to use it / What you do / What you get”. Tables and lists are for things that readers compare: platforms, limits, shortcuts, how long data is kept.
- **Go from simple to deep.** The README and every page begin with what this is and which problem it solves. How to use it, where data goes and what protects it come in the middle. Recovery from errors and rare limits belong in a guide or in a part that is folded away. Explain each thing in full only once, and link to it from elsewhere.
- **Headings speak for themselves.** Someone who reads only the headings of a document should understand what it says. Do not write headings without information, such as “More features”. The navigation and the page titles of the console are the exception: they are fixed nouns.
- **Do not write slogans.** A heading says what the thing is or does. These patterns make a text sound as if nobody had thought about it: a product that acts like a person (“Every Monday it reports to you”), matched pairs (“Be the visitor / Be the owner”), wordplay, and a neat closing line at the end of every paragraph. The same goes for sections that all have the same length and rhythm.
- **Answer doubts where the decision is made.** Whether a trial needs a key, how many tokens something costs, whether it can be stopped halfway, whether something deleted can be brought back: all of that stands next to the button, so that nobody has to ask.
- **Explain names we made up.** Names of parts, such as “Prep” and “Live support”, get one sentence about what they do, in the hint of the navigation and where they first appear.

## Sentences can be read aloud, and they are complete

- Read it aloud. Change every sentence that you would not say to someone in person. That includes officialese, sentences that sound translated, and invented words.
- Do not leave out who does something, the condition or the consequence just to be shorter. If a reader would ask “who?”, “why?” or “and then?”, put the answer in. Be as short as you can, but completeness comes first.
- A hint does not repeat its heading. It only adds the scope, the reason or the condition. If there is nothing to add, leave it out.
- An error message says three things: what happened, whether what was typed is still there, and what to do next.
- Write Chinese and English each in its own right. The facts are the same, while word order and sentence breaks follow the habits of each language. Do not translate sentence by sentence.
- No exclamation marks (checked by a test).
- No empty words (checked by a test). In English: seamless, effortless, empower, unlock, supercharge, streamline, all-in-one, next-gen, elevate. In Chinese: 无缝, 赋能, 一站式, 新一代, 极致, 闭环, 神器, 解放双手. The Chinese words 生态 (ecosystem), 体验 (experience) and 方案 (solution, plan) are fine only when they name something concrete, as in 价格方案, a price plan.
- Examples are specific. The example website in this repository is a fictional shop for coffee roasters called Gulu Roast, in Chinese 咕噜焙. Do not write John Doe, Acme or Lorem ipsum (checked by a test).

The same paragraph in three ways:

> No: The intelligent preparation engine lets your knowledge flourish and builds a professional knowledge base with a single click.
>
> No: When to use it: you have documents. What you do: press “Start preparing”. What you get: questions and answers.
>
> Yes: Once your website has been read, press “Start preparing”. AI lists what visitors are likely to ask and writes the answers from your text. What the text leaves unclear or contradicts is left to you.

### Chinese copy

The Chinese texts of the product follow the same rules, and a few that only make sense in Chinese:

- Avoid 公文腔, the tone of official documents, and 翻译腔, sentences that follow English word order. The three ways above, in Chinese:

  > No: 智能备课引擎全面赋能知识沉淀，一键打造专业知识库。
  >
  > No: 什么时候用：有了文档。你要做的：点“开始备课”。得到的：问答。
  >
  > Yes: 网站内容读进来以后，点“开始备课”，AI 会把访客可能问的问题列出来，对照原文写好答案。原文没写清楚或互相矛盾的，会留给你定。

- The person who asks is always 访客, never 用户 (user) or 客户 (customer). An exchange is a 对话, never a 会话. A model is 接入, never 连接 or 配置. A lead is a 线索, never a 商机 or 潜客.
- Names of buttons and pages stand in Chinese quotation marks: “开始备课”.
- Chinese texts use full-width punctuation. The full-width exclamation mark counts as an exclamation mark too.

## One thing has one name

When you point to a button or a page, use the exact words that are printed there: in English with the same capital letters, in Chinese inside “”.

| English | Chinese | What it is |
|---|---|---|
| visitor | 访客 | Whoever asks on the website. Not a user or a customer |
| assistant | 助手 | The AI in the widget that answers |
| AI model | 大模型 | The language model that writes answers and prepares. You connect one, in Chinese 接入 |
| conversation | 对话 | What one visitor asked and was answered |
| Prep | 备课 | AI reads the content, lists questions and writes answers; people only deal with what it cannot settle |
| Needs you | 需要你定 | The questions that Prep leaves to a person |
| knowledge base | 知识库 | Everything the assistant can use |
| FAQ | 常见问答, in short 问答 | Pairs of a question and its answer. When one matches, no model is called |
| unanswered questions | 未答问题 | What visitors asked and the knowledge base does not answer |
| live support | 接待 | A person talks to visitors from the console |
| lead | 线索 | Contact details left after a question about prices, custom orders, stock or a trial |
| message | 留言 | Contact details and a question that visitors leave in any other case |
| owner, editor, agent | 管理员、编辑、客服 | The three roles in the console |
| evidence | 依据 | The passage of your text that an answer rests on |
| API key | API 密钥 | Lets a program use the console's functions in place of a person |
| AI agent | AI 智能体（Agent）, then 智能体 | The program that works with such a key. Never just “agent”: that is a role in the console |

Engineering terms such as chunking, retrieval, session token and SSE appear only in documents for developers.

## The interface stays quiet

- **Two colours in the console have a role.** The dark green “blackboard” is only for the navigation. The yellow of a highlighter always means “look here”: the passage an answer rests on, or something that waits for a person. It is the same yellow that marks passages on the visitor's page. Do not use it for decoration or as the background of buttons. Everything else is a light background, white surfaces, 1px dividing lines and one green accent. Red and amber are only for real errors and warnings.
- **The widget takes its colour from the website.** Its own colours are neutral, except for the yellow that marks a passage.
- No gradients as decoration, no glow, no frosted glass.
- **Corners (checked by a test for the console):** small labels 4px, buttons and fields 6px, cards, lists and dialogs 8px, through `--r-s`, `--r` and `--r-l`. Round avatars, switches and thin progress bars are exceptions. The widget floats above other people's websites: its panel, launcher, speech bubbles and question field have 12px, buttons and cards inside it 8px, and small inline pieces 4px.
- **Layers:** use space, alignment and dividing lines first, and do not put a card with a border inside another card. Only what really floats has a shadow: menus, dialogs, notices and the widget.
- **Buttons:** at most one solid main button per section. The others are outlined or plain text.
- **Sizes** in the console come from the lists in `src/admin/styles/base.css`: text of 12, 13, 14, 16, 20, 24 or 32 px, and gaps of 4, 8, 12, 16, 24, 32 or 48 px.
- **Drawings** in the console carry no words, so they need no translation. What they mean stands next to them.
- **Moving pictures** show what the program really does, stop by themselves, can be played again, and are a still picture for people who have asked their system for less motion.
- **Pictures** show the part of the screen that the text is about, at a size at which it can be read. On a phone that is a picture of the phone view.
- **The website** follows the same rules, with these additions:
  - Every section answers one doubt of somebody who chooses a support chat, with one statement as its heading and about 40 words of text (70 characters in Chinese). The details are on `details.html` and `details.zh.html`, linked from where the doubt comes up.
  - Each section shows what it says: a real screen or a diagram, and no photographs or pictures for decoration. Screens are taken from the running product by `scripts/pictures.mjs`, never drawn, and stand in a plain window or a plain phone. The first screen is the exception: it plays the jump to the marked sentence as a small demonstration in HTML, next to the real ask box.
  - Numbered marks are HTML, and so is the text they belong to. A mark is a yellow square, because the yellow means “look here”. It stands outside the picture on its left or right edge, on a phone always on the left, and a thin line leads from it to the thing it means. It never lies on text or on a control: `scripts/pictures.mjs` measures the places, writes them to `website/images/points.css` and stops if the line would cross something. The same file holds the shape of each picture, because the script ends a picture where no line of text is cut.
  - On a phone each section shows one picture, and it is the phone view. The wide screens of the console, the notes that belong to them and the 102 squares are left out there.
  - Diagrams are HTML and CSS in the colours of the page: thin lines, square boxes with a label on the edge, numbers along the way, and the yellow only on the step to look at. On a phone a diagram is arranged anew in one column and not made smaller.
  - Latin text is set in Inter (`website/fonts/`, under the SIL Open Font License, 47 KB). Chinese is set in the fonts of the system, and long Chinese headings say with `<wbr>` where they may break.
  - Corners are at most 8px (checked by a test). The page makes no request to another host.
- **Labels and numbers:** a label stands for a state that matters, and one entry does not collect several. No tiles, charts or progress bars without real data behind them.
- **Icons:** only the line icons in `Icon.tsx`, all of the same weight, and only where they help the eye. No emoji in the interface (checked by a test).
- Body text meets the contrast of WCAG AA. Everything works at a width of 380px, with the keyboard and with a screen reader. Look at it in light and in dark.

## Before you commit

1. Go through structure, sentences and looks, and change the structure first.
2. Read every sentence aloud and look for thoughts that stop halfway.
3. Look at both languages, at the width of a phone, and in light and dark.
4. Run `npm run check`.
