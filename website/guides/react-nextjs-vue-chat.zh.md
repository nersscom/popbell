---
title: Vue、React、Next.js、Nuxt 项目怎么接入 AI 客服
description: 脚本放在哪里，怎么用自己的按钮打开聊天，切换路由后怎么告诉助手正在看哪个商品，单页应用的内容为什么读不到。
group: connect
order: 4
updated: 2026-12-23
---
整个应用只加载一次 Popbell 的脚本，剩下的用 `window.Popbell` 上的几个方法来控制。它没有 npm 包，也没有现成的 Vue 或 React 组件。聊天窗口在组件树之外，用 Shadow DOM 隔开，不会和你的样式互相影响；切换路由时它自己会跟上。动手之前要有一台[装好 Popbell 的服务器](install-on-your-server.zh.html)，并从后台的“接入 › 网站”复制代码。

## 脚本只加载一次

**用 Vite 做的 Vue、React 项目：** 把代码贴进 `index.html`，放在 `</body>` 之前，不要写进组件里。

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

**Nuxt：** 写在 `nuxt.config.ts` 里。

```ts
export default defineNuxtConfig({
  app: {
    head: {
      script: [{ src: 'https://popbell.example.com/popbell.js', 'data-site': 'site_xxx', async: true }],
    },
  },
});
```

**Next.js：** 在根布局 `app/layout.tsx` 里用 `next/script`，切换路由时[不会重复加载](https://nextjs.org/docs/app/guides/scripts)。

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

本地开发的地址也要放行，例如把 `http://localhost:5173` 加进“设置”里的“允许使用的网站”。没加的话，按钮不会出现，浏览器控制台里会有一行 `[Popbell] not available on …`。

用 Next.js 时，后台的“检查”会说“代码在页面上，要等脚本来加载”。这是因为后台只看服务器返回的 HTML，而 `next/script` 要到浏览器里才会加上标签。直接打开网页，看右下角有没有按钮就行。

## 在组件里调用

所有调用都走 `push`，脚本还没加载完时会先排队。用 TypeScript 的话，写这样一个文件就够了：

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

只在事件和生命周期钩子里调用它，因为服务端渲染时没有 `window`。

## 用自己的按钮打开聊天

```html
<button type="button" @click="popbell('open')">在线咨询</button>
```

React 里写 `onClick={() => popbell('open')}`。`popbell('ask', '保修多久？')` 会打开聊天并直接提问，`popbell('talkToHuman')` 用来转人工。

不想要右下角的圆按钮，就在脚本标签上加 `data-hidden="true"`。隐藏后，客服回复了新消息，也要由你自己的按钮来提示。在一个一直存在的组件里订阅一次：

```ts
popbell('on', 'human', ({ unread }: { unread: boolean }) => setUnread(unread));
```

如果某个页面加进了“不显示的页面”，在这里点你自己的按钮也打不开聊天。

## 告诉助手屏幕上是哪个商品

助手看得到网页的地址、标题和正文。页面上没写出来的，比如访客选中的规格，可以用 `setContext` 告诉它。切换路由不会清掉这些内容，所以组件卸载时要清空，否则访客到了下一页，助手还以为他在看上一个商品。

Vue 和 Nuxt，写在 `<script setup>` 里：

```ts
onMounted(() => {
  watch(() => props.product, ({ sku, stock }) => popbell('setContext', { sku, stock }), { immediate: true });
});
onBeforeUnmount(() => popbell('setContext', {}));
```

React 和 Next.js，文件开头要写 `'use client'`：

```tsx
export function ProductContext({ sku, stock }: { sku: string; stock: string }) {
  useEffect(() => {
    popbell('setContext', { sku, stock });
    return () => popbell('setContext', {});
  }, [sku, stock]);
  return null;
}
```

每次调用都会整个换掉上一次的内容，最多 20 项，每项不超过 200 个字符。这些信息会随问题一起发给大模型，不要放手机号这类隐私。想让助手认出已登录的访客，要用另一个方法 `identify`，身份需要[由你的服务器签名](https://github.com/nersscom/popbell/blob/main/docs/INTEGRATE.zh.md#让助手认出已登录的访客)。

## 单页应用要多做一步，否则内容读不到

Popbell 的知识库来自服务器返回的 HTML。Nuxt 和 Next.js 的正文一般就在里面；没有做服务端渲染的 Vue、React 应用只返回一个空壳，“知识库”里会显示有多少页因此没读到。

解决办法是用 `./start.sh --browser` 启动 Popbell，它会用 Chromium 打开这些页面再读。不过还有两种情况读不了：

- 正文是用 POST 请求取来的。
- 路由用了 hash 模式。`/#/pricing` 和 `/#/about` 会被当成同一个网页，请改用 history 模式。

## 网站设置了内容安全策略（CSP）

把 Popbell 的地址加进这两项：

```
script-src https://popbell.example.com; connect-src https://popbell.example.com;
```

如果 `script-src` 里有 `'strict-dynamic'`，浏览器就不看这一项里的网址了，Next.js 文档里[用 nonce 的例子](https://nextjs.org/docs/app/guides/content-security-policy)就是这样。这时要把 nonce 传给脚本：`<Script nonce={nonce} … />`。`connect-src` 里的地址仍然要加。

## 用之前要知道的

- 访客点答案里的出处时，网页会重新加载，不经过你应用的路由。对话还在，但只放在内存里的状态会丢。
- 聊天窗口的颜色跟着网页走，也可以在后台的“外观”里改，但不能用你自己的 CSS 去改它里面的样式。
- 用 uni-app 或 Taro 编译成微信小程序时，上面这行脚本不起作用，要改用[小程序组件](wechat-mini-program-chat.zh.html)。React Native 和 Flutter 的接法见 [App 的做法](chat-in-your-app.zh.html)。

Next.js 和 Nuxt 的文档是在 2026 年 12 月 23 日核对的，Next.js 的版本是 16。
