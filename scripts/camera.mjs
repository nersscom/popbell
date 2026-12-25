/** What scripts/pictures.mjs and scripts/clip.mjs share: the demo shops, what visitors ask there, and the browser. */

export const LANGS = {
  en: {
    locale: 'en-US',
    demo: '/demo/',
    site: 'demo-en',
    howLong: 'How long do 200 g take in the G2?',
    howMuch: 'How much is the G2 enthusiast bundle?',
    // Something the pages of the shop do not say.
    unknown: 'Do you offer gift wrapping?',
    scale: 'Does the G2 bundle come with a scale?',
    // A visitor who does not speak the language of the shop.
    foreign: { locale: 'ja-JP', ask: 'G2で200 gを焙煎するのに何分かかりますか？' },
    onScreen: 'What is the difference between the G1 and the G2?',
    contact: 'jordan@example.com',
    title:
      'Add support chat to your website with one line, and <mark>highlight the exact quote</mark> on the page',
    note: 'Open source, on your own server',
  },
  zh: {
    locale: 'zh-CN',
    demo: '/demo/zh/',
    site: 'demo',
    howLong: 'G2 烘 200 克要几分钟？',
    howMuch: 'G2 进阶套装多少钱？',
    unknown: '可以礼品包装吗？',
    scale: 'G2 套装带电子秤吗？',
    foreign: { locale: 'fr-FR', ask: 'Combien de minutes faut-il pour torréfier 200 g dans le G2 ?' },
    onScreen: 'G1 和 G2 有什么区别？',
    contact: 'zhou@example.com',
    title: '一行代码就能<wbr>给网站加上客服，<wbr>回答直接把<wbr><mark>网页原话标黄</mark>',
    note: '开源，装在你自己的服务器上',
  },
};

/** A window of the browser, by default with two pixels for each one of the page. */
export async function openWindow(browser, lang, viewport, deviceScaleFactor = 2) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    locale: LANGS[lang].locale,
    colorScheme: 'light',
  });
  // Otherwise live support shows a bar that asks for the permission.
  await context.grantPermissions(['notifications']);
  return context;
}

/** The assistant lives in a closed shadow tree. These scripts have to reach what is inside. */
export async function openShadows(context) {
  await context.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (options) {
      return attach.call(this, { ...options, mode: 'open' });
    };
  });
}
