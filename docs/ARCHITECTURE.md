# Architecture

One Node process, one SQLite file, one line of code on the website. There is no Redis, no vector database and no message queue.

```
Visitor's browser                       Popbell process                       Outside
┌───────────────┐  /popbell.js     ┌──────────────────────────────┐
│ Web page      │◄─────────────────│ static files                 │
│  └ widget     │  /v1/* (SSE)     │ guard → chat → knowledge     │──► LLM (optional)
│   Shadow DOM  │◄────────────────►│           └──► llm           │──► embeddings (optional)
└───────────────┘                  │ crawler (browser, optional) ─│──► your website
Staff ────────────  /admin ───────►│ admin API                    │
                                   │ SQLite (FTS5 + vector BLOBs) │
                                   └──────────────────────────────┘
```

## Directories

| Path | What it does |
|---|---|
| `src/shared/api.ts` | Types and default settings shared by widget, console and server |
| `src/server/contracts.ts` | Interfaces between the parts of the server |
| `src/server/db/` | Opening the database, migrations |
| `src/server/security/` | Tokens, proof of work, rate limits, protection against SSRF, encryption, accounts and sign-in of the console |
| `src/server/knowledge/` | Extracting text, reading files and images, chunking, tokenising, hybrid search, the crawler |
| `src/server/knowledge/browser/` | Reading pages that need JavaScript with Chrome |
| `src/server/llm/` | Anthropic and OpenAI-compatible APIs, one model for answers with up to two backups and one for Prep, which can be changed while the server runs |
| `src/server/prep/` | Prep: finds questions in the content, writes and checks answers, leaves the rest to people |
| `src/server/chat/` | The way of an answer, resuming streams, suggested questions, the answer cache, the notification address |
| `src/server/live/` | Conversations with staff: queue, taking over, delivering messages, ending |
| `src/server/channels/` | Where the assistant is used: a record of it, the check of the line of code, signed-in visitors, domain verification files |
| `src/server/summary.ts` | The weekly summary for the notification address |
| `src/server/extension/` | Places where an add-on can take part: loading it, its hooks and its routes |
| `src/server/routes/` | The widget API `/v1`, the chat page `/chat` and the admin API `/admin/api`. `permissions.ts` is the only table of roles and permissions |
| `src/widget/` | The widget and the chat page, without a framework |
| `src/admin/` | The console, with Preact |
| `src/server/seed.ts`, `demo.ts`, `website.ts` | Websites that the server brings along: they are read from its own files, with a few FAQ entries |
| `src/server/shipped.ts` | Brings the answers and settings of those websites up to the installed release, and leaves alone what the owner has changed, switched off or deleted |
| `src/server/trial/` | The trial console at `/try/`, and the examples it shows |
| `demo/` | The demo website, in English at `/demo/` and in Chinese at `/demo/zh/` |
| `website/` | The website of this project, <https://popbell.dev> |

## What happens to a question

1. **Admission**: `Origin`, conversation token and length are checked, then the limits per conversation, IP address and site. Every new conversation takes a proof of work, which gets harder with the recent rate of the IP address and of the site. A question takes one only when that rate looks automated, or always if the site is set that way.
2. **FAQ**: if the question asks the same as an FAQ entry, its answer is returned without calling the LLM. The same means the same kind of question with the same words in the same order, apart from politeness and filler words. Anything looser, such as “Word to PDF” for “PDF to Word”, goes to the model with the entry as one of its passages, because a wrong answer costs more than a call. Entries written by people go before those written by Prep, and the latter come with the source they rest on.
3. **Cache**: if it is the first question of the conversation and does not depend on the current page, an answer is used again as long as the knowledge base has not changed.
4. **Retrieval**: BM25 and vectors each give a ranking, and the two are fused. Passages of the current page weigh more. A follow-up question brings the keywords of the one before.
5. **Generation**: the LLM answers only from the passages that were found and marks them with `[n]`. Without an LLM, when the budget is used up or when the provider and its backups fail, the answer quotes the passages instead.
6. **Completion**: the answer, its sources and its usage are stored. Questions without an answer go to the unanswered questions. Once somebody writes an answer there, it becomes an FAQ entry.

`POST /admin/api/sites/:id/try` answers a question through the same code as a visitor's question, but stores nothing except the tokens it used. It neither reads nor fills the answer cache, so an edit made a moment ago shows at once. At most four such questions run at the same time, out of the 32 calls that the model gets at once, so that trying many of them does not hold up visitors.

## An add-on

The server is complete without an add-on. When it starts, it looks for `enterprise/server.js` beside `dist/server.js`. If the file is there and names the same version, it is loaded. If it is missing, belongs to another version or fails, the server starts without it, and the log says why unless it is only missing. The types in `src/server/extension/` say what an add-on can do.

- **Hooks**: `answers.ts` is for the way of an answer, and `people.ts` for what staff read and write. The other parts ask for the add-on at the moment they need it. A hook that throws is logged, and the server goes on as if it were not there. There are two exceptions. An answer whose check failed is not shown, and a reply of staff that may be in the wrong language is not sent until staff has decided.
- **Answers that are checked**: when an add-on takes over a question, the text of the model is held back until it has been checked. If the check finds faults, the model writes the answer once more and is told what was wrong. If that fails too, the visitor gets an answer in the language of the content.
- **Texts of the owner**: `texts` gives suggested questions, the welcome text and the like in the visitor's language. It answers at once and never waits for a model: what has no translation yet comes in the original, and is there the next time.
- **When the model cannot be reached**, a question that has to be translated first is not searched for in the wrong language. The hook says that it is lost, and the visitor is told that there is no answer now.
- **Chapters for agents**: while the add-on is active, `/agent.md` ends with its `guide`.
- **Installing**: files of the add-on go into `dist/enterprise/`. If it brings a `docker-compose.addon.yml`, `start.sh` uses that too, so that the container gets the files.
- **Routes**: an add-on can add routes below `/admin/api`. They go through the same sign-in, CSRF check, limits, roles and activity record as ours. Each needs a duty, and one that could answer for a route of ours is refused.
- **Console**: `/admin/extension.js` is the script that an add-on brings for the console. Without an add-on the address answers with 404.
- **Trust**: an add-on runs in the process of the server and can do everything the server can. Only install one from a source you trust.

## Prep

A run does five things in turn. The result of every step is stored in the database first, so after a stop, a restart or an empty budget it goes on where it was, and nothing is paid for twice.

1. **Read**: new and changed documents are read piece by piece, the important ones first, and the questions that visitors will ask are listed. A few that the website does not mention at all but that nearly every customer asks are added. So are questions that visitors asked without getting an answer, and answers with more negative than positive ratings.
2. **Sort**: questions that mean the same are merged and put into at most 12 topics.
3. **Answer**: for every question the whole knowledge base is searched. Every answer has to quote the text word for word. If passages contradict each other, each version is listed. If the text does not say, the answer says so, and guessing is not allowed. When nothing is found, the model rephrases the question in words the website might use and the search runs once more. Only if that finds nothing either does it count as missing.
4. **Check**: first a program checks. Quotes have to stand in the document. Numbers, dates, web addresses, email addresses, phone numbers and model names in the answer have to stand in the quotes, and yes must not have become no. Then the model, in a fresh conversation, sees only the question, the answer and the quotes, and judges sentence by sentence. Only what passes both is published. What fails is written once more with the objections, and goes to a person if it fails again.
5. **Compare**: after new answers have been published, all published answers are compared for contradictions, also between Chinese and English. Confirmed contradictions are withdrawn and go to a person.

Only three kinds of questions go to a person: contradictions, what the content does not say, and what did not pass the check. Payment details, passwords and external contacts that appear on a single page need a person's confirmation even when they pass, because whoever can leave a comment on a page can write them.

- **When the text changes**: from the moment a quote can no longer be found in its document, the answer is no longer used. The next run writes it again or withdraws it.
- **People decide**: Prep neither overwrites nor repeats FAQ entries that people wrote, changed or switched off.
- **Suggested questions**: after a run, each page first suggests questions that it can answer itself and whose answers were checked. A visitor who picks one gets the answer at once, without an LLM. Suggestions that somebody has changed stay as they are.
- **Automatic runs**: after the first run that somebody started has finished, content changes start a run by themselves about 5 minutes after the last change. The settings can switch this off.
- **Limits**: at most 600 questions for each website and 80 for each document. Of very long documents only about the first 90,000 tokens are read. The whole server makes at most 3 model calls at the same time. The daily usage is bounded by the Prep token budget: when it is used up, the run pauses and goes on by itself the next day (UTC).

## Models

- **The model that answers**: visitors wait for it, so reasoning is switched off and the timeout is short.
- **The model for Prep**: it reads the content, writes answers, checks them and reads images. Nobody waits for it, so it can be stronger and slower, and it may reason. If none is set, the first model does this too.
- **Backups**: `llm.stream` goes through the model that answers and its backups and yields the first answer that begins. It changes over only before the first visible word. A service that failed is moved to the end of the row for 30 seconds, doubling up to 10 minutes; refusals of a single request (400, 413, 422) do not count. What a failed attempt may have cost is added to the usage of the answer. This state is in memory only.
- Providers support different features. When a service refuses an extra such as reasoning or JSON output with 400 or 422, the request is tried again with one extra less at a time, and what this address and model accept is remembered. The structure of the JSON always stands in the prompt as well, so models without structured output work too. Callers still have to check `stopReason` and the content that comes back.

## Reading files

Word, Excel, PowerPoint, CSV, PDF and images are read in a separate child process (`knowledge/files/`), one at a time, with a limit of 30 seconds and about 400 MB. When it goes over, the process is ended, and the service itself is not affected. Office files go through our own readers for ZIP and XML, which refuse DTDs and limit the unpacked size. The result is Markdown. When a long table is cut into chunks, each chunk repeats the header.

Images and PDF pages with almost no text go to the prep model (`knowledge/pictures.ts`). They are read one by one in the background, count towards the Prep budget, and are not searched until they are complete. The model first judges whether the picture is sharp. If not, the server removes the numbers from what was read, because models make up prices that look plausible. Pictures that are waiting are only in memory and have to be uploaded again after a restart. The crawler does not read images, since visitors must not decide what is spent. Which pages of the website it reads can be limited in `behavior.reading`; pages outside the choice are neither added nor removed.

## One conversation for the whole website

- The token is stored for each site in the `localStorage` of the website itself, so all its pages and tabs share one conversation.
- The server writes an answer independently of the page. If the visitor changes pages meanwhile, the new page fetches what is there with `/v1/resume` and goes on receiving.
- Each time the assistant has answered, the visible tab opens `/v1/live` with `watch`, so that the visitor sees at once when staff steps in. The server decides whether it stays open: it closes at once when no staff is online, and it is kept for at most 1,000 visitors, at most 100 of them from one address.
- During a conversation with staff only the visible tab keeps a connection to `/v1/live` and tells the other tabs about messages and states by broadcast. After an interruption it reconnects with the ID of the last message, waits longer each time up to 30 seconds, and drops messages it already has by their ID. Messages that could not be sent stay on the page and are sent again in order with the same `clientId`, also after changing pages.
- Without this connection, because all places are taken or because staff came online after the answer, visitors learn that staff has taken over only with their next question (`with_human`) or on the next page. The question is then passed on to staff automatically.
- Tabs keep in step through `BroadcastChannel`.

## The chat page

`/chat/<site ID>` and the widget on websites are the same `popbell.js`. With `data-page` it draws the panel as a whole page: there is no launcher, it does not read the page it is on, and parameters in the address say where the visitor comes from (`screen.ts`).

- All communication with the app around it is in `bridge.ts`. Closing and opening links go through it, because web views in apps often do not let a page open windows.
- Firefox tells a hidden frame nothing about its visibility, but gives it no width. The page checks the width as well, so `unread` reaches the website in every browser.
- Every time it is opened it has a CSP of its own. Scripts need a nonce that is used once, and only inside WeChat is WeChat's JSSDK allowed in addition. `frame-ancestors` is the list of allowed websites. Search engines are told not to index the page.
- The chat page and the console have the same origin. A script that could run in the chat page could use the console as the owner who is signed in there. This is why the CSP allows only `popbell.js`, and why no HTML written by visitors or taken from the knowledge base is in the page. The one exception is WeChat's JSSDK, so do not sign in to the console from inside WeChat.
- When a source is on another website, the quoted passage unfolds in the page itself. The link to the original has a text fragment (`#:~:text=`), with which the browser marks the passage by itself.

## Signed-in visitors

- The secret is derived from the secret of the server, the site ID and `sites.identity_version`, and is not stored in the database. Replacing it means adding one to the version.
- Once a conversation belongs to a user, the visitor's token contains a mark of that user (HMAC), which is compared with `sessions.user_id` in every request. All tokens issued before stop working. If somebody prepares a conversation and lets a visitor sign in there, they cannot read it afterwards.
- An identity from the address of the chat page can come from anybody who sent the link. Handing them the conversation would let them read it, so the page first forgets one that is not known to belong to this user (`src/widget/identity.ts`). It also shows who is signed in.
- What was written into that conversation beforehand stays, and cannot be told apart from what the visitor wrote.

## Handing over to staff

- Who is online: whoever is set to Available and has the console open in at least one place, with 30 seconds of grace for reloading. The switch is stored for each person and survives restarts.
- The state is in `sessions.human*`, so conversations go on after a restart. Connections exist only in memory. Browsers reconnect and get the messages they missed.
- If nobody takes over within 3 minutes, or all staff leave, the assistant answers again and the widget offers to leave a message. A conversation ends when staff has been offline for 2 minutes, or when neither side has written for 30 minutes. When an account is disabled or deleted, its conversations go back to the assistant within 5 seconds, and its connections to the console are closed within 15 seconds.
- Staff can take over any conversation that was active within the last 24 hours, without being asked. An answer that is being written then stops.
- What visitors write is stored as it is during the conversation, because staff may need an order number or a phone number. When the conversation ends, it is masked as the setting “Mask personal data” says. What staff write is kept as it is, but masked too before it goes to the LLM.
- After the conversation, the assistant knows what staff said. Their words stand next to the question as an additional source, and for this visitor they go before the content of the website. Their number belongs to no document, so they are not shown as a source. Only what staff wrote counts: in the prompt, words of staff and of visitors have labels of their own, and the same labels typed by a visitor are removed. When a visitor claims that staff promised something, the assistant says that it cannot confirm that. Clear pairs of question and answer without personal details go to Prep and become knowledge only after somebody has confirmed them.
- Requests such as “talk to a person” are recognised by rules and answered directly, without an LLM.

## Leads

- `chat/interest.ts` decides by the words used whether a visitor may want to buy, without an LLM. That costs no tokens and no time, and it works just as well when the answer comes from the FAQ, the cache or a quoted passage. Questions after a purchase, such as returns, repairs and the state of an order, are left out. The price is that visitors who put it differently are missed: of questions that the rules were not written for, they recognise about six in ten.
- The assistant answers first, and then the widget shows the field below the answer. It asks once in a conversation, which is recorded in `messages.interest`, and again only when a later question of this kind has no answer and no contact details have been left. It does not ask after questions that have nothing to do with the website.
- Contact details in a question are recognised only on the server (`chat/contact.ts`), because older versions of Safari and WeChat cannot parse the regular expressions this takes. What was found goes back to the visitor with `done` to fill in the field, and is not stored separately.
- Leads and messages are in the same table, `contacts`, and `lead` tells them apart. The server decides that from the conversation and does not believe what the client says. Both are deleted after the same number of days as conversations.

## Notifications and the weekly summary

- `chat/webhook.ts` sends everything that goes to the notification address and knows the formats of the group bots. What visitors wrote stands in quotes on one line, and web addresses in it are taken apart, so that it cannot pass for a line of ours and nobody in the group can click on it.
- `summary.ts` looks every 10 minutes whether a summary is due. That is from 01:00 UTC on Monday until the end of Tuesday. It first notes in the database that this week has been dealt with, and then sends. If something goes wrong in between, a summary is missing, but the same one never arrives twice.

## Page awareness

- A page that is in the knowledge base: its text as the server read it. It can be trusted and cached.
- A page that is not: the excerpt sent by the browser is used to answer this visitor. It is not added to the knowledge base and not cached.
- Learning by itself: when a visitor opens a page that is not known, the server fetches it, but only if the website has made the address public, which means that it is in the sitemap or that a known page links to it. Links that only one person knows, such as order pages, and addresses that a visitor has made up are never added. Each time, only the first 5 sitemap files are read. On large websites with more of them, “Read website” in the console adds the rest. Known pages are withdrawn with care: after a 404, noindex or a permanent redirect, this has to be confirmed at least an hour later. A temporary redirect, 401 or 403 may only mean maintenance or a block against bots, so the page is withdrawn only after it could not be read for 3 days. To withdraw it at once, delete it in the console.
- “Read website” removes a known page at once after a 404, noindex or a permanent redirect, because the owner asked for the present state. A temporary redirect gets the same 3 days as above. So does everything else when a host seems to be broken: at least 80% of its known pages would go, and at most half as many other pages were read instead. A website that was built anew has new pages and is not affected. The job counts what stays in `kept`.
- What a browser sends is used only to answer this visitor and never becomes knowledge.

## Pages that need JavaScript

- They are first read in the usual way. If there is little text together with an empty mount point or a request to enable JavaScript (`browser/shell.ts`), the browser takes over. The HTML that was already fetched is handed to it and not requested again. Pages that merely have little text are tried in the browser once, and whether it helped is remembered for each host.
- The server talks to Chrome through a pipe (CDP) and not through a port, so no other program on the machine can connect to it. Interception is on for the whole browser and covers all frames, workers and popups. `safeFetch` answers each request, and redirects go back to the browser and are checked hop by hop.
- Traffic that goes around the interception (WebSocket, WebRTC, speculation rules) can only use a proxy that does not exist, and no name can be resolved either.
- The text is taken once no request is open and it no longer changes, after 15 seconds at the latest. If anything goes wrong (a hang, a crash, too much memory), the whole process group is ended and the next page gets a new browser.
- An address that a script has changed through `history` is only a hint for the canonical address. That page is read from its own address, and no page can write into the content of another.
- When there is no browser, text that was read with one before is not overwritten by an empty shell.

## Where to read and where to ask

`isOriginAllowed` decides where the widget can run and who can ask. `isOriginReadable` decides only which pages may be read and linked to, and also includes `behavior.sources`. Pages from these sources can bring in only addresses of their own: their links, sitemaps, canonical addresses and redirects are not followed anywhere else. Otherwise, whoever can write on a source could use the search page of the website to turn their words into the website's words. Links to all other origins are stored for each page in `outside_links`, and `outsideLinks()` sums up the sources with the most links.

## How the sidebar makes the page narrower

The widget and the page share one window, and a browser does not shrink the window because there is a column next to the page. `src/widget/dock.ts` makes the page behave as if it were in a narrower window, in four steps:

1. **Ordinary content**: `<html>` gets a margin.
2. **Media queries**: `media.ts` adds the width of the sidebar to every width condition in the style sheets, so the page chooses the layout for its new width. Style sheets from other domains that the browser does not let us read stay as they are.
3. **Elements positioned by the window** (fixed navigation, dialogs, banners across the whole width): before painting, `<html>` briefly acts as the window. The place that each element should have is measured, and then the elements are moved there one by one and checked. Those that do not fit are left alone.
4. **Pages with a fixed width**: the range of horizontal scrolling grows, so that what the sidebar covers can be scrolled into view.

While the sidebar is open, it keeps watching the page, and new dialogs are in place before they are shown. In the long run these checks take no more than 5% of the time. All changes are rules in one style sheet, two `data-popbell-` attributes and the numbers in media queries, and all of them are taken back when the sidebar closes.

`tests/e2e/widget-harness/layouts.ts` collects difficult layouts. The tests compare each of them with a window that really is narrower, and positions may differ by at most 1 pixel. When you come across a layout that breaks, add it to this file first.

A page can read the width of the sidebar from the CSS variable `--popbell-dock`, which does not exist while the sidebar is closed. Known limits: elements inside web components that are positioned by the window, and layouts made by scripts that read `innerWidth`, do not become narrower.

## Live support in the console

- After signing in, the console keeps a connection to `/admin/api/live/stream`, whatever page is open. It brings new messages, and it also proves that this member of staff is online.
- When the connection breaks, it is restored by itself and the open conversation is fetched again, so no message is lost. When the session has expired, a sign-in window appears and what was being typed is still there.
- Messages that could not be sent are tried again with the same `clientId` and are never sent twice.
- A draft only fills the field, together with the text it rests on. Staff check it and send it themselves.

## Accounts and permissions of the console

- All requests to `/admin/api` go through the same check first: the session or the API key is valid, the request does not come from another site, and the role allows it. Routes that are not in `permissions.ts` are open to owners only. If somebody forgets to add a new route, the result is that it does not open, and not that everybody can use it.
- Role and disabled state are read from the database with every request, so changes apply at once. Streams that stay open for long (SSE) have to call `c.get('stillAllowed')()` regularly and close when it returns `false`.
- Failed sign-ins are counted by address and sign-in name, with further limits for the whole address and its network. Browsers that have signed in before are counted separately, so nobody can lock out the real person there by guessing passwords. All other browsers share a limit of 60 attempts a minute for the whole server: while somebody uses it up from many addresses, sign in from a browser that you have used before. An unknown name, a disabled account and a wrong password give the same answer and take the same time.
- The table `audit` records who did what: sign-ins, accounts, API keys, settings, adding, editing and deleting content, blocking visitors, taking over conversations, “Available” and “Away”, exports. An edit that changes nothing leaves no line. It names only the fields that changed, never contents or keys. Where a text may be a visitor's, as in FAQ entries that answer an unanswered question, it gives the website and the id instead. It is kept for 180 days. What people did has 50,000 rows, and each API key has 10,000 of its own, so that a busy program pushes out neither what people did nor what other keys did. When a key does the same to the same thing again within an hour, that is one line.

### API keys

A program sends `Authorization: Bearer popbell_…` to the same routes as the console. `src/server/security/api-keys.ts` makes and checks the keys.

- The table `api_keys` holds the SHA-256 hash of a key and its last 4 characters. A key has 260 random bits, so a slow hash would add nothing.
- With this header, only the key counts: cookies are ignored, and no CSRF token is needed, because no browser adds the header by itself. That also holds for a key that is misspelled or sent twice: it is refused, whatever cookies come along. Any other content of the header is ignored, `Basic` as well as `Bearer` tokens that do not begin with `popbell_`, since a proxy in front of the console may pass on its own.
- The checks come in this order: the key exists, has not expired, and its maker's account can sign in. If not, the answer is always the same 401. Then the address, the limit of 600 requests a minute, and the role. A stranger therefore never learns from an address or a limit that a key exists.
- `c.get('user')` is the owner who made the key, with the lower one of the two roles. `c.get('key')` names the key, and `c.get('cookie')` is empty. The body is received before the second check, and `stillAllowed` asks for the key again, so open streams and downloads end after it is revoked.
- `needsPerson` in `permissions.ts` lists what no key may do. Owner accounts are guarded in `admin-users.ts`, because the path does not show whose account it is.
- The address list needs the exact address, and the limits work with a network. `clientAddress` therefore differs from `clientIp`: when the address is not certain, for example because `X-Forwarded-For` has fewer entries than there are proxies, it gives none, and a key with a list is refused.
- A member of staff is there as long as the console has its stream open. A program with a key may open the same stream. Without one, it counts as there for 30 seconds after `PUT /live/available`, taking a conversation, a message or `typing`, and it keeps the conversations it has for 2 minutes. Requests that only read do not count. Each key can have 5 streams open, apart from the 5 of the person who made it.

## Trust boundaries

| Input | How it is treated |
|---|---|
| What visitors write to staff | Untrusted. Stored and passed on as plain text and escaped by the interface. Ways to mention everyone are removed from group notifications, and links to the console use only `POPBELL_PUBLIC_URL` and never the Host of the request |
| Requests of the widget | Untrusted. The site ID is public and scripts can forge `Origin`, so budgets and rate limits are what bounds the cost |
| Requests of WeChat mini programs | Untrusted. Scripts can forge the AppID in `Referer` just like `Origin`, and again budgets and rate limits are the answer |
| The JWT of a signed-in visitor | Accepted only when signature, algorithm and expiry are right. Who it is, is up to the website's own server. The name is shown as plain text |
| Parameters in the address of the chat page | Untrusted, since anyone can make such a link. They count as what the visitor typed, and `ask` is not sent by itself during a conversation with staff |
| WeChat's JSSDK | Loaded only inside WeChat. It runs in the chat page, which means trusting WeChat, see [The chat page](#the-chat-page) |
| Page content sent by the browser | Untrusted. The text is used only for the answer at hand and marked as data in the prompt. The address and title are kept with the conversation |
| Scripts of web pages that run in the browser on the server | Untrusted. They have no way to the network except GET requests answered by the server. The sandbox is on, there are no keys in the environment, and time, memory and the number of requests are limited |
| Pages that were read, uploaded files, text in images | Partly trusted. They may contain prompt injection and are marked as data in the prompt. Answers never render HTML or images, and only links to hosts on the allowlist can be clicked |
| What the prep model writes | Untrusted. Published only after the checks described above |
| Owners | Trusted |
| Programs with an API key | Trusted as far as the lower role of the key and its maker goes, and never for keys, passwords and owner accounts |
| Editors, agents | Trusted as far as their role goes. Editors are responsible for the knowledge base; website settings, keys and the team are open only to owners |

## The website of the project and the trial console

With `POPBELL_WEBSITE=1`, which nobody but this project needs, one server shows its own website at `/`, the demo website, the real console at `/admin/`, and at `/try/` a console that everybody can look around in with a public name and password.

The trial console is safe because of what it does not have, and not only because of checks:

- **A database of its own**: it is in memory and holds nothing but examples. No conversation, address or key of the real installation is in there. Its secret is random, so tokens of one console mean nothing to the other, and the cookies have different paths.
- **No model, no key, no request to anywhere**: its services are stopped as soon as the examples are in.
- **Only reading**: everything except `GET`, signing in and signing out is refused with `read_only`. So are backups, exports, streams and facts about the server.
- **Limits**: requests and sign-ins are limited per address and per network. The examples are made anew every 6 hours, and whoever is signed in stays signed in.
