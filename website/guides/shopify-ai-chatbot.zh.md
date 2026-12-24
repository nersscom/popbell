---
title: Shopify 独立站怎么加 AI 客服：代码位置和做不到的事
description: 代码贴在 theme.liquid 的哪里，结账页为什么没有聊天按钮，怎么让助手知道有没有货，买家来问订单时它会怎么答。
group: connect
order: 3
updated: 2026-12-23
---
把一行代码贴进 Shopify 模板的 `theme.liquid`，店里的页面就有了 AI 客服，结账页等少数页面除外。它根据你店里的文字回答商品、运费和退换货的问题，买家用什么语言问，它就用什么语言答。订单它查不了。如果买家问得最多的是“我的包裹到哪了”，应用商店里能读取订单的客服应用更合适。

Popbell 没有上架 Shopify 应用商店，要装在[你自己的服务器](install-on-your-server.zh.html)上。买家主要在海外的话，服务器也选在海外，离他们近一些，域名也不用备案。

## 把代码贴进 theme.liquid

1. 在 Shopify 后台打开“在线商店 → 模板”，点当前模板旁边的“⋯”，先复制一份。改坏了，发布这份备用的就能恢复。
2. 再点“⋯”，选“编辑代码”。
3. 打开 `layout/theme.liquid`，拉到最后，在 `</body>` 之前贴上 Popbell 后台“接入 › 网站”里的那一行代码，然后保存。

代码大概长这样：

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

然后回 Popbell 后台点“检查”，看到“装好了”就可以了。自己也打开店铺看一眼，聊天按钮在右下角。

如果提示“这个网站不在允许的名单里”，点旁边的按钮把它加进去。你自己的域名和 `.myshopify.com` 结尾的域名算两个网址，只有在店铺或预览页会用到后一个时，才需要把它也加进去。

## 模板更新以后，再检查一次

更新模板时，只要和新版本不冲突，Shopify 会保留你改过的代码；有冲突就不会带过去，需要[自己复制到新版本里](https://help.shopify.com/en/manual/online-store/themes/managing-themes/updating-themes)。换一套新模板也一样，要重新贴一遍。做完以后回 Popbell 后台点一次“检查”，免得聊天按钮没了自己还不知道。

## 哪些页面上看不到它

- **结账页。** Shopify 的结账页[不使用模板的布局文件](https://shopify.dev/docs/storefronts/themes/architecture/layouts)，助手到这里就没有了。运费、关税、付款方式这些问题，要在商品页和购物车页就让买家问清楚。
- **客户账户页。** 新版客户账户[和模板是分开的](https://shopify.dev/docs/storefronts/themes/architecture/templates)，同样没有。还在用旧版账户的店铺，这些页面上会显示聊天按钮。因为页面上有买家的姓名和地址，建议在 Popbell 后台的“外观”里，把 `/account/**` 写进“不显示的页面”。
- **用了别的布局的页面。** 有的落地页用自己的布局文件，或者不用布局。如果只有某一页没有聊天按钮，先查查它是不是这种情况。

以上 Shopify 的规则于 2026 年 12 月 23 日核对。

## 让它读完店铺，再告诉它有没有货

在 Popbell 后台的“知识库”里点“读取网站”，它会顺着链接和站点地图读商品页和政策页。默认最多读 500 页，商品多就把数字调大。店铺还开着密码页时读不到，可以先把商品资料作为文件上传。

访客在商品页提问时，助手知道他看的是哪一款。但有没有货随时会变，昨天读到的文字靠不住。想告诉助手当前有没有货，就把下面这段代码也贴进 `theme.liquid`，放在刚才那一行代码的上面：

```html
{% if request.page_type == 'product' %}
<script>
  (window.Popbell ||= []).push(['setContext', {
    product: {{ product.title | json }},
    stock: {% if product.available %}'in stock'{% else %}'sold out'{% endif %}
  }]);
</script>
{% endif %}
```

注意，只要这款商品还有一个款式能买，`product.available` 就算有货，所以它分不清 M 码是不是已经卖完了。这些内容会跟着访客的问题一起发给大模型；没有接入大模型时不起作用。

## 买家来问订单，它会怎么答

助手不知道提问的是谁，也看不到任何订单。网站上写了怎么查物流，它就照着回答；没有写，它会说网站上没有提到，并请对方留言。

你可以提前准备一条答案。打开 Popbell 后台“知识库”里的“常见问答”，点“添加问答”，按买家的语言写：

- **问题：** Where is my order?
- **答案：** 告诉买家打开发货邮件里的物流链接；找不到邮件，就留下订单号和邮箱。
- **其他问法：** 每行一种，例如 Track my order、Has my parcel been sent?

以后有人这样问，得到的就是你写的原话，也不花大模型的费用。留言会出现在 Popbell 后台的“留言”里，你在 Shopify 查到订单，再发邮件回复。如果填了通知地址，企业微信、钉钉或飞书群里也会收到提醒。

## 其他做不到的事

- 不能改订单、取消订单、退款，也不能替买家加购物车。
- 不接 WhatsApp、Messenger 和店铺邮箱，只回答在网站上问的问题。
- 能用访客的语言回答，但聊天窗口里的按钮和提示文字只有英文和中文。
- 答案可能出错，价格和时效以商品页为准。发现答错了，可以[查出原因并改正](when-an-answer-is-wrong.zh.html)。

如果除了 Shopify 还有一个 WordPress 官网，同一台服务器可以给两个网站用，各有各的知识库。WordPress 那边的做法见[这一篇](wordpress-ai-chatbot.zh.html)。
