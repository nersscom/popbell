/** Host pages: one good-looking site, and the same content under hostile style sheets. */
import type { Lang } from '../../../src/shared/api.ts';
import { PAGES, SITE_NAME } from './content.ts';
import { renderLayout } from './layouts.ts';

const BASE = `
  body { margin: 0; font: 17px/1.65 "Inter", "Noto Sans", "Noto Sans CJK SC", system-ui, sans-serif; color: #23302b; background: #fbfaf7; }
  .top { display: flex; align-items: center; gap: 28px; padding: 18px 48px; border-bottom: 1px solid #e6e3da; }
  .top b { margin-right: auto; font-size: 18px; } nav a { margin-left: 24px; } .top a { color: #45544d; text-decoration: none; font-size: 15px; }
  main { max-width: 860px; margin: 0 auto; padding: 56px 32px 120px; }
  h1 { font-size: 44px; line-height: 1.15; letter-spacing: -.02em; margin: 0 0 8px; } h2 { font-size: 22px; margin: 40px 0 6px; }
  .lead { font-size: 20px; color: #5a6962; margin: 0 0 32px; } p { max-width: 640px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 18px; }
  .cards section { border: 1px solid #e0ddd3; border-radius: 10px; padding: 20px 22px 24px; background: #fff; }
  .cards h2 { margin: 0; font-size: 17px; } .cards p { margin: 6px 0; font-size: 15px; } .cards b { font-size: 30px; }
  .btn { display: inline-block; margin-top: 12px; padding: 8px 16px; border-radius: 7px; background: #1f6b4f; color: #fff; text-decoration: none; font-size: 15px; }
  .ghost { background: #eeece4; color: #23302b; }
  footer { padding: 32px 48px; border-top: 1px solid #e6e3da; color: #77827c; font-size: 14px; }
  @media (max-width: 520px) { .top { padding: 14px 20px; gap: 16px; } main { padding: 32px 20px 100px; } h1 { font-size: 34px; } }`;

const DARK = `
  body { color: #d7dbe0; background: #14171a; } .top, footer { border-color: #2a2f34; } .top a, .lead { color: #97a1ab; }
  .cards section { background: #1b1f23; border-color: #2a2f34; } .btn { background: #e0a63a; color: #1b1405; } .ghost { background: #2a2f34; color: #d7dbe0; }`;

const VARIANTS: Record<
  string,
  { css?: string; html?: string; body?: string; headers?: Record<string, string> }
> = {
  en: {},
  zh: {},
  dark: { css: DARK },
  darkzh: { css: DARK },
  // What a careless reset, a CMS theme and a font-size trick can do to an embedded element.
  reset: {
    css: `* { all: unset; } * { color: crimson !important; font: italic 30px serif !important; letter-spacing: 4px !important; box-sizing: content-box !important; }
      div { display: none !important; background: yellow !important; z-index: 0 !important; transform: rotate(9deg) !important; opacity: .3 !important; }
      main, h1, h2, p, section { display: block !important; } button { display: none !important; } style, script, title, head { display: none !important; }`,
  },
  huge: {
    css: 'html { font-size: 48px; } button, input, textarea { font-size: 2rem !important; width: 100% !important; } svg { width: 300px !important; }',
  },
  rtl: { html: 'dir="rtl"' },
  filter: { css: 'body { filter: grayscale(1); }' },
  // Each makes <body> what fixed elements are placed by, or changes their size.
  moved: { css: 'body { translate: 0 0; }' },
  contained: { css: 'body { contain: paint; }' },
  zoomed: { css: 'body { zoom: 1.25; }' },
  // The same on <html>, which every element of the page is inside of.
  'html-moved': { css: 'html { transform: translateZ(0); } main { min-height: 3000px; }' },
  'html-contained': { css: 'html { contain: paint; } main { min-height: 3000px; }' },
  'html-zoomed': { css: 'html { zoom: 1.25; }' },
  csp: {
    headers: {
      'content-security-policy':
        "default-src 'none'; script-src {api}; connect-src {api}; style-src 'nonce-host'; require-trusted-types-for 'script'; trusted-types 'none'; base-uri 'none'",
    },
  },
};

export function renderHost(
  url: URL,
  api: string,
): { status: number; html: string; headers: Record<string, string> } {
  const [, name = 'en', ...rest] = url.pathname.split('/');
  const variant = VARIANTS[name];
  const path = `/${rest.join('/') || 'pricing'}`;
  const lang: Lang = name.endsWith('zh') ? 'zh' : 'en';
  const page = PAGES[lang][path] ?? {
    title: `Checkout | ${SITE_NAME[lang]}`,
    html: '<h1>Checkout</h1><p>Nothing to see.</p>',
  };
  const attributes = Array.from(url.searchParams, ([key, value]) => `data-${key}="${value}"`).join(' ');
  const tag = `<script src="${api}/popbell.js" data-site="demo" ${attributes} async></script>`;
  if (name === 'layout')
    return { status: 200, html: renderLayout(decodeURIComponent(rest[0] ?? ''), tag), headers: {} };
  if (!variant) return { status: 404, html: 'not found', headers: {} };
  const nav = Object.entries(PAGES[lang])
    .map(([p, { title }]) => `<a href="/${name}${p}">${title.split(' | ')[0]}</a>`)
    .join('');
  const headers = Object.fromEntries(
    Object.entries(variant.headers ?? {}).map(([k, v]) => [k, v.replaceAll('{api}', api)]),
  );
  const inline = url.searchParams.has('inline') ? '<div data-popbell-ask style="margin:0 0 40px"></div>' : '';
  const html = `<!doctype html>
<html lang="${lang === 'zh' ? 'zh-CN' : 'en'}" ${variant.html ?? ''}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title><style nonce="host">${BASE}${variant.css ?? ''}</style>
${url.searchParams.has('twice') ? tag : ''}${tag}</head>
<body>
<header class="top"><b>${SITE_NAME[lang]}</b><nav>${nav}</nav></header>
<main>${inline}${page.html}</main>
<footer>© 2026 ${SITE_NAME[lang]}</footer>
</body></html>`;
  return { status: 200, html, headers };
}
