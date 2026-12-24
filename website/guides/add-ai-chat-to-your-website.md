---
title: How to add an AI chatbot to your website
description: Where the line of code goes in WordPress, Shopify, Wix, Webflow, Next.js or plain HTML, how to check that it works, and what to do when no button appears.
group: connect
order: 1
updated: 2026-12-23
---
Paste one line of code into the footer your pages share. The chat button then appears on every page, and the conversation continues when a visitor moves to another page. You'll need a running Popbell server with its own HTTPS address. If you don't have one yet, [install it first](install-on-your-server.html).

## Copy the line from the console

Open the console, go to “Channels › Website” and copy the code. It looks like this, with your server address and website ID already filled in:

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

The ID isn't a password. Anyone can see it in your page source, and that's fine because the server only answers pages from the addresses listed under “Allowed websites”.

## Paste it into the shared footer

Paste it before `</body>`. Most website platforms have one place for that:

| Your website runs on | Where the line goes |
|---|---|
| WordPress | Install the plugin WPCode, open “Code Snippets → Header & Footer” and paste it under Footer |
| Shopify | “Online Store → Themes → ⋯ → Edit code”, then `layout/theme.liquid`, before `</body>`. Duplicate the theme first, so you have a way back |
| Wix | “Settings → Custom Code”, for “All pages”, at “Body - end”. The site has to be published on its own domain |
| Webflow | “Site settings → Custom code → Footer code”, then publish again |
| Plain HTML | The footer file that your pages include, or every page if there is none |

In a single-page app built with React or Vue, paste it into `index.html` instead of a component. The chat handles route changes automatically. The code for Next.js, Nuxt, VitePress, Docusaurus and Google Tag Manager is in the [integration guide](https://github.com/nersscom/popbell/blob/main/docs/INTEGRATE.md).

## Check that it is there

Press “Check” below the code. The server opens your page the way a visitor would and tells you whether it found the line. Then open the website yourself, ask a question and click the source below the answer. You should land on the passage it came from, with the sentence marked in yellow.

## The button does not show up

“Check” usually tells you why. These are the three most common reasons:

- **The address isn't allowed.** `www.example.com` and `shop.example.com` are two addresses. Add each one under “Allowed websites”, test servers included.
- **The website has a Content Security Policy.** When that's in place, browsers block scripts from unknown servers. Add your Popbell server address to `script-src` and `connect-src`.
- **The script is served over HTTP.** An HTTPS page can't load it. Popbell needs a certificate too, and `./start.sh` gets one for you when you give it a domain.

Google Tag Manager needs a different snippet because it strips attributes starting with `data-`. You'll find it in the console under “Channels”. Visitors using an ad blocker often won't see anything loaded through Tag Manager, so your website template is the better place for it.

## Where it can't go

Shopify's checkout doesn't use the theme file, so the chat doesn't appear there. Popbell also can't look up or change orders, no matter which page it's on. On pages with personal data, such as an account page, you can turn the chat off or [keep their text hidden from it](where-visitor-data-goes.html).

If you don't have a website to paste the code into, turn on the chat page under “Channels › Link and QR code” and send people the link.
