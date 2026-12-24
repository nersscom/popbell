---
title: WordPress 怎么加 AI 在线客服，不用专门的客服插件
description: 代码用 WPCode 贴还是放进主题，缓存插件让按钮不出现怎么办，WooCommerce 商品页上助手能答什么、不能答什么。
group: connect
order: 2
updated: 2026-12-23
---
在 WordPress 页脚里贴一行代码就行，用免费插件 WPCode 贴最省事。Popbell 没有自己的 WordPress 插件，在插件目录里搜不到。聊天功能在你自己的 Popbell 服务器上运行，对话也存在那里，不进 WordPress 的数据库。还没有这台服务器的话，先看[怎么安装](install-on-your-server.zh.html)。

## 用 WPCode 贴代码

1. 在 WordPress 后台打开“插件”，搜索 [WPCode](https://wordpress.org/plugins/insert-headers-and-footers/)，安装并启用。
2. 在 Popbell 后台打开“接入 › 网站”，复制那一行代码，地址和编号已经替你填好。
3. 回到 WordPress，打开“Code Snippets → Header & Footer”，把代码贴进 Footer 一栏，保存。
4. 清掉缓存插件的缓存，用浏览器的无痕窗口打开网站。

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

这时，每个页面右下角应该都能看到聊天按钮了。

## 不想多装插件，就放进主题

打开“外观 → 主题文件编辑器”，选 `footer.php`，把这一行代码贴在 `</body>` 之前，再点“更新文件”。最好在子主题里改。WordPress 的[文档](https://wordpress.org/documentation/article/appearance-theme-file-editor-screen/)写明，如果直接改主题，主题一更新，改动会全部丢掉，聊天按钮也就跟着没了。

如果是用“外观 → 编辑器”拖拽区块的新式主题，一般没有 `footer.php`，请用 WPCode。

## 按钮出来得慢，或者“检查”说没找到代码

在 Popbell 后台的代码下面点“检查”，服务器会打开你的网页找这一行代码。明明贴了，它却说“页面上没有找到这行代码”，多半是缓存里还留着旧网页。如果它说“代码在页面上，要等脚本来加载”，说明是加速插件改写了这一行代码。

有些加速插件会把所有脚本拦住，等访客动了鼠标、滚动了页面或点了屏幕才放行。这种情况下聊天照样能用，只是按钮要等访客操作那一下才出现。介意的话，把 `popbell.js` 排除在外：

| 你用的是 | 在哪里排除 |
|---|---|
| WP Rocket 的“Delay JavaScript execution” | 在“Excluded JavaScript Files”里加一行 `popbell.js`（[文档](https://wp-rocket.me/docs/delay-javascript-execution/)） |
| LiteSpeed Cache 的“Load JS Deferred” | 在 Tuning 标签页的“JS Deferred/Delayed Excludes”里加一行 `popbell.js`（[文档](https://docs.litespeedtech.com/lscache/lscwp/pageopt/)） |
| Cloudflare 的 Rocket Loader | 在代码的 `src` 前面加上 `data-cfasync="false"`（[文档](https://developers.cloudflare.com/speed/optimization/content/rocket-loader/ignore-javascripts/)） |

以上文档于 2026 年 12 月 23 日核对。如果插件还会把多个脚本合并成一个文件，也要把 `popbell.js` 排除掉。它靠自己的网址找到你的服务器，并进别的文件就找不到了。

## WooCommerce 商品页上，它知道访客在看哪个商品

访客在商品页问“这个带秤吗”，助手知道“这个”指的就是眼前的商品。答案来自商品介绍，点出处能跳到原文那句话。

![演示商店的网页旁边打开助手，答案出自这一页](images/zh/room-side.webp)

要做到这一点，Popbell 会先顺着链接和站点地图把你的商店读一遍。已经读过的商品页，如果离上次读取超过 24 小时，有访客打开时它就会重新读。刚改完价格不想等，就到“知识库”里点“重新读取”。

库存往往没有写在网页上。你可以在 WPCode 的“Code Snippets”里新建一段 PHP 代码，把货号和库存告诉助手：

```php
add_action( 'wp_footer', function () {
	if ( ! function_exists( 'is_product' ) || ! is_product() ) {
		return;
	}
	$product = wc_get_product( get_queried_object_id() );
	$facts   = array(
		'货号' => $product->get_sku(),
		'库存' => $product->is_in_stock() ? '有货' : '缺货',
	);
	echo '<script>(window.Popbell ||= []).push(["setContext", ' . wp_json_encode( $facts ) . ']);</script>';
} );
```

访客在这一页提问时，这些内容会和问题一起发给大模型，所以不要往里放隐私信息。还没接入大模型时，这些内容不起作用。

## 购物车和账户页不要放

购物车、结账和账户页上有访客的姓名和地址，别在这些页面显示聊天按钮。在 Popbell 后台打开“外观”，在“不显示的页面”里每行写一个路径。WooCommerce 默认的路径是 `/cart/**`、`/checkout/**` 和 `/my-account/**`。

## 它在 WordPress 里做不到的事

- 查不了 WooCommerce 的订单，也不能改地址、办退款。运费和退换货规则只要写在网站上，它就能解释；其余的可以请访客留言，由你来处理。
- WordPress 后台里没有它的设置页。样式、内容和对话都在 Popbell 自己的后台。
- 登录后才能看的商品，或者 WooCommerce 还开着“Coming soon”模式的商店，Popbell 服务器读不到。遇到这种情况，可以先把资料作为文件上传。

外贸站还要留意语言：助手会用访客提问的语言回答，但按钮和提示文字只有中文和英文两种。准备上线前，可以先看看[访客的数据存在哪里、会发给谁](where-visitor-data-goes.zh.html)，写隐私政策时用得上。
