---
title: Does a live chat widget slow down your website?
description: What Popbell's chat script does while a page loads, its measured size and effect on a phone, and how to measure any chat widget in your own browser.
group: safety
order: 3
updated: 2026-12-23
---
Every chat widget costs something: a download and some computing time in the visitor's browser. With Popbell, we measured about 42 kB more to download. The page appeared as quickly as before, but on a slowed-down phone the browser reported “loaded” about 0.4 seconds later. You can check this for any chat widget with the steps below.

## What the script does while the page loads

The line of code includes `async`, so the browser keeps building the page while it fetches the script. Once the script arrives, three things happen:

1. The script runs, waiting until the text of the page is there.
2. It asks your Popbell server for its settings and for questions that fit the page.
3. It draws the button in the corner. After 2.5 seconds, a suggested question may appear next to it.

It doesn't load any fonts, pictures or extra scripts, not even when a visitor opens the chat. For five minutes, the browser reuses its stored copy of the script. For a day after that, it keeps using that copy while fetching a new one in the background.

## What we measured

On December 23, 2026, we loaded the front page of the demo shop in this repository 21 times with the chat and 21 times without it, always with an empty cache. We tested in Chrome 158. For the phone test, we slowed the connection to 1.6 Mbit/s with a 150 ms delay and limited the processor to a quarter of its speed. The table shows the median result.

| | Phone, without | Phone, with | Desktop, without | Desktop, with |
|---|---|---|---|---|
| First text appears | 1.08 s | 1.09 s | 0.40 s | 0.39 s |
| Page counts as loaded | 0.93 s | 1.31 s | 0.16 s | 0.38 s |
| Computing time of scripts | 17 ms | 178 ms | 8 ms | 94 ms |
| Downloaded | 10.8 kB | 52.3 kB | 10.8 kB | 52.3 kB |

The script itself is 45 kB with gzip compression and 40 kB with Brotli, which Chrome uses. Unpacked, it is 114 kB.

Read these figures with care. The computer was busy with other work, so individual loads varied a lot. The demo page is very small, and both the shop and the chat ran on the same machine. On a real website, the browser also has to connect to your Popbell server, and the farther away the server is from the visitor, the longer that takes.

## Does anything on the page move?

The button sits over the page and pushes nothing aside. Google measures unexpected movement as [Cumulative Layout Shift](https://web.dev/articles/cls), and up to 0.1 counts as good. We measured 0 on both phone and desktop, even when the suggested question appeared next to the button. If you don't want that question, switch off “Suggest one question next to the launcher” under “Appearance”.

If a visitor chooses the sidebar, the page becomes narrower on purpose.

## Load the chat after everything else

If the time until “loaded” matters to you, you can wait to fetch the script until after that point. Replace the line of code with this:

```html
<script>
addEventListener('load', () => {
  const script = document.createElement('script');
  script.src = 'https://popbell.example.com/popbell.js';
  script.dataset.site = 'site_xxx';
  document.body.append(script);
});
</script>
```

In our test of 9 loads, the page counted as loaded no later than it did without the chat. The button appears a little later. When you use this setup, “Check” in the console says “The code is on the page, and another script loads it”, because “Check” doesn't run scripts itself. Open the page to see the button.

## Measure any chat widget yourself

1. Open your website in a private Chrome window so extensions don't interfere. Press F12 and choose “Network”.
2. Tick “Disable cache”, choose a slow connection in the throttling menu, and reload the page.
3. Wait ten seconds, because some widgets load more later.
4. Type `domain:` and the address of the chat provider into the filter box. The bar at the bottom shows how many requests match and how much data was transferred. Many widgets use several addresses, so check the list under “3rd-party requests” as well.
5. Click the chat button and see what else loads.
6. Now remove the widget from a test copy of the page and compare. In “Lighthouse”, run each version five times and take the middle result, because individual runs vary.

Compare your own pages rather than relying on providers' figures, ours included.

## What Popbell can't do about speed

- It can't make a slow page fast. Look at large pictures and other scripts first.
- It doesn't have servers around the world. The script loads from your server unless you put a CDN in front of it.
- It can't load without JavaScript.

If the server can't be reached, the button doesn't appear and the rest of your page works as usual. For how to add the line in the first place, see [adding a chatbot to your website](add-ai-chat-to-your-website.html).
