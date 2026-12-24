---
title: Add an AI support chat to an iOS, Android or Flutter app
description: Open the chat in a web view with one file per platform, recognise signed-in users, and know what happens to replies when the app is closed.
group: connect
order: 6
updated: 2026-12-23
---
Your app opens the chat page from your Popbell server in a web view. There is one file to copy into your project for each platform: iOS, Android, HarmonyOS, Flutter and React Native. It isn't an SDK, and it can't send push notifications: the visitor only sees a reply from your staff the next time they open the chat. If your support depends on those replies reaching people quickly, read [the section about replies](#what-happens-to-replies-when-the-chat-is-closed) first.

## Turn on the chat page

In the Popbell console, open “Channels › Link and QR code” and press “Turn on the chat page”. Until you do, that address returns a 404. Then open the link on your phone:

```
https://popbell.example.com/chat/site_xxx
```

What you see there is what your app will show. Your server needs [an HTTPS address](install-on-your-server.html).

## Copy the file for your platform

“Channels › App” in the console shows the code for each platform, with your address and ID already filled in. The same files are in the [repository](https://github.com/nersscom/popbell/tree/main/integrations/app).

| Platform | File | What it needs |
|---|---|---|
| iOS 14 or newer | `ChatViewController.swift` | Nothing else |
| Android | `ChatActivity.kt` | `activity`, `core` and `webkit` of androidx, the `INTERNET` permission, an entry in the manifest |
| HarmonyOS 5 or newer | `ChatPage.ets` | The permission `ohos.permission.INTERNET` |
| Flutter | `chat_page.dart` | The packages `webview_flutter` 4 and `url_launcher` |
| React Native | `Chat.tsx` | The package `react-native-webview` |

Next, open the chat from a button in your app. On iOS:

```swift
present(ChatViewController(title: "G2 drum roaster"), animated: true)
```

On Android:

```kotlin
startActivity(ChatActivity.intent(this, title = "G2 drum roaster"))
```

In Flutter:

```dart
Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ChatPage(title: 'G2 drum roaster')));
```

The chat opens over your app and has a close button at the top. Ask something, tap the source below the answer, and your website should open in the phone's browser. If the close button is missing, the chat page can't reach your app. Compare your code with the original file, especially the name `PopbellHost`.

## Say which screen the visitor comes from

The assistant can't see the screens in your app. The `title` in the examples tells it what the visitor was looking at, so a question like “how do I clean it?” refers to the right product.

If your website has a page about the same thing, add its address to the link as `url`, and the visitor will get the questions suggested for that page. Facts go into parameters such as `var.model=G2`. Because all of these end up in the web page's address, don't put anything private there.

The answers come from your website and the files you upload. Help text that exists only inside the app has to be [uploaded](train-on-your-own-content.html).

## Recognise users who are signed in

Without this step, every visitor is anonymous, which is enough for many apps. With it, the conversation follows the user to another phone, and your staff see their name.

1. In the console, copy the secret under “Channels › Signed-in visitors” and store it on your own server.
2. Your server signs a short-lived token (a JWT) with the user's ID and name. The [integration guide](https://github.com/nersscom/popbell/blob/main/docs/INTEGRATE.md#let-the-assistant-recognise-signed-in-visitors) has the code for Node, Python, PHP, Java and Go.
3. The app fetches the token from your server and passes it as `identity` when it opens the chat.

Never put the secret inside the app. Anyone can unpack an app, and with the secret they could pretend to be any of your users. Once a user signs out, opening the chat without `identity` starts it without their conversation.

## What happens to replies when the chat is closed

The conversation is still there the next time the visitor opens the chat, even after restarting the app. While the chat is closed, no replies arrive. The files above shut down the web view when the visitor closes it, and the operating system pauses app web views in the background.

So a visitor who closes the chat before your staff answer may miss the reply. What helps:

- When nobody on your staff is available, the assistant asks for an email address or a phone number so you can [reply there](leads-and-after-hours.html).
- Your staff hear a sound in the console when a visitor asks for a person, and a group in Slack, Lark or WeCom can be notified. That shortens the wait.

The chat page also sends the app a message called `unread` with the number of new messages, but only while it is still running and hidden from view. That can't replace a push notification, and the platform files ignore it.

## Another framework, or a desktop app

There is also a sample for Electron. Any other web view works if it provides the page with a `PopbellHost` object that has a `postMessage` method. The chat page passes it one JSON string per message:

| Message | What your app does |
|---|---|
| `{"source":"popbell","type":"close"}` | Close the chat |
| `{"source":"popbell","type":"open","url":"https://…"}` | Open the address in the browser, only if it begins with `https` |

For a WeChat mini program, use [its own component](wechat-mini-program-chat.html).

## Before you send it to the store

Questions and any contact details visitors leave are stored on your server, and questions go to the AI model you have connected. Mention this in your privacy policy and in the privacy details the store asks for. [Where visitor data goes](where-visitor-data-goes.html) lists what is kept and for how long.
