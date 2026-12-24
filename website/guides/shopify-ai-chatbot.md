---
title: Add an open-source AI chatbot to a Shopify store
description: Where the snippet goes in theme.liquid, why the chat doesn't appear at checkout, how it gets stock status, and what it says when shoppers ask about an order.
group: connect
order: 3
updated: 2026-12-23
---
To add Popbell to a Shopify store, paste one line of code into `theme.liquid`. It answers questions about products, shipping and returns using your store's text. It can't look up orders. If “where is my order?” is most of what your shoppers ask, a chat app from the Shopify App Store that has access to your orders will serve you better.

Popbell doesn't have an app in the App Store. It runs on [your own server](install-on-your-server.html), so you'll need that set up before you start.

## Paste the line into theme.liquid

1. In the Shopify admin, open “Online Store → Themes”. Click “⋯” next to your theme and duplicate it. If something goes wrong, you can publish the copy.
2. Click “⋯” again and choose “Edit code”.
3. Open `layout/theme.liquid` and scroll to the bottom. Paste the line from “Channels › Website” in the Popbell console just before `</body>`, then save.

```html
<script src="https://popbell.example.com/popbell.js" data-site="site_xxx" async></script>
```

Next, press “Check” in the Popbell console. It should say “It is installed”. Open your store as well to make sure the button shows up in the bottom-right corner.

If it says “This website is not on the list of allowed websites”, press the button next to the message to allow the address. Your custom domain and your `.myshopify.com` address count as two separate entries. You only need to allow the `.myshopify.com` one if your store or a preview opens on it.

## Look again after a theme update

Shopify carries your code edits over when you update a theme, as long as they don't conflict with the update. If there's a conflict, the theme shows “code edits could not be included”, and you'll need to [copy them over yourself](https://help.shopify.com/en/manual/online-store/themes/managing-themes/updating-themes). The same goes if you switch to a new theme: it won't have the line until you paste it in. Either way, press “Check” again afterwards.

## Where shoppers don't see it

- **Checkout.** Shopify's checkout [doesn't use your theme's layout](https://shopify.dev/docs/storefronts/themes/architecture/layouts), so the chat won't appear there. Cover questions about shipping and payment earlier, on the product page and in the cart.
- **Customer accounts.** These [are separate from the theme](https://shopify.dev/docs/storefronts/themes/architecture/templates) as well. The chat only shows up there on stores still using the older accounts. If yours does, open “Appearance” in the Popbell console and add `/account/**` under “Pages without the assistant”, since those pages display names and addresses.
- **Pages with their own layout.** A template can use a different layout file, or none at all. If the button is missing on one landing page, check this first.

We checked Shopify's documentation on 23 December 2026.

## Let it read the store, and tell it what is in stock

Under “Knowledge”, press “Read website”. Popbell follows your store's links and sitemap and reads up to 500 pages unless you enter another number. If your store is still behind a password page, Popbell can't read it this way. Upload your product text as a file in the meantime.

On a product page, the assistant knows which product the shopper is viewing. Stock levels change too quickly to rely on text that was read yesterday, so paste this snippet into `theme.liquid` above the line you added earlier:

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

`product.available` stays true as long as at least one variant can be bought, so this snippet can't tell whether size M is left. The product name and stock status are sent to the AI model with every question on that page, and do nothing if no model is connected.

## What happens when someone asks about their order

The assistant doesn't know who is asking and can't see any orders. If your pages explain how to track a parcel, it gives those details. If they don't, it says the website doesn't mention it and offers to take a message.

![An answer to something the shop's pages don't mention, with a button to leave a message](images/en/unknown-s.webp)

You can write a better answer yourself. Under “Knowledge”, open “FAQ” and add an entry:

- **Question:** Where is my order?
- **Answer:** Open the link in your shipping confirmation to see where the parcel is. If you can't find that email, leave us a message with your order number.
- **Other phrasings:** Track my order. Has my parcel been sent? When will my order arrive?

Put each phrasing on its own line. When a shopper asks any of these, they get your answer word for word, and no AI model is called. Once their message arrives, look up the order in Shopify and reply by email. If you want to talk to the shopper right away, you can also [take over the conversation yourself](hand-over-to-a-person.html).

## What else it can't do

- It can't change or cancel an order, start a refund or give out a discount code on its own.
- It can't add products to the cart.
- It answers in whichever language the shopper uses, though its buttons and hints are only in English and Chinese.
- For prices and delivery times, the product page is what counts. The assistant can get an answer wrong, and [you can review and correct it](when-an-answer-is-wrong.html).
