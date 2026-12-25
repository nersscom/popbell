---
title: "In-store kiosk chat: a screen that answers questions"
description: Open the chat page full screen on a tablet or touch screen in your shop. How to clear it between customers, which limits to raise, and what it can't do.
group: connect
order: 7
updated: 2026-12-25
---
A tablet or a touch screen with internet access is enough. Turn on the chat page in the Popbell console, open its link full screen in a browser, and customers can ask about prices, opening hours, parking and returns while they stand in your shop. There is no app to build. You don't need a website either: write your price list and your rules into a Word or PDF file, upload it, and the answers come from there.

The part that needs some thought is the change of customers. They share one screen, and nobody should see what the person before them asked. [This section](#clear-the-conversation-before-the-next-customer) shows how to handle it.

## Write down what people ask inside the shop

Someone who is already in the shop asks other things than someone on your website: whether they can try it on, who repairs it, where the restroom is, where to park. Websites often leave that out. Put it into a document of its own, upload it and run Prep. [Training it on your own content](train-on-your-own-content.html) explains how to write such a document.

Leave out numbers that change every day, such as stock. Popbell isn't connected to your till and only repeats what your text says.

## Turn on the chat page and open it full screen

1. In the console, open “Channels › Link and QR code” and press “Turn on the chat page”. You get a link.
2. Open the link in the browser of the screen. If you add `?title=Screen%20in%20the%20shop` to it, the assistant knows where the question comes from.
3. Lock the browser to this page. On an Android tablet, a kiosk browser such as Fully Kiosk Browser does that. An iPad has Guided Access in its settings. On Windows, Edge has a [kiosk mode](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-configure-kiosk-mode).

![The chat page fills the screen of a tablet: a customer asks for the difference between the G1 and the G2, with the answer, its source and more questions below](images/en/screen.webp)

The chat page fills the whole screen, upright or sideways. The screen needs touch or a keyboard, because questions can't be spoken.

## Clear the conversation before the next customer

Popbell remembers the conversation in the browser. On a customer's own phone that is useful, and on a shared screen it isn't. The chat page doesn't clear itself. There are three ways to do it:

- **Someone presses “New conversation”.** It is in the menu at the top of the chat page. After a confirmation the conversation is deleted, also on the server. A small sign next to the screen can ask customers to do it.
- **The browser clears itself after a while.** In Fully Kiosk Browser, the settings for [automatic reload](https://www.fully-kiosk.com/docs/en/configuration/web-auto-reload) have “Auto Reload on Idle”, where you enter the seconds, “Delete Webstorage on Auto Reload” and “Recreate Tabs on Reload”. Switch on all three. Edge ends a session of the type “public browsing” after 5 minutes without input. It doesn't open again by itself: Assigned Access in Windows has to restart it.
- **The screen only shows the QR code.** Customers scan it and ask on their own phone. The conversation stays there, and nobody has to queue.

With the second and third way, the conversations are still on your server, like those from a website, for 90 days unless you change that.

## Raise the limits for one address before you open

To keep scripts out, Popbell limits how many questions come from one IP address: 15 per minute and 200 per day, unless you change it. The screen has the same address as everybody on your shop's Wi-Fi. For a busy shop, raise “Questions per IP per minute” and “Questions per IP per day” in the settings, under “Usage and abuse protection”. The daily token budget can stay as it is and still caps the cost.

## What it can't do in a shop

- It doesn't take orders or payments, hand out queue numbers, or look up stock and loyalty points.
- A tap on a source unfolds the passage below the answer. “Open original” then opens the web page in a new tab, and a locked browser may have no way back. Let it return to the chat page after a while, and try that before you put the screen up.
- It needs an internet connection.
- “Talk to a person” only works while a colleague is set to “Available” in the console. If your staff is standing next to the screen, you can switch off “Let visitors talk to a person”. The setting counts for the whole website, so the button disappears there too.

Customers can also ask in other languages. With an AI model connected, Popbell tries to answer in the language of the question, even if your text is only in English. The buttons and hints are in English and Chinese.
