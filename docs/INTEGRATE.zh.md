# 把助手放到哪里都行

[English](INTEGRATE.md) | 中文

同一个助手可以放在网站上，发成一个链接，嵌进网页的一角，也可以装进小程序和 App。内容、样式和限额都在后台改，改完各处一起生效。

| 你想放在哪里 | 用什么 | 要准备什么 |
|---|---|---|
| 网站的每个页面 | [一行代码](#网站加一行代码) | 能改网页模板 |
| 聊天群、海报、公众号菜单 | [链接或二维码](#没有网页可以改发一个链接) | 无 |
| 店里的平板、触摸屏 | [全屏打开聊天页](#店里的平板或触摸屏) | 一块能上网的屏幕 |
| 网页里的一块区域 | [iframe](#嵌进网页的一块区域) | 能改网页 |
| 微信小程序 | [原生组件](#微信小程序) | 非个人主体、备案的域名 |
| iOS、Android、鸿蒙、桌面软件 | [打开聊天页](#自己的-app) | 每个平台一个小文件 |

下文的 `https://popbell.example.com` 换成你的 Popbell 地址，`site_xxx` 换成后台给出的站点 ID。

## 网站：加一行代码

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

放在每个页面的 `</body>` 之前。大多数网站有公共的页脚或模板，加一次就够。具体贴在哪里，看你的网站是怎么做的。

**在后台里粘贴的网站**

| 平台 | 位置 |
|---|---|
| WordPress | 安装插件 WPCode，打开“Code Snippets → Header & Footer”，贴进 Footer 一栏 |
| Shopify | “在线商店 → 模板 → ⋯ → 编辑代码”，打开 `layout/theme.liquid`，贴在 `</body>` 之前。先复制一份模板备用。结账页不经过这个文件，不会出现助手 |
| Wix | “Settings → Custom Code”，添加代码，选“All pages”和“Body - end”。网站要先发布并绑定域名 |
| Webflow | “Site settings → Custom code → Footer code”，保存后重新发布。需要付费的站点套餐或工作区套餐 |

**Google 跟踪代码管理器（GTM）**

它会去掉 `<script>` 上的 `data-` 属性，所以不能直接贴那一行。新建“自定义 HTML”代码，触发条件选“All Pages”，内容写：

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

装了广告拦截的访客会连 GTM 一起拦掉，看不到助手。能改模板时，优先改模板。

**宝塔面板和静态网站**

页面很多、又没有公共模板时，让 nginx 在返回网页时加上这一行。在宝塔的“网站 → 设置 → 配置文件”里，把下面两行写进 `server { }`：

```nginx
sub_filter '</body>' '<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script></body>';
sub_filter_once on;
```

如果这个网站是反向代理，还要加一行 `proxy_set_header Accept-Encoding "";`，因为 nginx 改不了已经压缩过的内容。

**Next.js**，写在 `app/layout.tsx`：

```tsx
import Script from 'next/script';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        {children}
        <Script src="https://popbell.example.com/popbell.js" data-site="site_xxx" />
      </body>
    </html>
  );
}
```

**Nuxt**，写在 `nuxt.config.ts`：

```ts
export default defineNuxtConfig({
  app: {
    head: {
      script: [{ src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: true }],
    },
  },
});
```

**Vue、React 等单页应用**：贴进 `index.html` 的 `</body>` 之前，不要写在组件里。切换路由时助手会自己跟上，推荐的问题也随之更新。

**VitePress**，写在 `.vitepress/config.ts`：

```ts
export default defineConfig({
  head: [['script', { src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: '' }]],
});
```

**Docusaurus**，写在 `docusaurus.config.js` 的配置对象里：

```js
scripts: [{ src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: true }],
```

### 装好了却没看到按钮

先在后台的“接入 › 网站”里点“检查”，服务器会打开你的页面，直接说出原因。常见的有这几种：

- 这个网址不在后台的“允许使用的网站”里。子域名和测试环境的地址要单独加上。
- 网站设置了 CSP。需要放行的地址见 [使用说明](GUIDE.zh.md#网站有内容安全策略csp时)。
- 网站是 HTTPS，而 `popbell.js` 的地址是 HTTP，浏览器会拦截。给 Popbell 也配上 HTTPS，见[部署指南](DEPLOY.zh.md)。

### 特殊的页面和手机上

页面给 `<html>` 或 `<body>` 加了位移、滤镜或缩放，助手的位置也不会乱。只有两种情况不同：

- `<html>` 上有 `transform`、`perspective` 或 `contain`，而浏览器又不支持 popover（Chrome 114、Safari 17、Firefox 125 之前的版本）时，图标会跑到整个页面的最下面，而不是窗口右下角。如果要照顾这些旧浏览器，把这个样式写到 `<body>` 里面的元素上。
- `<html>` 上有 `zoom` 时，图标和窗口跟着页面一起放大或缩小。

手机上，对话窗口占满屏幕。安卓版 Chrome 从 126 起，按返回键会关闭窗口。Safari 和 Firefox 会退回上一个网页，对话在那里可以接着聊。

在按钮上、菜单里直接打开助手，或者告诉它访客正在看哪个商品，见 [JavaScript 接口](GUIDE.zh.md#挂件的选项和-javascript-接口)。

## 没有网页可以改：发一个链接

每个网站都可以有一个整页的聊天页，在后台的“接入 › 链接和二维码”里打开后就能用：

```
https://popbell.example.com/chat/site_xxx
```

发到群里，写进邮件签名，或者把后台给出的二维码印在海报、包装和桌牌上。聊天页默认是关闭的。

链接后面可以带参数。例如每台机器贴一个自己的二维码，扫开后助手就知道问的是哪一台：

| 参数 | 作用 | 例子 |
|---|---|---|
| `title` | 访客从哪里来，助手回答时会参考 | `title=G2 滚筒烘焙机` |
| `url` | 访客来自你网站的哪个网页，会推荐那一页的问题 | `url=https://gulu.example/g2` |
| `ask` | 打开就问这个问题 | `ask=怎么除垢` |
| `var.名称` | 一条事实，可以写多个，不要放隐私 | `var.型号=G2` |
| `lang` | `zh` 或 `en` | `lang=en` |
| `theme` | `light` 或 `dark` | `theme=dark` |

中文和空格要先编码。在浏览器控制台运行 `encodeURIComponent('怎么除垢')` 可以得到编码后的文字。

### 微信公众号菜单

在微信公众平台打开“内容与互动 → 自定义菜单”，添加一个菜单，类型选“跳转网页”，填上面的链接。未认证的订阅号不能在菜单里放外部网址，可以把二维码放进自动回复或文章里。

### 店里的平板或触摸屏

用屏幕自己的浏览器全屏打开这个链接，例如 `https://popbell.example.com/chat/site_xxx?title=%E5%BA%97%E9%87%8C%E7%9A%84%E5%B1%8F%E5%B9%95`。给顾客用之前，先定好两件事：

- **下一位顾客不该看到上一位问了什么。** 聊天页会保留对话，不会自己清空。菜单里的“新对话”能把它删掉，服务器上的记录也一起删。展示专用的浏览器可以在一段时间没人操作以后自动清：让它清除网页存储，再重新打开链接。
- **所有提问都来自同一个 IP 地址。** 默认每个 IP 每分钟 15 次、每天 200 次。人多的店，请在设置的“用量与防滥用”里调高。

点出处会展开原文，再点“打开原文”就在新标签页里打开网页，要确认浏览器回得到聊天页。两种展示专用浏览器的设置写在[这篇指南](https://popbell.dev/guides/chat-on-a-shop-screen.zh.html)里。

## 嵌进网页的一块区域

想让聊天固定占据页面的一部分，例如“联系我们”页，就在后台的“接入 › 链接和二维码”里打开聊天页，再把它放进 iframe：

```html
<iframe src="https://popbell.example.com/chat/site_xxx" title="助手" allow="clipboard-write"
  style="width: 100%; height: 640px; border: 0"></iframe>
```

外面这个网页要在后台的“允许使用的网站”里，否则浏览器不会显示聊天页。不要加 `sandbox` 属性，它会让对话保存不下来。

访客关闭聊天，或者聊天不在眼前时来了新消息，聊天页会通知外面的网页；链接由它自己在新标签页打开。需要处理这些通知的话，照着 [web-iframe/index.html](../integrations/app/web-iframe/index.html) 写。

## 微信小程序

有两种做法：

- **原生组件：** 复制一个文件夹，每页加一行标签。助手浮在商品页上，和网站上一样能展开出处、转人工。
- **web-view：** 用十行代码打开聊天页。它占满整页，浮不起来，还要多配一项业务域名。

步骤、属性和上线前要办的手续，见[小程序组件的说明](../integrations/wechat-miniprogram/README.zh.md)。两种做法都不支持个人主体。

支付宝、抖音和百度的小程序没有原生组件，可以用它们各自的 `web-view` 打开聊天页，同样要配置业务域名；支付宝和抖音不对个人主体开放。

## 自己的 App

App 里放一个网页视图，打开聊天页。下面每个文件都可以直接复制，改掉开头的服务器地址和站点 ID 就能用：

| 平台 | 文件 | 依赖 |
|---|---|---|
| iOS | [ChatViewController.swift](../integrations/app/ios/ChatViewController.swift) | 无 |
| Android | [ChatActivity.kt](../integrations/app/android/ChatActivity.kt) | androidx 的 activity、core、webkit |
| React Native | [Chat.tsx](../integrations/app/react-native/Chat.tsx) | react-native-webview |
| Flutter | [chat_page.dart](../integrations/app/flutter/chat_page.dart) | webview_flutter、url_launcher |
| 鸿蒙 | [ChatPage.ets](../integrations/app/harmony/ChatPage.ets) | 无 |
| Electron | [chat.js 和 preload.js](../integrations/app/electron) | 无 |

这些文件按各平台现在的官方文档写成，我们还没有在真机上跑过。上线前请用手机试一遍：弹出键盘、横过来看、点回答里的链接、点关闭按钮。

其他框架自己写也不难。让网页视图提供一个名为 `PopbellHost` 的对象，带一个 `postMessage` 方法，聊天页会把消息作为一段 JSON 文字交给它：

| 收到的消息 | App 处理动作 |
|---|---|
| `{"source":"popbell","type":"close"}` | 关闭聊天 |
| `{"source":"popbell","type":"open","url":"https://…"}` | 用系统浏览器打开，只接受 `https` 开头的地址 |
| `{"source":"popbell","type":"ready"}` | 页面可以用了，可以不处理 |
| `{"source":"popbell","type":"unread","count":1}` | 有没看过的消息，可以不处理 |

没有这个对象时，聊天页不显示关闭按钮。

## 让助手认出已登录的访客

访客在你的网站上登录过，就可以把身份告诉助手：同事接待时能看到对方是谁，访客换一台设备，对话还能接上。

身份要由你的服务器签名，否则任何人都能冒充别人。在后台的“接入 › 已登录的访客”里拿到这个网站的密钥，只保存在服务器上，不要写进网页、小程序或 App。

服务器签的是一个 JWT（HS256），里面有三项：

| 字段 | 内容 |
|---|---|
| `sub` | 你系统里的用户编号，最多 128 个字符。用内部编号，不要用手机号 |
| `name` | 称呼，最多 80 个字符，可以不写 |
| `exp` | 过期时间，秒，最多 24 小时之后 |

下面的写法都只用标准库。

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

**Java**（标准库没有 JSON，所以这里只写数字编号；要加 `name`，用你项目里的 JSON 库生成 `claims`）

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

签好以后，按助手所在的位置交给它：

- **网站：** 在网页里写 `(window.Popbell ||= []).push(['identify', '签名'])`，放在 `popbell.js` 前后都行。
- **聊天页、iframe、App：** 接在链接最后，`https://popbell.example.com/chat/site_xxx#identity=签名`。`#` 后面的内容不会发给服务器，也就不会留在日志里。上面的 App 文件都有 `identity` 参数。
- **小程序：** 写在标签的 `identity` 属性里。

在网站上，登录前开始的对话登录后会接着进行。聊天页不会这样做：带身份的链接谁都可以发，所以它会收起登录前的对话，打开这位用户自己最近的一段，没有就开始新的。页面顶部会写明以谁的身份登录，签名里的 `name` 请用访客认得出的名字。

访客退出登录时，在网站上调用 `Popbell.push(['identify', null])`，小程序里把 `identity` 改成空。助手会开始一段新对话，下一个用这台设备的人看不到之前的内容。

## 各平台做不到的事

| 位置 | 限制 |
|---|---|
| iframe | 浏览器按外面的网站分开保存数据，所以 iframe 里的对话和直接打开聊天页的对话是两段。访客登录过就能接上 |
| 微信里打开的网页 | 微信清理缓存后，未登录访客的对话会消失 |
| 小程序的 web-view | 只能占满整页。点出处的链接是复制网址，因为它只能打开业务域名里的网页 |
| 小程序组件 | 不能打开网站的链接，也是复制网址。访客离开后微信会断开连接，收不到新消息提醒 |
| App | 网页视图不能发系统通知。App 关闭后，同事的回复要等访客下次打开才能看到 |
| 所有位置 | 站点 ID 和 AppID 是公开的，脚本可以伪造来源。能保证费用上限的是后台的限额 |
