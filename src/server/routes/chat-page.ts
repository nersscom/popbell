import { randomBytes } from 'node:crypto';
import { type Context, Hono } from 'hono';
import type { Lang } from '../../shared/api.ts';
import { languageOfTag } from '../../shared/languages.ts';
import type { Services, Site } from '../contracts.ts';

/** The colours of the widget's panel, so that the page does not flash before the widget has started. */
const SURFACE = { light: '#fff', dark: '#1c1c1d' };
const INK = { light: '#1a1a19', dark: '#ededea' };

/** Only a mini program needs WeChat's own script. The widget adds it there. */
const WECHAT_SCRIPT = 'https://res.wx.qq.com/open/js/jweixin-1.3.2.js';
const IN_WECHAT = /micromessenger|miniprogram/i;

const MISSING = {
  zh: { title: '这个页面现在打不开', why: '对话页面没有开启，或者链接不完整。' },
  en: {
    title: 'This page is not available',
    why: 'The chat page is switched off, or the link is incomplete.',
  },
};

/** For a visitor whose browser does not get as far as the window. An add-on names them "page.down" and so on. */
export const PAGE_TEXTS = {
  zh: {
    down: '暂时连不上助手，请检查网络后再试。',
    reload: '重新加载',
    script: '请在浏览器里开启 JavaScript，再打开这个页面。',
  },
  en: {
    down: 'The assistant cannot be reached right now. Check your connection and try again.',
    reload: 'Reload',
    script: 'Turn on JavaScript in your browser, then open this page again.',
  },
};

/** The assistant as a page of its own, for links, QR codes, apps and iframes. */
export function chatPage(services: Pick<Services, 'sites' | 'log' | 'extension'>): Hono {
  const app = new Hono();
  const show = (c: Context) => {
    const site = services.sites.get(c.req.param('site') ?? '');
    return site?.settings.channels.page ? page(c, services, site) : missing(c);
  };
  app.get('/:site', show);
  app.get('/:site/', show);
  return app;
}

function page(c: Context, services: Pick<Services, 'log' | 'extension'>, site: Site): Response {
  const { appearance } = site.settings;
  const wished = languageOfTag(c.req.query('lang'))?.code;
  // What visitors ask for, then what the owner has set, then what their browser prefers.
  const tag = wished ?? (appearance.lang === 'auto' ? preferred(c) : appearance.lang);
  const { lang, texts } = wordsFor(services, site, tag);
  const wish = c.req.query('theme');
  const theme = wish === 'light' || wish === 'dark' ? wish : appearance.theme;
  const title = appearance.title || site.name;
  const nonce = randomBytes(16).toString('base64');
  const own = appearance.accent === 'auto' ? null : appearance.accent;
  const bar = own
    ? `<meta name="theme-color" content="${escapeHtml(own)}">`
    : theme === 'auto'
      ? (['light', 'dark'] as const)
          .map(
            (t) => `<meta name="theme-color" content="${SURFACE[t]}" media="(prefers-color-scheme: ${t})">`,
          )
          .join('\n')
      : `<meta name="theme-color" content="${SURFACE[theme]}">`;

  const scripts = [
    `'nonce-${nonce}'`,
    ...(IN_WECHAT.test(c.req.header('user-agent') ?? '') ? [WECHAT_SCRIPT] : []),
  ];
  return send(c, 200, nonce, {
    // Which websites may show the page in a frame. A page that is not there may be shown anywhere.
    frames: ["'self'", ...site.allowedOrigins.filter((origin) => FRAMEABLE.test(origin))],
    scripts,
    html: document({
      lang,
      title,
      theme,
      nonce,
      head: `${bar}\n<link rel="icon" href="${icon(own)}">`,
      body: `<div id="popbell-down"><p>${escapeHtml(texts.down)}</p><p><a href="">${escapeHtml(texts.reload)}</a></p></div>
<noscript><style nonce="${nonce}">#popbell-down{display:none}</style><div><p>${escapeHtml(texts.script)}</p></div></noscript>
<script src="/popbell.js" nonce="${nonce}" data-page data-site="${escapeHtml(site.id)}"${wished ? ` data-lang="${wished}"` : ''}></script>`,
    }),
  });
}

function missing(c: Context): Response {
  const lang = ownLang(preferred(c));
  const words = MISSING[lang];
  const nonce = randomBytes(16).toString('base64');
  return send(c, 404, nonce, {
    html: document({
      lang: HTML_LANG[lang],
      title: words.title,
      theme: 'auto',
      nonce,
      head: '',
      body: `<div><h1>${words.title}</h1><p>${words.why}</p></div>`,
    }),
  });
}

function send(
  c: Context,
  status: 200 | 404,
  nonce: string,
  { html, scripts = ["'none'"], frames }: { html: string; scripts?: string[]; frames?: string[] },
): Response {
  const policy = [
    "default-src 'none'",
    `script-src ${scripts.join(' ')}`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    ...(frames ? [`frame-ancestors ${frames.join(' ')}`] : []),
  ];
  return c.html(html, status, {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': policy.join('; '),
    // Our own requests say that they come from the chat page, see channelOf(). Nobody else learns the address.
    'Referrer-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow',
  });
}

function document(p: {
  lang: string;
  title: string;
  theme: 'light' | 'dark' | 'auto';
  nonce: string;
  head: string;
  body: string;
}): string {
  const first = p.theme === 'dark' ? 'dark' : 'light';
  const dark =
    p.theme === 'auto'
      ? `@media (prefers-color-scheme:dark){html{background:${SURFACE.dark};color:${INK.dark}}}`
      : '';
  return `<!doctype html>
<html lang="${p.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="${p.theme === 'auto' ? 'light dark' : p.theme}">
<title>${escapeHtml(p.title)}</title>
${p.head}
<style nonce="${p.nonce}">html{height:100%;background:${SURFACE[first]};color:${INK[first]}}body{display:grid;height:100%;margin:0;overflow:hidden;font:15px/1.6 -apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif}[hidden]{display:none}body>div,noscript>div{place-self:center;max-width:340px;padding:24px;text-align:center}h1{margin:0 0 6px;font-size:18px}p{margin:0 0 10px;opacity:.75}a{color:inherit}#popbell-down{animation:wait 10s}@keyframes wait{from,to{visibility:hidden}}${dark}</style>
</head>
<body>
${p.body}
</body>
</html>
`;
}

/** The first language that the browser names. */
const preferred = (c: Context) => (c.req.header('accept-language') ?? '').split(/[,;]/)[0]!.trim();

const HTML_LANG = { zh: 'zh-CN', en: 'en' };
const ownLang = (tag: string): Lang => (/^zh\b/i.test(tag) ? 'zh' : 'en');

/** The texts of the page itself, also in a language that only an add-on has. */
function wordsFor(
  { log, extension }: Pick<Services, 'log' | 'extension'>,
  site: Site,
  tag: string,
): { lang: string; texts: (typeof PAGE_TEXTS)['en'] } {
  const own = ownLang(tag);
  const texts = PAGE_TEXTS[own];
  try {
    const words = extension?.isActive() && extension.boot?.(site, languageOfTag(tag)?.code ?? '').words;
    if (words) {
      const other = (key: keyof typeof texts) => {
        const text = words.texts[`page.${key}`];
        return typeof text === 'string' ? text : PAGE_TEXTS.en[key];
      };
      const lang = languageOfTag(words.lang)?.code ?? 'en';
      return { lang, texts: { down: other('down'), reload: other('reload'), script: other('script') } };
    }
  } catch (err) {
    log.warn('an add-on failed', { hook: 'boot', error: String(err) });
  }
  return { lang: HTML_LANG[own], texts };
}

/** An allowed origin as it may stand in a policy. IPv6 addresses may not. */
const FRAMEABLE = /^https?:\/\/[a-z0-9.*-]+(:\d+)?$/;

const icon = (accent: string | null) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${accent ?? '#202124'}"/><path d="M8.5 11A2.5 2.5 0 0 1 11 8.5h10a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-5L11.5 24v-3.5H11A2.5 2.5 0 0 1 8.5 18z" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>`,
  )}`;

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]!);
