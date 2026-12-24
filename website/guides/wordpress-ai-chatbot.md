---
title: Add an AI chatbot to WordPress without a chatbot plugin
description: Where the code goes with WPCode or in your theme, what to exclude in WP Rocket, LiteSpeed or Cloudflare, and how the chat works on WooCommerce product pages.
group: connect
order: 2
updated: 2026-12-23
---
You can add Popbell to WordPress by pasting one line of code into the footer, and the free plugin WPCode gives you a field for that. There is no Popbell plugin in the WordPress directory. The chat runs on your own server, so WordPress stores no conversations and does none of the work. If you don't have one set up yet, start with [the installation](install-on-your-server.html).

## Paste the line with WPCode

1. In WordPress, open “Plugins”, search for [WPCode](https://wordpress.org/plugins/insert-headers-and-footers/), then install and activate it.
2. In the Popbell console, open “Channels › Website” and copy the line of code. Your server address and site ID are already filled in.
3. Back in WordPress, open “Code Snippets → Header & Footer”, paste the line under Footer and save.
4. Clear the cache in your caching plugin, then open your website in a private window.

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

You should now see the chat button in the lower right corner of every page. On WordPress.com, you need a paid plan for this because [free sites there can't install plugins](https://wordpress.com/support/plugins/install-a-plugin/).

## Or put it into the theme

If you would rather not install another plugin, open “Appearance → Theme File Editor”, choose `footer.php` and paste the line right before `</body>`. Make this change in a child theme. WordPress [warns](https://wordpress.org/documentation/article/appearance-theme-file-editor-screen/) that a theme update removes changes made in this editor, and the chat would disappear with them.

Newer block themes, the ones you edit under “Appearance → Editor”, usually don't have a `footer.php`. Use WPCode for those.

## The button appears late, or “Check” doesn't find it

Press “Check” below the code in the console. The server opens your page and looks for the line. If it says “The code is not on this page” even though you already pasted it, a cache is almost always still serving the old page. If it says “The code is on the page, and another script loads it”, a plugin has rewritten the line to make pages load faster.

Those plugins can hold back every script until the visitor moves the mouse, scrolls or taps. The chat still works, but the button won't appear until then. If you don't want that delay, exclude `popbell.js`:

| What you use | Where the exception goes |
|---|---|
| WP Rocket, “Delay JavaScript execution” | Add `popbell.js` to “Excluded JavaScript Files” ([documentation](https://wp-rocket.me/docs/delay-javascript-execution/)) |
| LiteSpeed Cache, “Load JS Deferred” | Add `popbell.js` to “JS Deferred/Delayed Excludes” in the Tuning tab ([documentation](https://docs.litespeedtech.com/lscache/lscwp/pageopt/)) |
| Cloudflare Rocket Loader | Write `data-cfasync="false"` into the line, before `src` ([documentation](https://developers.cloudflare.com/speed/optimization/content/rocket-loader/ignore-javascripts/)) |

We checked these pages on 23 December 2026. If your plugin also combines scripts into one file, leave `popbell.js` out of that too. The script gets your server's address from its own URL, so it won't work inside another file.

A cookie banner can also block the script until the visitor agrees. Whether you need consent for the chat depends on your country and your privacy policy. [What is stored about visitors](where-visitor-data-goes.html) helps you decide.

## On WooCommerce product pages

The assistant knows which page the visitor is on. When somebody asks “does this come with a scale?” on a product page, “this” means that product. The answer comes from the description and links back to the sentence it rests on.

![The assistant next to a page of the demo shop, with an answer from that page](images/en/room-side.webp)

To do this, Popbell reads your shop once by following links and the sitemap. When a visitor opens a product page it already knows, Popbell reads it again if the last read was more than 24 hours ago. After a price change, press “Read again” under “Knowledge” so it doesn't have to wait for that.

Stock often isn't written out on the page. You can pass it along with a PHP snippet in WPCode, created under “Code Snippets”:

```php
add_action( 'wp_footer', function () {
	if ( ! function_exists( 'is_product' ) || ! is_product() ) {
		return;
	}
	$product = wc_get_product( get_queried_object_id() );
	$facts   = array(
		'sku'   => $product->get_sku(),
		'stock' => $product->is_in_stock() ? 'in stock' : 'sold out',
	);
	echo '<script>(window.Popbell ||= []).push(["setContext", ' . wp_json_encode( $facts ) . ']);</script>';
} );
```

These facts are sent to the AI model with every question asked on that page. If you haven't connected a model, they have no effect. Don't put anything private in them.

## Leave it out of the cart and the account

Cart, checkout and account pages show names and addresses. In the console, open “Appearance” and list them under “Pages without the assistant”, one path per line. With WooCommerce's default URLs, those are `/cart/**`, `/checkout/**` and `/my-account/**`.

## What it can't do in WordPress

- It isn't connected to WooCommerce orders, so it can't look up a delivery, change an address or start a refund. If your shipping and return rules are on your website, it can explain them and take a message for you.
- There is no settings page in WordPress. Appearance, content and conversations are all managed in the Popbell console.
- The server can't read products behind a login or a shop in “Coming soon” mode. Upload that text as a file instead, or wait until the shop is open.

If you only use WordPress as a back end and build your pages with Next.js or Nuxt, follow the [guide for React, Next.js and Vue](react-nextjs-vue-chat.html).
