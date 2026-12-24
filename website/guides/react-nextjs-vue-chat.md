---
title: Add a chat widget to React, Next.js, Vue or Nuxt
description: How to add the script, open the chat from your own button, tell it which product is on screen, handle route changes and set a Content Security Policy.
group: connect
order: 4
updated: 2026-12-23
---
You add Popbell with a single script tag loaded once for the whole app. There is no npm package and no React or Vue component, so you control it through a small JavaScript API on `window.Popbell`. It runs in a shadow root outside your component tree and detects route changes automatically. You need [a Popbell server](install-on-your-server.html) and the line of code from its console, under “Channels › Website”.

## Load the script once

**React or Vue with Vite:** paste the line into `index.html`, before `</body>`.

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

**Next.js:** use `next/script` in the root layout, `app/layout.tsx`. It [loads the script once](https://nextjs.org/docs/app/guides/scripts), even as the visitor moves from one route to another.

```tsx
import Script from 'next/script';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script src="https://popbell.example.com/popbell.js" data-site="site_xxx" />
      </body>
    </html>
  );
}
```

**Nuxt:** add it to the head in `nuxt.config.ts`.

```ts
export default defineNuxtConfig({
  app: {
    head: {
      script: [{ src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: true }],
    },
  },
});
```

Add your development server's address, such as `http://localhost:3000`, under “Settings › Allowed websites”. Otherwise the button will not appear, and the browser console will say that Popbell is not available on this address.

With Next.js, “Check” in the Popbell console reports “The code is on the page, and another script loads it”. That check only reads the HTML returned by the server, whereas `next/script` adds the tag later in the browser. Open the page to confirm the button appears.

## Call it from your components

Calls go through `push`, which also works before the script has loaded. In TypeScript, this one file is enough:

```ts
// popbell.ts
type Call = [method: string, ...args: unknown[]];

declare global {
  interface Window {
    Popbell?: { push(...calls: Call[]): unknown };
  }
}

export function popbell(...call: Call): void {
  (window.Popbell ??= []).push(call);
}
```

Call it inside event handlers and effects, since `window` does not exist on the server.

## Open the chat from your own button

```tsx
<button type="button" onClick={() => popbell('open')}>Ask a question</button>
```

`popbell('ask', 'How long is the warranty?')` opens the chat and asks right away. `popbell('talkToHuman')` asks for a person.

If you want your button to be the only way to open the chat, add `data-hidden="true"` to the script tag. Because the default round button is hidden, your own button will also need to show when a reply from your staff arrives. Subscribe once in a component that stays mounted:

```ts
popbell('on', 'human', ({ unread }: { unread: boolean }) => setUnread(unread));
```

On pages listed under “Pages without the assistant”, your button will not do anything either.

## Tell it what is on the screen

The assistant sees the address, the title and the visible text of a page. For anything not shown on the page, such as the selected variant, pass it with `setContext`. Those values stay until you replace them, and changing routes does not clear them. Clear them when the component unmounts, or the assistant will answer questions on the next page using the previous product's details.

React and Next.js, with `'use client'` at the top of the file:

```tsx
export function ProductContext({ sku, stock }: { sku: string; stock: string }) {
  useEffect(() => {
    popbell('setContext', { sku, stock });
    return () => popbell('setContext', {});
  }, [sku, stock]);
  return null;
}
```

Vue and Nuxt, in `<script setup>`:

```ts
onMounted(() => {
  watch(() => props.product, ({ sku, stock }) => popbell('setContext', { sku, stock }), { immediate: true });
});
onBeforeUnmount(() => popbell('setContext', {}));
```

Each call replaces all previous values. Popbell keeps up to 20 entries, with up to 200 characters each. Because they are sent to the AI model along with the visitor's question, leave out anything private. Handling signed-in visitors works separately: [your server signs that](https://github.com/nersscom/popbell/blob/main/docs/INTEGRATE.md#let-the-assistant-recognise-signed-in-visitors), and you pass it with `identify`.

## Make sure the server can read your pages

This is where single-page apps differ most from other websites. Popbell builds its knowledge from the HTML that your server returns. With Next.js and Nuxt, the text is usually already in that HTML. A React or Vue app without server rendering returns an empty shell, and “Knowledge” shows how many of those pages were skipped.

To read them, start Popbell with `./start.sh --browser` so it opens those pages in Chromium. Two things still do not work: text that your app loads with POST requests, and routes behind a `#`. Addresses such as `/#/pricing` and `/#/about` count as a single page, so use your router's history mode.

## With a Content Security Policy

Allow your Popbell server's address in two places:

```
script-src https://popbell.example.com; connect-src https://popbell.example.com;
```

If `script-src` contains `'strict-dynamic'`, as in the [example with nonces in the Next.js documentation](https://nextjs.org/docs/app/guides/content-security-policy), browsers ignore the addresses in that directive. Pass the nonce to the script instead with `<Script nonce={nonce} … />`. You still need the `connect-src` entry either way.

## What to expect

- Clicking a source loads that page in full instead of going through your router. The conversation stays intact afterwards, though any state kept only in memory is lost.
- The chat takes its colours from your page, or from “Appearance” in the console. You cannot restyle the inside of the chat with your own CSS.
- In React Native, there is no web page to place a script tag in. The [guide for apps](chat-in-your-app.html) explains how to load it using a web view.

The Next.js and Nuxt documentation was checked on 23 December 2026, with Next.js 16.
