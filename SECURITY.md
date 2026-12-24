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

In scope: bypassing authentication, roles or CSRF protection, reading another visitor's conversation, cross-site
scripting through answers or the admin console, server-side request forgery through the crawler or webhooks,
poisoning the knowledge base without admin rights, spending LLM tokens past the configured budgets, stopping the server
with a crafted page, file or request.

Known limits, not vulnerabilities by themselves:

- A determined client can script questions against a public site id. Limits bound the cost; they do not stop the attempt.
- Proof of work raises the cost of automation; it does not tell humans from programs.
- Whoever holds a visitor's identity token can open that visitor's conversation of the last 7 days until the token
  expires. Keep it short-lived, sign it on your server only, and call `identify(null)` when the visitor signs out.
- A new identity secret stops new sign-ins with the old one. Conversations that are already signed in go on.
- The chat page shares its origin with the console. It runs no script but ours, except inside WeChat, where it loads
  WeChat's own. Do not sign in to the console from inside WeChat.
- A language model can be talked into saying something wrong. It has no tools and no secrets in its prompt to leak
  beyond the site's own knowledge and the site instructions, so do not put secrets in either.
