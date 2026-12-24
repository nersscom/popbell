# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Write to <open-core@nerss.com>.

Include the version, how to reproduce it, and what an attacker gains. 中文报告同样欢迎。

## Threat model, in short

| Input | Trust |
|---|---|
| Widget requests (`/v1/*`) | Untrusted. The site id is public and scripts can forge `Origin`; rate limits and daily budgets are the backstop. |
| Requests of WeChat mini programs | Untrusted. The AppID in `Referer` stands for the origin, and scripts can forge it just the same. |
| Who has signed in (`/v1/identify`) | Trusted only with a valid HS256 signature of the site's secret, made by the owner's server, that expires within 24 hours. |
| The address of the chat page | Untrusted. Anyone can make such a link, so its parameters count as what the visitor typed. |
| Page content sent by the browser | Untrusted. The text is used to answer that visitor only and never becomes part of the knowledge base. The address, the title and the passages that an answer cites are kept with the conversation. |
| Crawled pages | Semi-trusted. They may carry prompt injection, so they are marked as data in prompts, answers are rendered without HTML or images, and only allow-listed link hosts are clickable. |
| Pages opened in Chrome | Untrusted code. The browser has no network access of its own: the server fetches what a page asks for, under the same address rules as the crawler. |
| Uploaded files and images | Only members of the team can upload them. Office and PDF files and images are parsed in a separate process with limits on size, memory and time; HTML, Markdown and plain text in the server itself. What a model reads out of an image counts as page text. |
| What visitors write to staff | Untrusted. Shown as plain text, in the console and in chat notifications. |
| What the prep model writes | Untrusted. Published only after a program has found its quotes in the content and a second model call has agreed. Payment details, passwords and contacts seen on one page only wait for a person. |
| Owner | Trusted. |
| Editor, agent | Trusted within their role. Editors decide what the assistant knows; settings, keys and the team are for owners. |
| Program with an API key | Trusted within the role of the key and the present role of the owner who made it, whichever is lower. It cannot make keys, change passwords or touch owner accounts. |

In scope: bypassing authentication, roles, CSRF protection or the address list of an API key, reading another
visitor's conversation, cross-site scripting through answers or the admin console, server-side request forgery through
the crawler or webhooks, poisoning the knowledge base without admin rights, spending LLM tokens past the configured
budgets, stopping the server with a crafted page, file or request.

Known limits, not vulnerabilities by themselves:

- A determined client can script questions against a public site id. Limits bound the cost; they do not stop the attempt.
- Proof of work raises the cost of automation; it does not tell humans from programs.
- Whoever holds a visitor's identity token can open that visitor's conversation of the last 7 days until the token
  expires. Keep it short-lived, sign it on your server only, and call `identify(null)` when the visitor signs out.
- A new identity secret stops new sign-ins with the old one. Conversations that are already signed in go on.
- The chat page shares its origin with the console. It runs no script but ours, except inside WeChat, where it loads
  WeChat's own. Do not sign in to the console from inside WeChat.
- Whoever holds an API key can do what its role allows, from every address unless the key has an address list. Give a
  program the lowest role that is enough, an end and a list of addresses. The list goes by the address that
  `POPBELL_TRUST_PROXY` leads to, so that setting has to be right, and nobody may reach the server past the proxy.
- Revoking a key ends the key, not what was done with it. After an owner's key has leaked, look at the activity record,
  remove accounts that you do not know and links that were made with it, make a new identity secret, and check the AI
  model, the notification address, the allowed websites and the verification files. Such a key could also download the
  database, which holds the hashes of all passwords: choose new ones.
- An editor's key is enough to make the assistant give false answers. After any key but an agent's has leaked, also
  check the FAQ entries, the documents and the sources accepted in Prep, and after an owner's key the instructions for
  the assistant and the link under “Reaching a person” as well. The activity record names what was changed, but not the
  text before.
- A new password does not end the API keys of that account. Revoke them under “API keys”. The keys of a disabled
  account do nothing, and work again once the account is enabled, unlike its sessions. A database that is restored
  from a backup brings back the keys that existed then.
- What a program reads through the API includes texts that visitors and websites wrote. If the program is an AI agent,
  they can try to give it instructions. That is one more reason for a low role.
- A language model can be talked into saying something wrong. It has no tools and no secrets in its prompt to leak
  beyond the site's own knowledge and the site instructions, so do not put secrets in either.
