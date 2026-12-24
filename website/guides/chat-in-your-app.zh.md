---
title: App 里怎么加 AI 客服：iOS、安卓、鸿蒙、Flutter
description: 每个平台复制一个文件，用网页视图打开聊天页。怎么认出已登录的访客，怎么带上商品名，关掉以后还能不能收到回复。
group: connect
order: 6
updated: 2026-12-23
---
在 App 里放一个网页视图，打开 Popbell 服务器上的聊天页就行。iOS、安卓、鸿蒙、Flutter 和 React Native 各有一个现成的文件，复制进项目，改两行就能用。它不是 SDK，也发不了推送：访客关掉聊天后，你同事的回复要等他下次打开才看得到。很依赖人工回复的话，先看[这一节](#关掉聊天以后-回复怎么办)再决定。

## 先开启聊天页

在 Popbell 后台打开“接入 › 链接和二维码”，点“开启聊天页”。没开启之前，这个地址是 404。开启后先用手机打开链接看看：

```
https://popbell.example.com/chat/site_xxx
```

App 里显示的就是这一页。服务器要能用 HTTPS 访问；放在中国大陆的话，域名要先备案，见[怎么安装](install-on-your-server.zh.html)。

## 复制对应平台的文件

后台的“接入 › App”里有各个平台的代码，服务器地址和站点编号已经替你填好。[代码仓库](https://github.com/nersscom/popbell/tree/main/integrations/app)里是同样的文件，那里的地址要自己改。

| 平台 | 文件 | 需要什么 |
|---|---|---|
| 鸿蒙（HarmonyOS 5 以上） | `ChatPage.ets` | 权限 `ohos.permission.INTERNET` |
| 安卓 | `ChatActivity.kt` | androidx 的 `activity`、`core`、`webkit`，`INTERNET` 权限，在 manifest 里登记 |
| iOS 14 以上 | `ChatViewController.swift` | 不需要别的 |
| Flutter | `chat_page.dart` | `webview_flutter` 4 和 `url_launcher` |
| React Native | `Chat.tsx` | `react-native-webview` |

然后在你的“联系客服”按钮里打开它。安卓：

```kotlin
startActivity(ChatActivity.intent(this, title = "G2 滚筒烘焙机"))
```

iOS：

```swift
present(ChatViewController(title: "G2 滚筒烘焙机"), animated: true)
```

鸿蒙：

```ts
const params = new ChatParams();
params.title = 'G2 滚筒烘焙机';
this.getUIContext().getRouter().pushUrl({ url: 'pages/ChatPage', params: params });
```

聊天会盖在 App 的界面上，顶部有关闭按钮。问一句，再点答案下面的出处，应该会用手机浏览器打开你的网页。没有关闭按钮，说明网页和 App 没有接通，对照文件检查一遍，尤其是 `PopbellHost` 这个名字有没有写错。

## 告诉它访客从哪个界面来

助手看不到 App 的界面。上面的 `title` 就是用来告诉它的，这样访客问“怎么清洗”，它才知道说的是哪一款。

官网上有同一个商品时，可以在链接里再加 `url`，填那个网页的地址，访客会看到为那一页准备的问题。型号之类的信息写成 `var.型号=G2`，中文要先编码。这些参数都会出现在网址里，不要放手机号和订单信息。

答案来自你的网站和上传的文件。只写在 App 里的帮助内容，要另外[上传一份](train-on-your-own-content.zh.html)。

## 认出已登录的用户

不做这一步，访客都是匿名的，聊天照样能用。做了以后，访客换一台手机还能接着聊，同事接待时也看得到称呼。

1. 在后台的“接入 › 已登录的访客”里拿到密钥，存在你自己的服务器上。
2. 你的服务器用密钥签一个短期有效的 JWT，里面有用户的编号和称呼。Node、Python、PHP、Java 和 Go 的写法见[接入指南](https://github.com/nersscom/popbell/blob/main/docs/INTEGRATE.zh.md#让助手认出已登录的访客)。
3. App 打开聊天之前，先向你的服务器要这个签名，通过 `identity` 参数传进去。

密钥不能写进 App。安装包谁都能拆开，别人拿到密钥就能冒充你的任何一个用户。用户退出登录后，打开聊天时不再传 `identity`，就看不到之前的对话了。

## 关掉聊天以后，回复怎么办

对话会保存下来，App 重启后再打开，之前的聊天还在。但关掉期间收不到任何消息：上面的文件在访客关闭聊天时会结束网页视图，App 退到后台时，系统也会暂停它。

所以如果同事还没回复，访客就把聊天关了，这条回复他很可能看不到。可以这样补：

- 没有同事在线时，助手会请访客留下手机号、微信号或邮箱，你再[主动联系](leads-and-after-hours.zh.html)。
- 有人要转人工时，后台会响提示音，企业微信、钉钉或飞书群里也能收到通知，不用一直盯着后台。

聊天页会用 `unread` 消息告诉 App 有几条没看，但只在网页还在运行、又不在眼前时才发，代替不了推送。上面的文件里没有处理这条消息。

## 用的是别的框架

桌面软件有 Electron 的例子。其他框架只要能给网页提供一个叫 `PopbellHost` 的对象，带一个 `postMessage` 方法，就能接上。聊天页每次传来一段 JSON 文字：

| 收到的消息 | App 要做什么 |
|---|---|
| `{"source":"popbell","type":"close"}` | 关闭聊天 |
| `{"source":"popbell","type":"open","url":"https://…"}` | 用系统浏览器打开，只接受 `https` 开头的地址 |

微信小程序不用这个办法，有[专门的组件](wechat-mini-program-chat.zh.html)。

## 上架之前

访客的提问和留下的联系方式会存到你的服务器，问题还会发给你接入的大模型。这两点要写进隐私政策，应用商店要求填写的隐私信息里也要有。具体存了什么、存多久，见[访客的数据去了哪里](where-visitor-data-goes.zh.html)。
