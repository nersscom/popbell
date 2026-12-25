# Put the assistant anywhere

English | [中文](INTEGRATE.zh.md)

The same assistant can sit on your website, be a link you send, fill part of a page, or live in a mini program or an app. Content, look and limits are set once in the console and apply everywhere.

| Where | What to use | What it takes |
|---|---|---|
| Every page of a website | [One line of code](#on-a-website-one-line-of-code) | Access to the page template |
| Chats, posters, account menus | [A link or QR code](#without-a-page-to-edit-send-a-link) | Nothing |
| A tablet or touch screen in a shop | [The chat page, full screen](#on-a-tablet-or-touch-screen-in-a-shop) | A screen with internet access |
| Part of a page | [An iframe](#inside-part-of-a-page) | Access to the page |
| WeChat mini program | [A native component](#in-a-wechat-mini-program) | A company account, a domain with an ICP filing |
| iOS, Android, HarmonyOS, desktop | [Open the chat page](#in-your-own-app) | One small file per platform |

Below, replace `https://popbell.example.com` with the address of your Popbell and `site_xxx` with the site ID from the console.

## On a website: one line of code

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

Put it before `</body>` on every page. Most websites have a shared footer or template, where adding it once is enough. Where that is depends on how the website is made.

**Websites with a dashboard**

| Platform | Where |
|---|---|
| WordPress | Install the plugin WPCode, open "Code Snippets → Header & Footer" and paste the line under Footer |
| Shopify | "Online Store → Themes → ⋯ → Edit code", open `layout/theme.liquid` and paste it before `</body>`. Duplicate the theme first, as a backup. The checkout does not use this file, so the assistant is not shown there |
| Wix | "Settings → Custom Code", add the line, choose "All pages" and "Body - end". The website has to be published and have its own domain |
| Webflow | "Site settings → Custom code → Footer code", save and publish again. Needs a paid Site plan or Workspace |

**Google Tag Manager**

It removes `data-` attributes from `<script>`, so the line itself does not work there. Create a "Custom HTML" tag with the trigger "All Pages" and this content:

```html
<script>
  (function () {
    var script = document.createElement('script');
    script.src = 'https://popbell.example.com/popbell.js';
    script.async = true;
    script.setAttribute('data-site', 'site_xxx');
    document.body.appendChild(script);
  })();
</script>
```

Visitors with an ad blocker do not load Tag Manager and therefore get no assistant. If you can edit the template, that is the better place.

**Static websites behind nginx**

With many pages and no shared template, nginx can add the line as it sends a page. Put this into `server { }`, which the Baota panel (宝塔) shows under 网站 → 设置 → 配置文件 (Website, Settings, Configuration file):

```nginx
sub_filter '</body>' '<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script></body>';
sub_filter_once on;
```

If the website is a reverse proxy, also add `proxy_set_header Accept-Encoding "";`, because nginx cannot change what is already compressed.

**Next.js**, in `app/layout.tsx`:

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

**Nuxt**, in `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  app: {
    head: {
      script: [{ src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: true }],
    },
  },
});
```

**Single-page apps with Vue, React or similar**: put the line into `index.html` before `</body>`, not into a component. The assistant notices when the route changes and suggests questions for the new page.

**VitePress**, in `.vitepress/config.ts`:

```ts
export default defineConfig({
  head: [['script', { src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: '' }]],
});
```

**Docusaurus**, in the config object of `docusaurus.config.js`:

```js
scripts: [{ src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: true }],
```

### The button does not show up

Start with “Check” under “Channels › Website” in the console: the server opens your page and names the reason. These are the common ones:

- The address is not one of the "Allowed websites" in the console. Subdomains and test servers have to be added on their own.
- The website has a Content-Security-Policy. The [user guide](GUIDE.md#if-your-website-has-a-content-security-policy) lists what to allow.
- The website uses HTTPS but `popbell.js` is loaded over HTTP, which browsers block. Give Popbell HTTPS as well, see the [deployment guide](DEPLOY.md).

### On unusual pages and on phones

The window keeps its place on pages that move, filter or zoom `<html>` or `<body>`. Two things are different there:

- With a `transform`, `perspective` or `contain` on `<html>`, a browser that does not know the popover API (before Chrome 114, Safari 17 and Firefox 125) puts the button at the end of the page instead of the corner of the window. Set the property on an element inside `<body>` if such browsers matter to you.
- With `zoom` on `<html>`, the button and the window become larger or smaller along with the page.

On a phone the window covers the screen. In Chrome for Android, from version 126, the Back button closes it. Safari and Firefox go back to the page before, where the conversation continues.

To open the assistant from a button or menu of your own, or to tell it which product the visitor is looking at, see the [JavaScript API](GUIDE.md#options-of-the-widget-and-the-javascript-api).

## Without a page to edit: send a link

Every website in the console can have a chat page of its own. Once you have turned it on under “Channels › Link and QR code”, this link works:

```
https://popbell.example.com/chat/site_xxx
```

Send it in a chat, add it to an email signature, or print the QR code from the console on posters, packaging and table signs. The chat page is off by default.

The link takes parameters. With a QR code of its own on each machine, for example, the assistant knows which one the visitor is standing in front of:

| Parameter | What it does | Example |
|---|---|---|
| `title` | What the visitor comes from, which the assistant takes into account | `title=G2 drum roaster` |
| `url` | The page of your website the visitor comes from. Its questions are suggested | `url=https://gulu.example/g2` |
| `ask` | Asks this question right away | `ask=How do I descale it?` |
| `var.name` | A fact, any number of them, nothing private | `var.model=G2` |
| `lang` | `zh` or `en` | `lang=en` |
| `theme` | `light` or `dark` | `theme=dark` |

Spaces and special characters have to be encoded. `encodeURIComponent('How do I descale it?')` in a browser console does that.

### Menu of a WeChat official account

In the WeChat admin platform, open 内容与互动 → 自定义菜单 (Content and interaction, Custom menu), add an item that opens a web page (跳转网页), and enter the link. Subscription accounts that are not verified cannot link to other websites from the menu. They can put the QR code into an automatic reply or an article.

### On a tablet or touch screen in a shop

Open the link full screen in the browser of the screen, for example `https://popbell.example.com/chat/site_xxx?title=Screen%20in%20the%20shop`. Two things need a decision before customers use it:

- **The next customer must not see what the one before asked.** The chat page keeps the conversation and does not clear itself. “New conversation” in its menu deletes it, also on the server. A kiosk browser can do it after some time without input: it has to delete the web storage and load the link again.
- **All questions come from one IP address.** The defaults are 15 per minute and 200 per day for one address. Raise them in the settings under “Usage and abuse protection” if your shop is busy.

A tap on a source unfolds the passage, and “Open original” opens the web page in a new tab, so make sure that the browser finds its way back. [This guide](https://popbell.dev/guides/chat-on-a-shop-screen.html) names the settings of two kiosk browsers.

## Inside part of a page

When the chat should have a fixed place on a page, such as "Contact us", turn on the chat page under “Channels › Link and QR code” and put it into an iframe:

```html
<iframe src="https://popbell.example.com/chat/site_xxx" title="Assistant" allow="clipboard-write"
  style="width: 100%; height: 640px; border: 0"></iframe>
```

The website around it has to be one of the "Allowed websites" in the console, or the browser shows nothing. Do not add a `sandbox` attribute, because it keeps conversations from being saved.

The chat page tells the page around it when the visitor closes the chat, and how many messages have arrived while the chat was out of sight. Links open in a new tab by themselves. To react to these messages, follow [web-iframe/index.html](../integrations/app/web-iframe/index.html).

## In a WeChat mini program

There are two ways:

- **Native component:** copy one folder and add one tag per page. The assistant floats above your pages, unfolds sources and connects visitors with staff, as on the website.
- **web-view:** ten lines that open the chat page. It fills a page of its own and needs one more domain setting.

The [guide of the component](../integrations/wechat-miniprogram/README.md) has the steps, the attributes and the paperwork before a release. Neither way is available to accounts of individuals.

There is no native component for mini programs in Alipay, Douyin or Baidu. Their own `web-view` can open the chat page once its domain is registered there. Alipay and Douyin do not offer that to individuals.

## In your own app

The app opens the chat page in a web view. Each of these files can be copied as it is; change the server and the site ID at the top:

| Platform | File | Needs |
|---|---|---|
| iOS | [ChatViewController.swift](../integrations/app/ios/ChatViewController.swift) | Nothing |
| Android | [ChatActivity.kt](../integrations/app/android/ChatActivity.kt) | activity, core and webkit of androidx |
| React Native | [Chat.tsx](../integrations/app/react-native/Chat.tsx) | react-native-webview |
| Flutter | [chat_page.dart](../integrations/app/flutter/chat_page.dart) | webview_flutter, url_launcher |
| HarmonyOS | [ChatPage.ets](../integrations/app/harmony/ChatPage.ets) | Nothing |
| Electron | [chat.js and preload.js](../integrations/app/electron) | Nothing |

These files follow the current documentation of each platform, but we have not run them on real devices yet. Before you release, try on a phone: the keyboard, turning the phone on its side, a link in an answer, and the close button.

With another framework it is not much more work. Give the page an object named `PopbellHost` with a method `postMessage`. The chat page calls it with one JSON text per message:

| Message received | Action in the app |
|---|---|
| `{"source":"popbell","type":"close"}` | Close the chat |
| `{"source":"popbell","type":"open","url":"https://…"}` | Open the address in the system's browser, only if it starts with `https` |
| `{"source":"popbell","type":"ready"}` | The page can be used. May be ignored |
| `{"source":"popbell","type":"unread","count":1}` | There are messages the visitor has not seen. May be ignored |

Without this object the chat page has no close button.

## Let the assistant recognise signed-in visitors

When visitors are signed in on your website, you can tell the assistant who they are. Your colleagues then see whom they are talking to, and visitors find their conversation again on another device.

Your server has to sign this, or anybody could claim to be somebody else. The console shows owners a secret for each website under “Channels › Signed-in visitors”. Keep it on your server, and never put it into a web page, a mini program or an app.

What you sign is a JWT (HS256) with three claims:

| Claim | Content |
|---|---|
| `sub` | The user's ID in your system, up to 128 characters. Use an internal ID, not a phone number |
| `name` | What to call them, up to 80 characters. Optional |
| `exp` | When it expires, in seconds, at most 24 hours from now |

All of these use the standard library only.

**Node**

```js
import { createHmac } from 'node:crypto';

function signVisitor(user, secret) {
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: String(user.id), name: user.name, exp })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
```

**Python**

```python
import base64, hashlib, hmac, json, time

def sign_visitor(user_id, name, secret):
    def encode(data):
        return base64.urlsafe_b64encode(data).rstrip(b"=")

    claims = {"sub": str(user_id), "name": name, "exp": int(time.time()) + 3600}
    body = encode(b'{"alg":"HS256","typ":"JWT"}') + b"." + encode(json.dumps(claims).encode())
    signature = hmac.new(secret.encode(), body, hashlib.sha256).digest()
    return (body + b"." + encode(signature)).decode()
```

**PHP**

```php
function sign_visitor($userId, $name, $secret) {
    $encode = fn($data) => rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    $claims = ['sub' => (string) $userId, 'name' => $name, 'exp' => time() + 3600];
    $body = $encode('{"alg":"HS256","typ":"JWT"}') . '.' . $encode(json_encode($claims));
    return $body . '.' . $encode(hash_hmac('sha256', $body, $secret, true));
}
```

**Java** (its standard library has no JSON, so this one signs a numeric ID only; to add `name`, build `claims` with the JSON library of your project)

```java
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

static String signVisitor(long userId, String secret) throws GeneralSecurityException {
    Base64.Encoder encoder = Base64.getUrlEncoder().withoutPadding();
    String header = "{\"alg\":\"HS256\",\"typ\":\"JWT\"}";
    String claims = "{\"sub\":\"" + userId + "\",\"exp\":" + (Instant.now().getEpochSecond() + 3600) + "}";
    String body = encoder.encodeToString(header.getBytes(StandardCharsets.UTF_8)) + "."
        + encoder.encodeToString(claims.getBytes(StandardCharsets.UTF_8));
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
    return body + "." + encoder.encodeToString(mac.doFinal(body.getBytes(StandardCharsets.UTF_8)));
}
```

**Go**

```go
import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"time"
)

func signVisitor(userID, name, secret string) (string, error) {
	claims, err := json.Marshal(map[string]any{
		"sub": userID, "name": name, "exp": time.Now().Add(time.Hour).Unix(),
	})
	if err != nil {
		return "", err
	}
	encode := base64.RawURLEncoding.EncodeToString
	body := encode([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + encode(claims)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(body))
	return body + "." + encode(mac.Sum(nil)), nil
}
```

Then hand it to the assistant, depending on where it is:

- **Website:** `(window.Popbell ||= []).push(['identify', 'TOKEN'])` in the page, before or after `popbell.js`.
- **Chat page, iframe, app:** at the end of the link, `https://popbell.example.com/chat/site_xxx#identity=TOKEN`. What follows `#` is not sent to the server, so it does not end up in a log. The app files above have a parameter `identity`.
- **Mini program:** in the attribute `identity` of the tag.

On a website, a conversation that began before signing in goes on afterwards. The chat page puts it away and opens the user's own latest conversation or a new one, because a link with an identity can come from anybody. At the top of the page visitors see who they are signed in as, so put a `name` into the JWT that they recognize.

When the visitor signs out, call `Popbell.push(['identify', null])` on the website, or empty `identity` in the mini program. The assistant then starts a new conversation, so the next person on this device does not see the old one.

## What each place cannot do

| Where | Limits |
|---|---|
| iframe | Browsers keep its data apart for every website around it, so a conversation in an iframe is not the one on the chat page itself. Signed-in visitors have the same one in both |
| Pages opened in WeChat | When WeChat clears its cache, visitors who are not signed in lose their conversation |
| web-view in a mini program | Always fills the page. A tap on a source copies its address, because only registered domains can be opened |
| Mini program component | Cannot open links to your website either and copies them. WeChat cuts the connection when visitors leave, so there are no notifications |
| Apps | A web view cannot send system notifications. Replies from staff appear the next time the visitor opens the chat |
| Everywhere | Site ID and AppID are public, and a script can pretend to come from your website. The limits in the console are what caps your costs |
