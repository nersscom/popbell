# API

The types in [`src/shared/api.ts`](https://github.com/nersscom/popbell/blob/main/src/shared/api.ts) are the reference.

All errors have the same shape:

```json
{ "error": { "code": "rate_limited", "message": "…", "retryAfter": 30 } }
```

`code` is one of `bad_request` `unknown_site` `origin_not_allowed` `invalid_token` `challenge_required` `rate_limited` `busy` `too_long` `not_found` `unauthorized` `address_not_allowed` `person_only` `conflict` `with_human` `read_only` `upstream_error` `internal`. `address_not_allowed` and `person_only` only come for requests with an API key. `read_only` only comes from the trial console on the website of this project. When a limit is reached, there is a `Retry-After` header as well.

`GET /healthz` returns `{"ok":true}`.

## Widget API `/v1`

Conventions:

- Everything is a `POST` with a JSON body, sent as `text/plain`. That makes it a simple request in CORS, without a preflight. No cookies are used.
- A request needs an `Origin`, and it has to be on the site's list of allowed websites. The server's own address is always allowed.
- `wx.request` in a WeChat mini program sends no `Origin`. WeChat adds `Referer: https://servicewechat.com/<AppID>/<version>/page-frame.html` instead, which the code of the mini program cannot change. A request without `Origin` but with such a `Referer` is checked by its AppID, which has to be listed in `settings.channels.wechat`. In a mini program `page.url` may be the path of a page, such as `pages/product/index`. It is not treated as a web address, while `title` and `vars` are used for answers as usual.
- The conversation token goes into `token` in the body. A body can have up to 32 KB.

| Path | Body | Returns |
|---|---|---|
| `/v1/boot` | `{site?, token?, page, lang}` | `{config, suggestions, session?, challenge?}` |
| `/v1/session` | `{site, pow?, page, lang}` | `{token}` |
| `/v1/suggest` | `{site, page, lang}` | `{suggestions, hidden, staffOnline}` |
| `/v1/ask` | `{token, text, clientId, page, lang, pow?}` | SSE |
| `/v1/resume` | `{token, messageId}` | SSE, beginning with `snapshot` |
| `/v1/stop` | `{token, messageId}` | `{ok:true}` |
| `/v1/feedback` | `{token, messageId, rating: 1\|-1\|null, reason?}` | `{ok:true}` |
| `/v1/contact` | `{token, name?, contact, message, page}` | `{ok:true}`, at most 5 for each conversation. `name` can have up to 80 characters, `contact` 200 and `message` 2000; the rest is cut off. `message` may be empty, see [Asking visitors for contact details](#asking-visitors-for-contact-details) |
| `/v1/human` | `{token, action: "request"\|"leave", page, pow?}` | `{human}`: the state of the queue or the conversation, or `null` when no staff is online or the queue is full |
| `/v1/say` | `{token, text, clientId, page, pow?}` | `{message}`. Sends a message to staff, up to 2,000 characters, or as many as a question may have if that is more |
| `/v1/typing` | `{token}` | `{ok:true}`. The visitor is typing |
| `/v1/live` | `{token, after?, watch?}` | SSE with the messages of a conversation with staff |
| `/v1/reset` | `{token}` | `{ok:true}`. Deletes this conversation. A signed-in user who is blocked gets 429, and the conversation stays |
| `/v1/identify` | `{token, identity, fromLink?}` | `{token}`, which replaces the old one, see [Signed-in visitors](#signed-in-visitors). `fromLink: true` says that the identity came with a link: it is refused with 401 when the conversation has begun without an identity |

`page` is `{url, title, headings?, excerpt?, selection?, vars?}`. It comes from the browser. The text is used only for the answer at hand; `url` and `title` are kept with the conversation.

The client makes up `clientId` (a UUID). Trying again with the same value never creates a second answer or sends a message twice.

### Signed-in visitors

If visitors are signed in on your website or in your app, their conversation can follow their account: they can go on with it on another device, and the console and exported conversations show who they are.

Your server signs a JWT (HS256) with the secret of this website and hands it to the page:

```js
// On your server. The secret must never appear in a web page, a mini program or an app.
jwt.sign({ sub: user.id, name: user.name }, secret, { algorithm: 'HS256', expiresIn: '10m' });
```

```js
// In the page
Popbell.push(['identify', token]); // after signing in
Popbell.push(['identify', null]);  // when signing out: starts a new conversation
```

| Claim | Requirement |
|---|---|
| `sub` | Required. The user's ID, up to 128 characters. Use a value that never changes and is never given to anybody else |
| `name` | Optional. Shown to staff, up to 80 characters |
| `exp` | Required, in seconds, at most 24 hours from now |

An owner gets the secret from `GET /admin/api/sites/:id/identity`. Sign with it as a plain string and do not decode it. A JWT with another algorithm, an expired one or one with a wrong signature gets a 401 whose `message` says why, and the conversation goes on as if nobody were signed in.

`/v1/identify` decides like this which conversation to use:

- If the current conversation belongs to another user, it is never handed to this one. The user's own latest conversation of the last 7 days is used, or a new one is created.
- If the current conversation is still empty and this user had one in the last 7 days, that one goes on.
- Otherwise the current conversation now belongs to this user. Tokens issued before that stop working at once.
- A block follows the person: if one of their conversations is blocked, the others are too.

Whoever has the JWT can open this user's latest conversation until it expires. So keep it short-lived, and do not write it into logs. Always call `identify(null)` when the visitor signs out, or the next person on the same device sees their conversation. A new secret only makes JWTs signed with the old one invalid. Conversations that are signed in already are not affected.

### Proof of work

`challenge` is `{c, bits}`. Find a decimal integer `n` for which the first `bits` bits of `sha256(c + "." + n)` are zero, then send `pow: {c, n}`. A challenge is valid for two minutes and can be used once. A `challenge_required` error comes with a new one.

### The stream of an answer

`/v1/ask` and `/v1/resume` return `text/event-stream`. Every frame is `data: <JSON>`, and `: ping` is a comment that keeps the connection open.

| `type` | Content |
|---|---|
| `meta` | `userMessage`, `messageId` |
| `snapshot` | `message`: everything written so far |
| `status` | `stage`: `searching` or `writing` |
| `sources` | `sources[]`, sent before the text. `n` matches the `[n]` in the text |
| `delta` | `text`, the next piece |
| `done` | The complete `message`, with `mode`, `answered` and `followups` |
| `error` | `code`, `message` |

An answer is still written to the end when the client disconnects, and `/v1/resume` picks it up again.

### Asking visitors for contact details

When a visitor asks about prices, custom orders, stock or a trial, the `message` in `done` has `offerContact: true`. Show a field for contact details below the answer. The text for it is `config.leadText` from `/v1/boot`; when that is empty, use a default text of your own. If visitors have written a phone number, a WeChat ID or an email address into the question itself, `done` also has `contact` with what was recognised, to fill in the field. It is returned only this once and not stored separately. The visitor has left it only after pressing Send.

Submit it to `/v1/contact` with an empty `message`: the server adds the question that the visitor had asked. In this case `contact` needs at least 4 letters or digits, or the answer is 400. The server decides whether it is a lead or a message, so the request does not say it. Afterwards `offerContact` is cleared from all messages of the conversation.

The setting behind it is `settings.behavior.leads`: `{enabled, text}`. It is on by default, and `text` can have up to 200 characters.

### Conversations with staff

`human` is `null` (the assistant answers), `{stage:"waiting", since, position}` or `{stage:"active", since, agent}`. `/v1/boot` returns it as well. While it is not `null`, `/v1/ask` answers 409 `with_human`, and messages go to `/v1/say` instead.

`/v1/live` first sends `state`, then the messages between visitor and staff and the notices that came after `after` (without `after`, the latest 100), and then everything new. When the conversation ends, it sends `{type:"state", human:null}` and closes. With `watch: true` the connection also stays open while the assistant answers, so that the visitor sees at once when staff steps in. It closes when no staff is online, or when the visitor has not asked anything for 15 minutes.

| `type` | Content |
|---|---|
| `state` | `human` |
| `message` | `message`: a message from staff (`mode: "human"`, with their name in `author`), a notice (`mode: "notice"`), or one that the visitor has sent from any tab |
| `typing` | Staff is typing |

The `text` of a notice is a code: `human.waiting` the visitor is in the queue, `human.joined` staff has joined, `human.left` the assistant answers again, `human.missed` nobody took the conversation.

A connection that reads too slowly is closed. A conversation can have 5 of them open at a time; when another one opens, the oldest is closed. Connect again with the ID of the last message as `after`, and no message is lost.

## The chat page `/chat/<site ID>`

A complete web page for links, QR codes, the web view of an app and iframes. [INTEGRATE.md](INTEGRATE.md) explains the steps for each platform. It is available once `settings.channels.page` is on, and answers 404 until then.

| Parameter | Effect |
|---|---|
| `lang=zh\|en` | Language of the interface. By default as set for the website |
| `theme=light\|dark` | Light or dark. By default as set for the website |
| `url`, `title` | The page the visitor comes from. `url` is used only if it belongs to this website |
| `var.<name>=<value>` | Facts about the current page, as with `setContext`, for example `var.sku=G2` |
| `ask` | A question that is asked as soon as the page is open. If the visitor is talking to staff, it is only put into the field and not sent |
| `close=1` | Shows the close button. By default it appears only where the page can be closed. `close=0` never shows it |
| `#identity=<JWT>` | The visitor who is signed in. After the `#` it is not sent to the server and does not end up in a log. The page removes it from the address as soon as it has read it |

When the page is opened from outside without `identity` in the address, the visitor counts as signed out. Reloading in the same tab changes nothing. While the page is open, an app can sign the visitor in by changing only `#identity=`; an empty `#identity=` signs them out.

Anybody can make a link with an identity of their own. So the page does not hand over what the visitor has said before signing in: it starts with the user's own latest conversation, or a new one. At the top it says who is signed in, with the `name` from the JWT. A website that calls `identify` keeps the conversation, as described for `/v1/identify`.

### Talking to the app around it

The page sends messages to the app around it, each as one JSON string:

| Message | Meaning |
|---|---|
| `{"source":"popbell","type":"ready"}` | The page can be used |
| `{"source":"popbell","type":"close"}` | The visitor has pressed the close button |
| `{"source":"popbell","type":"open","url":"https://…"}` | The visitor has tapped a link. Open it in the system's browser, only if it starts with `https:` |
| `{"source":"popbell","type":"unread","count":1}` | How many messages from staff and notices have arrived while the page was out of sight. 0 once it is in sight again |

They go to the first of these that exists:

| Environment | Receiver | Closing | Links |
|---|---|---|---|
| WeChat mini program, `<web-view>` | No messages. The page loads WeChat's JSSDK by itself | Goes back to the previous page of the mini program | The address is copied and the visitor is told, because a mini program cannot open just any website |
| iOS `WKWebView` | `window.webkit.messageHandlers.PopbellHost` | Message | Message |
| React Native | `window.ReactNativeWebView` | Message | Message |
| Android, Flutter, HarmonyOS, Electron | `window.PopbellHost.postMessage` | Message | Message |
| iframe | The `message` event of the parent window | Message | The page opens them in a new tab by itself |
| None of these | None | No close button | In a new tab |

- An iframe works only on an allowed website. The browser blocks it on any other. When you receive a `message`, first check that `event.origin` is the address of this server.
- An iframe can be hidden while the visitor is not using it, and `unread` still arrives.
- When an app goes to the background, the system usually pauses the web view, and `unread` does not arrive.
- A native app should check the address in `open` once more on its side, and open nothing but `https:` addresses.

## Admin API `/admin/api`

A program uses an API key, and the console uses a session with a cookie. For AI agents there is a guide that explains the whole work with this API, with an example for each step: [AGENT.md](AGENT.md). Every server also serves it at `/agent.md`, and in Chinese at `/agent.zh.md`.

### With an API key

An owner makes a key in the console under “API keys”. Send it with every request:

```
Authorization: Bearer popbell_…
```

Cookies are ignored then, and no `X-Popbell-CSRF` is needed. A key has a role, may be limited to certain addresses and may have an end. It can do what its role and the present role of its maker's account both allow. It stops working when it expires or is revoked, and when that account is disabled or removed.

| Status | `code` | Reason |
|---|---|---|
| 401 | `unauthorized` | The key is wrong, expired or revoked. The message does not say which |
| 403 | `address_not_allowed` | The key may not be used from this address, which is named in the message |
| 403 | `person_only` | No key may do this: everything under `/keys`, `POST /password`, `POST /logout`, `PATCH /me`, signing in, and making, changing or removing the account of an owner |
| 403 | `unauthorized` | The role does not allow it |
| 429 | `rate_limited` | More than 600 requests a minute with one key, or more than 30 refused ones a minute from one address |

What a key does is recorded in the activity log under the account of its maker, with the name of the key in `key`. In live support, a key counts as present for 30 seconds after `PUT /live/available` `{on: true}`, claiming, writing or typing, or as long as `GET /live/stream` is open. Visitors then see the name of the account that made the key.

### With a session

To sign in, use `POST /setup`, `/login` or `/join`. You get the cookie `popbell_admin` (HttpOnly, SameSite=Strict, 7 days) and `csrf` in the answer. All requests except `GET` need it in the header `X-Popbell-CSRF`. Bodies are `application/json`, except for file uploads. Requests from other websites are refused.

### Roles and requests

Every account and every key has a role, which is checked with every request. Without permission the answer is `403`. An address that does not exist answers `404` for every role.

- `agent`: conversations, live support, leads and messages, and the overview of the website.
- `editor`: also the knowledge base, Prep, unanswered questions, exports and deleting conversations. Of the website's settings, an editor can change only `settings.behavior.autoPrep`.
- `owner`: everything. Only owners see the content of `webhookUrl`; everybody else reads an empty string.

| Method and path | Description |
|---|---|
| `GET /me` | `{state: "setup"\|"login"\|"ready", needsLogin?, csrf?, user?, key?, publicUrl?, version, demo}`. With an API key, `key` is `{id, name, role, expiresAt}`, `csrf` is missing, and `user` is who made the key, with the role that counts |
| `PATCH /me` | `{name}`, your own name, which visitors see when they talk to you |
| `POST /setup` | `{token, password}`. The one-time token is in the log of the server |
| `POST /login` `{login?, password}`, `POST /logout` | Sign in and out. `login` is required when `needsLogin` is true |
| `POST /password` | `{current, next}`. Ends the other sessions of this account. Not possible for the first owner while an environment variable sets their password |
| `POST /invitation` `{code}`, `POST /join` `{code, password}` | Without signing in. Look at an invitation, `{login, name, role}`; set the password and sign in, after which the code no longer works |
| `GET /users`, `POST /users` | Owners only. The members; invite one with `{login, name?, role, password?}`, which returns `{user, code, expiresAt}` |
| `PATCH` `DELETE /users/:id` | Owners only. `PATCH {login?, name?, role?, disabled?, password?}`. Whoever is disabled or removed is signed out at once |
| `POST /users/:id/invite` | Owners only. `{password?}`, returns a new `{user, code, expiresAt}`, also to reset a password. Earlier codes stop working, and so do all codes of an account that is made an owner |
| `GET /keys` | Owners only, never with a key, like the next three. `{items, address}`: the API keys, newest first, and the address this request came from. The key itself is not in it, only its last characters in `hint`. `problem` is `expired`, `creator` (the account of its maker is disabled) or `null` |
| `POST /keys` | `{name, role, allowedIps, days, password}`, all required, returns `{key, secret}`. `secret` is the key and is shown only this once. `allowedIps`: up to 20 IPv4 or IPv6 addresses or networks such as `203.0.113.0/24`; an empty list allows any address. `days`: 1 to 3650, or `null` for no end. `password` is your own. At most 50 keys, then 409 |
| `PATCH /keys/:id` | `{name?, allowedIps?, password}`. For another role or another end, make a new key |
| `DELETE /keys/:id` | Revokes it at once |
| `GET /audit?limit=&offset=` | Owners only. What was done by whom, and with which API key (`key`), kept for 180 days |
| `GET /events?after=&limit=&site=&types=` | What needs attention, the oldest first, for programs that look in now and then: `{items, cursor, more, hidden}`. Without `after` there are no items, only the cursor of this moment; send the last `cursor` as `after` and each event comes once. `limit`: 1 to 200, default 50. `types`, with commas: `lead.created` `message.created` `human.waiting` `human.missed` `rating.negative` `question.unanswered` `limit.reached` `model.failing` `model.recovered`, and from `editor` up `prep.finished` `prep.paused` `prep.failed` `crawl.failed` `document.failed`. `hidden` names the types that the role does not get. `summary` is written by the server; only `visitorText` holds a visitor's words. Events are kept for 90 days, and reading changes nothing. 400 for an unknown cursor or type, 404 for an unknown `site`. See `AdminEvent` in `src/shared/api.ts` |
| `GET /sites`, `POST /sites` | List; create with `{name, baseUrl, allowedOrigins?, settings?}` |
| `GET` `PATCH` `DELETE /sites/:id` | Read, change in part, delete. `settings.behavior.timeZone` is the IANA name of a time zone, such as `America/New_York`, and decides which date the model is told. Empty stands for the time zone of the server process, and an unknown name is refused with 400. Daily limits always count in UTC |
| `POST /sites/:id/notify/test` | Owners only. Sends the summary of the last seven days, today included, to the saved notification address. Returns `{ok: true}` or `{ok: false, problem, detail}`; `problem` is `refused`, `unreachable` or `busy`, and `detail` is the HTTP status, what the chat tool answered, or why there was no connection. 400 without an address |
| `GET /sites/:id/channels` | `{seen}`: where the assistant has been opened. `channel` is `web` (website), `page` (chat page) or `wechat` (mini program), and `source` is the origin of the website or the AppID. `lastAt` changes at most once an hour. Trying it in the console does not count |
| `POST /sites/:id/channels/check` `{url?}` | Owners only. Reads one page of the website and checks the line of code. It looks only at the HTML that the server returns and runs no scripts, so code added by a tag manager is reported as `missing`, and code that another script on the page will load as `later`. At most 10 times a minute for each website. See `InstallCheck` for the values of `result` |
| `GET /sites/:id/identity`, `POST /sites/:id/identity/rotate` | Owners only. The secret for signed-in visitors, `{secret}`; replace it, after which the old one stops working at once. Both are recorded in the audit log |
| `GET /sites/:id/overview?days=30`, `?from=&to=` | Statistics for the last 1 to 365 days, or from one day to another, both included, at most 366. Days are UTC days, written `2026-12-01`. `days` has the figures of each day, with `tokens` for visitors and `prepTokens` for Prep, and is kept for good. `answers` (kinds of answers), `channels` and `support` (requests for a person, how many got a reply and how fast) come from stored conversations. `topGaps` and `tokensToday` are always as of now. See `AdminOverview` in `src/shared/api.ts` |
| `GET /sites/:id/documents?q=&limit=&offset=` | The documents |
| `POST /sites/:id/documents` | Text written by hand, `{title, content, url?}`. More than 200 or 500,000 characters answer 400, also with `PATCH`. `url` is an `http` or `https` page of the website or of an allowed origin, and sources link to it |
| `POST /sites/:id/files` | `multipart/form-data` with the field `file` and optionally `url`, up to 10 MB: .docx .xlsx .pptx .pdf .csv .tsv .md .txt .html .png .jpg .webp .gif. A file with the same name is replaced. The prep model reads images and scanned pages; the answer then has `state: "reading"`, and `GET /documents/:id` shows the progress. If the file is refused, `error.problem` is a code for the reason, see `src/shared/files.ts` |
| `GET` `PATCH` `DELETE /documents/:id` | `PATCH {title?, content?, suggestions?, url?}` (`url: null` takes it away; a page keeps its own address). `state`: `ready` `reading` `failed`; `progress` such as `"3/12"`; `problem` is why it failed or what is missing; `readBy`: `text` `vision` (a model read it from pictures) `browser` |
| `POST /sites/:id/crawl` | `{startUrl?, maxPages?, include?, exclude?, urls?}`. `include` and `exclude` are up to 50 paths each (`/zh-cn/` is that page and everything below it, `*` and `**` as in `hideOn`), `urls` up to 200 single pages, which are then read without sitemap or links, and not together with paths. Any of the three replaces the stored choice `settings.behavior.reading`, which also holds for later crawls and pages learned from visits; pages outside it are neither read nor removed; `behavior.sources` are not affected. With a choice while a crawl is running: 409. Returns the job with `alreadyRunning`: `true` when it was started before, and this request changed nothing. `maxPages` is 500 unless given, at most 5000; `left` in the job counts the pages that were found beyond it. `startUrl` can be on an allowed origin or on one of `behavior.sources`, and then reading starts only there. Without it, or with the start page of the website, `behavior.sources` are read as well |
| `POST /sites/:id/try` | `{question, lang?, pageUrl?}`: the answer that a visitor would get, `{answer, by, answered, offTopic?, modelFailed?, sources, faqId?, tokens, ms}`. `by`: `faq` `model` `quote` `none`. Nothing is stored except the tokens, and the answer cache is not used. 30 a minute for each account or key, 4 at once |
| `GET /sites/:id/crawls`, `POST /crawls/:id/cancel` | The jobs; stop one. `needBrowser` is the number of pages whose text could not be read because there is no browser. `kept` is the number of known pages that the website did not show this time and that stay for now, see [ARCHITECTURE.md](ARCHITECTURE.md#page-awareness) |
| `GET /sites/:id/faqs?q=&origin=&enabled=&updatedAfter=&limit=&offset=`, `POST /sites/:id/faqs` | Without parameters a list of all entries; with any of them `{items, total}`. `POST`: `{question, answer, variants?, enabled?}` |
| `POST /sites/:id/faqs/import` | `{csv}` with the columns question, answer and other phrasings (separated by `\|`; a `\|` within a phrasing is written `\\|`), and optionally a fourth column in which `no` stands for disabled. The columns may be separated by commas, semicolons or tabs. Returns `{imported, skipped}`; lines without a question or an answer are skipped |
| `PATCH` `DELETE /faqs/:id` | Change, delete. Entries with `origin: "ai"` were written by Prep, and `evidence` is the text they rest on. After a change to the question, the answer or the phrasings, an entry counts as written by a person |
| `GET /sites/:id/prep` | The state of Prep: progress, coverage, topics, how many questions need a person, sources it suggests. `blocked` says why it cannot start |
| `POST /sites/:id/prep` `{everything?, lang?}` | Starts Prep for what is new or has changed. `lang`, `zh` or `en`, is the language of the explanations for the owner. `everything: true` does all of it again and leaves answers written by people alone. 409 when it is running already, when there is no model, or when today's tokens are used up |
| `POST /sites/:id/prep/stop` | Stops it. What is finished stays |
| `GET /sites/:id/prep/items?status=&limit=&offset=` | The questions. `status`: `open` (default, everything that waits for a person) `answered` `conflict` `missing` `unsure` `ignored` |
| `GET /sites/:id/prep/map` | All questions that are not ignored, sorted by topic, for the knowledge map: `{topics: {topic, questions}[]}` |
| `POST /prep/items/:id/settle` | `{option}` chooses one of the suggested answers, counted from 0, or `{answer}` gives one in your own words. It is published as an FAQ entry written by a person. The model may turn a short answer of your own into a full sentence |
| `POST /prep/items/:id/ignore` `{ignored}` | Ignore or restore. Ignoring withdraws the answer by AI, and the question does not come up again |
| `POST /sites/:id/prep/sources` `{origin, accept}` | Accepting adds it to `behavior.sources` and starts reading it. A source that was turned down is not suggested again |
| `GET /sites/:id/conversations?filter=&q=&from=&to=&limit=&offset=` | The latest activity first. With `from` and `to` (UTC days, both included), only conversations with a matching message in this time. `filter`: `all` `unanswered` `negative` `interested` (seems to ask about prices, custom orders or stock, guessed from the words) |
| `GET` `PATCH` `DELETE /conversations/:id` | `PATCH {blocked}` blocks or unblocks. `channel` is where the visitor is, and `user` is the visitor who is signed in, `{id, name}`, or `null`. `ratingReason` in a message is what the visitor wrote with the rating |
| `GET /live` | Staff who are available and the conversations going on: `{available, staff, conversations}` |
| `PUT /live/available` | `{on}`, whether you take conversations |
| `GET /live/stream` | SSE (`EventSource`): `live` (as above, after every change), `message`, `typing`, and `contacts` (leads or messages have changed; `added` is `lead` or `message` when a visitor has just left one, and the contact details are not included). After a broken connection, messages of the last hour are sent again from `Last-Event-ID`. Every person and every key can have 5 open; the next one gets 429 |
| `POST /conversations/:id/claim` | Take over a conversation. 409 if somebody else has it already; an owner can take it from them after 10 seconds |
| `POST /conversations/:id/messages` | `{text, clientId}` → `{message}`. Only whoever has taken over can send |
| `POST /conversations/:id/typing`, `/release` | You are typing; end it and hand back to the assistant |
| `POST /conversations/:id/draft` | `{text, sources}`: a reply drafted from the knowledge base, at most 10 times a minute for each person or key. An empty `text` means that nothing was found |
| `GET /sites/:id/gaps?status=open&limit=&offset=` | Unanswered questions. `{items, total}` with `limit` or `offset`, otherwise a list of at most 500 |
| `PATCH /gaps/:id` `{status}`, `POST /gaps/:id/answer` `{answer}` | Change the status; answer it, which creates an FAQ entry. 409 when it is resolved already |
| `GET /sites/:id/contacts?kind=&from=&to=&limit=&offset=`, `PATCH` `DELETE /contacts/:id` | Contact details left by visitors, newest first; `from` and `to` are UTC days, both included. `{items, total}` with `limit` or `offset`, otherwise a list of the latest 1,000. `kind`: `all` (default) `leads` `messages`; `lead` says for each which one it is, guessed from the words of the question. `PATCH {read}`, which for a lead means that somebody has got in touch |
| `GET /sites/:id/conversations/export?format=csv\|json&filter=&from=&to=` | Download conversations. `from` and `to` are UTC days, `YYYY-MM-DD`. It contains the conversations with a matching message in this time, each one in full. The last columns of the CSV are `channel`, `user_id`, `user_name`. Its times are in the time zone of the website; in JSON they are UTC |
| `GET /sites/:id/contacts/export?format=csv\|json&kind=` | Download leads and messages, `kind` as above. The CSV has a column `lead` |
| `GET /sites/:id/faqs/export` | Download the FAQ as CSV, which can be imported as it is |
| `GET /backup`, `GET /backup?check=1` | Owners only. Download the whole database; `check=1` only returns `{problem: null\|"busy"\|"disk"}` |
| `GET /llm`, `PUT /llm` | Owners only. The models. Without `apiKey` the key is kept, as long as the host is the same, and an empty string removes it. The prep model is in `prep`: `{separate: true, provider, baseUrl?, model?, apiKey?}`, or `{separate: false}` for the same model as answers; without `prep` it stays as it is. `backups` is a list of at most two `{provider, baseUrl?, model?, apiKey?}`, which answer in this order while the first model fails; it replaces the list before, and without it that list stays. The embedding model is in `embedding`: `{enabled, baseUrl?, model?, apiKey?}`. In the answer, `failure` is `{at, error}` of the last failed request to a model, or `null` once it works, and `prep.images` says whether it can read images, or `null` before it was tested |
| `POST /llm/test` `{use?, backup?}` | Owners only. `use`: `answers` (default) `prep`. `backup`: 0 or 1, to test that backup instead. For `prep` a small generated picture is sent along, and `images` has the result |
| `GET /system` | `{browser}`: whether pages that need JavaScript can be read, `ready`, `off`, `missing` or `failed` |
| `GET /system/deployment` | Owners only. How this request looks to the server: the public address, where it was sent to, whether it is HTTPS, `POPBELL_TRUST_PROXY`, the number of entries in `X-Forwarded-For`, whether the visitor's address is public or private, and also whether the data directory can be written to and how much disk space is left |
| `GET /system/stream-test` | Owners only. SSE with 4 events, one every 250 milliseconds, to find a proxy that buffers answers |
| `GET` `PUT /system/verify-files` | Owners only. `{files: {name, content}[]}`: text files with which WeChat and others confirm who owns a domain. They appear at the root of this server as `/<name>`. At most 5; `name` ends in `.txt`, and the content is plain text of up to 500 characters. `PUT` replaces all files |

An invitation link is `<address of this server>/admin/#/join/<code>`. It is valid for 7 days and works once. The code is returned only when it is created, and the server stores only its hash. To create an owner, or to change or remove the account of another owner, put your own password into `password`.

### What an add-on adds

A server can run with an [add-on](ARCHITECTURE.md#an-add-on). `GET /me` then has `extension`, `{name, active}`, and the end of `/agent.md` describes its own requests. If the add-on translates, these fields appear. Without it they are missing, and nothing else changes.

| Where | Field |
|---|---|
| Messages, leads and messages to the team | `lang`, the language of the text, and `translation`, `{lang, text, state}`. `state` is `ok`, `doubt` (a person should look at it) or `failed` (then `text` is empty). The admin API has the text as it was written, and in `translation` what the other side reads. The widget API has the text in the visitor's language, and in `translation` the original |
| `GET /events` | `visitorTranslation`, `{lang, text}`, beside `visitorText` |
| `GET /live/stream` | The event `changed`: a message that was sent before, now with its translation |
| `POST /conversations/:id/messages` | 409 with `error.reply`: nothing was sent, because somebody has to look at the translation first. Send it again with the same `clientId` and `confirmed`, the text as it should go out |
| `POST /sites/:id/try` | `translated`, `{lang, question, original?, faults}` |
| The exports of conversations and leads | The columns `lang` and `translation` at the end |

## Webhook

With a notification address in `settings.behavior.webhookUrl`, the server sends a `POST` for every new lead, every new message and every visitor who waits for a person, and a summary on Mondays. It is JSON with a timeout of 5 seconds. Redirects are not followed, and nothing is sent a second time.

```json
{ "event": "contact.created", "text": "…", "site": { "id": "…", "name": "…" }, "contact": { "…": "…" } }
```

```json
{
  "event": "human.waiting", "text": "…", "site": { "id": "…", "name": "…" },
  "conversation": { "conversationId": "…", "question": "…", "pageUrl": "…", "url": "…/admin/#/sites/…/live/…" }
}
```

```json
{
  "event": "summary.weekly", "text": "…", "site": { "id": "…", "name": "…" },
  "summary": {
    "from": "2026-12-14", "to": "2026-12-20",
    "questions": 320, "answered": 294, "previousQuestions": 286,
    "leads": 6, "openLeads": 3, "topGap": "Do you ship to Hong Kong?",
    "url": "…/admin/#/sites/…/overview"
  }
}
```

If the address belongs to a group bot of one of these tools, it gets the text message format of that tool instead, and the content is the `text` from above: WeCom (`qyapi.weixin.qq.com`), DingTalk (`oapi.dingtalk.com`), Feishu and Lark (`open.feishu.cn`, `open.larksuite.com`) and Slack (`hooks.slack.com`).

- `contact.lead` is `true` for a lead: the visitor left it after asking about prices, custom orders, stock or a trial. That the visitor may want to buy is a guess from the words of the question, so do not decide anything by it alone. `text` says that it is a new lead, and that this is a guess.
- `human.waiting` is sent once for each conversation at most.
- Each website sends at most 8 a minute of every event. Only `contact.created` to an address that is not a group bot has no limit.
- The links to the console need `POPBELL_PUBLIC_URL`. Without it, `url` is `null` and `text` has no link.
- The target has to be on a public address, on port 80 or 443.

About `summary.weekly`:

- It covers seven days in UTC, from `from` to `to`, both included. `answered` counts questions that the assistant answered, `previousQuestions` those asked in the seven days before, `openLeads` the leads of this week that nobody has marked as contacted, and `topGap` is the question without an answer that was asked most often, or `null`.
- It is sent on Mondays from 01:00 UTC. A server that was not running then catches up until the end of Tuesday (UTC). Weeks without questions and leads are skipped.
- `settings.behavior.weekly` switches it off. It is on by default.
- `POST /admin/api/sites/:id/notify/test` sends the same event for the last seven days, so `to` is then today.
