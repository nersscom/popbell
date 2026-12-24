/** Pages that are hard to narrow. `#t` is the element whose place is compared with that in a narrower window. */

const box = (css: string) => `#t{${css}}`;
const bar = 'top:0;height:60px;background:#123;color:#fff;';
const text = '<p>Beans, roasted in small batches, and what to do when the drum stops.</p>'.repeat(40);

export interface Layout {
  css: string;
  html: string;
  /** Attributes of <html>. */
  root?: string;
  /** No doctype. */
  quirks?: boolean;
}

const LAYOUTS: Record<string, Layout> = {
  // Fixed to the window
  'header, left and right': { css: box(`position:fixed;${bar}left:0;right:0`), html: '<div id=t>Logo</div>' },
  'header, 100%': {
    css: box(`position:fixed;${bar}left:0;width:100%;padding:0 24px;box-sizing:border-box`),
    html: '<div id=t>Logo</div>',
  },
  'header, 100% and transitions': {
    css: `*{transition:all .4s}${box(`position:fixed;${bar}left:0;width:100%`)}`,
    html: '<div id=t>Logo</div>',
  },
  'header, 100vw': { css: box(`position:fixed;${bar}left:0;width:100vw`), html: '<div id=t>Logo</div>' },
  'header, min-width 100vw': {
    css: box(`position:fixed;${bar}left:0;min-width:100vw`),
    html: '<div id=t>Logo</div>',
  },
  'header, !important': {
    css: `body #t{position:fixed!important;${bar}left:0!important;right:0!important;width:auto!important}`,
    html: '<div id=t>Logo</div>',
  },
  'header with a wide inner part': {
    css: `header{position:fixed;${bar}left:0;right:0}${box('width:100vw;height:60px')}`,
    html: '<header><div id=t>Logo</div></header>',
  },
  'header, centred with a maximum': {
    css: box(`position:fixed;${bar}left:0;right:0;margin:0 auto;max-width:900px`),
    html: '<div id=t>Logo</div>',
  },
  'button in the corner': {
    css: box('position:fixed;right:24px;bottom:90px;width:48px;height:48px;background:#c00'),
    html: '<div id=t></div>',
  },
  'button as wide as its text': {
    css: box('position:fixed;right:5%;bottom:90px;background:#c00'),
    html: '<div id=t>Chat with us</div>',
  },
  // As on ant.design: the scrollbar is taken into account with 100vw.
  'list of contents, 100vw in the margin': {
    css: box(
      'position:fixed;top:80px;right:0;width:148px;height:300px;margin-right:calc(100% + 8px - 100vw)',
    ),
    html: '<div id=t></div>',
  },
  'dialog, moved by half': {
    css: box('position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:600px;height:200px'),
    html: '<div id=t></div>',
  },
  'dialog, automatic margins': {
    css: box('position:fixed;inset:0;margin:auto;width:600px;height:200px;max-width:90%'),
    html: '<div id=t></div>',
  },
  'dialog in an overlay': {
    css: `.o{position:fixed;inset:0;display:grid;place-items:center;background:#0004}${box('width:400px;height:100px')}`,
    html: '<div class=o><div id=t></div></div>',
  },
  'bar, partly wide': {
    css: box('position:fixed;left:25%;width:50%;bottom:0;height:40px;background:#123'),
    html: '<div id=t></div>',
  },
  // Absolute, but without a positioned ancestor
  'absolute header': {
    css: box(`position:absolute;${bar}left:0;width:100%`),
    html: '<div id=t>Logo</div>',
  },
  'absolute at the right': {
    css: box('position:absolute;top:80px;right:30px;width:200px;height:50px;background:#123'),
    html: '<div id=t></div>',
  },
  // In the normal flow, but as wide as the window
  'full width, calc': {
    css: `main{max-width:800px;margin:0 auto}${box('width:100vw;margin-left:calc(50% - 50vw);height:200px')}`,
    html: `<main><div id=t></div></main>`,
  },
  'full width, half and half': {
    css: `main{max-width:800px;margin:0 auto;padding:0 20px}${box('position:relative;left:50%;right:50%;width:100vw;margin:0 -50vw;height:200px')}`,
    html: `<main><div id=t></div></main>`,
  },
  'full width, transform': {
    css: `main{max-width:800px;margin:0 auto}${box('position:relative;left:50%;transform:translateX(-50%);width:100vw;height:200px')}`,
    html: `<main><div id=t></div></main>`,
  },
  'full width, clipped by a wrapper': {
    css: `.w{overflow:hidden}main{max-width:800px;margin:0 auto}${box('width:100vw;margin-left:calc(50% - 50vw);height:200px')}`,
    html: `<div class=w><main><div id=t></div></main></div>`,
  },
  'body of 100vw': {
    css: `body{width:100vw;overflow-x:hidden}${box('height:50px')}`,
    html: '<div id=t></div>',
  },
  // Whole pages
  'app shell, fixed': {
    css: `body{overflow:hidden}.app{position:fixed;inset:0;display:flex}nav{width:200px}${box('flex:1;overflow:auto')}`,
    html: `<div class=app><nav></nav><div id=t>${text}</div></div>`,
  },
  'app shell, 100vh': {
    css: `html,body{height:100%;overflow:hidden}.app{height:100vh;display:grid;grid-template-columns:240px 1fr}${box('overflow:auto')}`,
    html: `<div class=app><nav></nav><div id=t>${text}</div></div>`,
  },
  'html of 100% with padding': {
    css: `html{width:100%;padding:0 10px;box-sizing:border-box}${box('height:50px')}`,
    html: '<div id=t></div>',
  },
  'no doctype': { css: box('height:50px;width:100%'), html: '<div id=t></div>', quirks: true },
  'right to left': {
    css: box('position:fixed;top:0;left:0;right:0;height:50px'),
    html: '<div id=t></div>',
    root: 'dir=rtl',
  },
  // Rules for the width of the window. At 1440px without the sidebar, others apply than at 1037px beside it.
  'media queries': {
    css: `${box('height:50px;width:100px')}@media (min-width:1100px){#t{width:900px}}@media (max-width:1099.98px) and (min-width:900px){#t{width:500px}}`,
    html: '<div id=t></div>',
  },
  'media queries in em, ranges, layers and conditions': {
    css: `${box('height:50px')}@layer a{@media (width >= 80rem){#t{margin-left:300px}}}@media (50rem <= width < 75em){#t{margin-left:40px}}@supports (display:grid){@media not all and (min-width:calc(1000px + 100px)){#t{margin-right:70px}}}`,
    html: '<div id=t></div>',
  },
  'media attribute': {
    css: box('height:50px'),
    html: '<style media="(min-width: 1200px)">#t{width:900px}</style><style media="(max-width: 1100px)">#t{width:300px}</style><div id=t></div>',
  },
  // As in VitePress: the width of the fixed side menu is calculated only for large windows.
  'side menu of a documentation site': {
    css: `#t{position:fixed;top:0;bottom:0;left:0;width:272px}@media (min-width:1440px){#t{width:calc((100% - 1376px)/2 + 240px)}}main{padding-left:272px}`,
    html: `<div id=t></div><main>${text}</main>`,
  },
  'menu button instead of a header': {
    css: `${box(`position:fixed;${bar}left:0;right:0`)}@media (max-width:1100px){#t{left:auto;right:20px;width:60px}}`,
    html: '<div id=t></div>',
  },
  'grid that wraps': {
    css: `.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:20px}.g div{height:80px}`,
    html: '<div class=g><div></div><div></div><div></div><div id=t></div></div>',
  },
};

/** Not compared with a narrower window: each has a test of its own. */
const SPECIAL: Record<string, Layout> = {
  drawer: {
    css: `${box('position:fixed;top:0;right:0;width:320px;height:100%;background:#909;transform:translateX(100%);transition:transform .25s')}.open #t{transform:none}`,
    html: `<button id=b onclick="document.body.classList.toggle('open')">Cart</button><div id=t></div>${text}`,
  },
  'drawer, right': {
    css: `${box('position:fixed;top:0;right:-320px;width:320px;height:100%;background:#909;transition:right .25s')}.open #t{right:0}`,
    html: `<button id=b onclick="document.body.classList.toggle('open')">Cart</button><div id=t></div>${text}`,
  },
  checkbox: {
    css: `${box('display:none;position:fixed;top:0;left:0;right:0;height:80px;background:#909')}#b:checked~#t{display:block}`,
    html: `<input type=checkbox id=b><div id=t></div>${text}`,
  },
  long: {
    css: `main{max-width:900px;margin:auto}h2{scroll-margin:80px}`,
    html: `<main>${Array.from({ length: 30 }, (_, i) => `<h2 id=h${i}>Part ${i}</h2>${text.slice(0, 1600)}`).join('')}</main>`,
  },
  'fixed width': {
    css: 'body{margin:0}.w{width:1200px;margin:0 auto;height:400px;position:relative;background:#eee}#t{position:absolute;right:0;top:0}',
    html: '<div class=w><button id=t>Buy</button></div>',
  },
  transformed: { css: 'html{transform:translateZ(0)}', html: text },
  'transformed, old browser': {
    css: 'html{transform:translateZ(0)}',
    html: `<script>delete HTMLElement.prototype.showPopover</script>${text}`,
  },
};

export const COMPARED = Object.keys(LAYOUTS);

export function renderLayout(name: string, script: string): string {
  const layout = LAYOUTS[name] ?? SPECIAL[name];
  if (!layout) return 'not found';
  return `${layout.quirks ? '' : '<!doctype html>'}<html lang="en" ${layout.root ?? ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>Layout</title><style>${layout.css}</style>${script}</head>
<body>${layout.html}</body></html>`;
}
