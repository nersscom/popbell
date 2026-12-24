import { describe, expect, it } from 'vitest';
import { needsBrowser } from '../../../src/server/knowledge/browser/shell.ts';
import { extractHtml } from '../../../src/server/knowledge/extract.ts';
import { cpuTime } from '../cpu.ts';

const page = (body: string, head = '') =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const judge = (html: string) => needsBrowser(html, extractHtml(html, 'https://a.example/').content);
const script = '<script type="module" src="/assets/index-4f2a.js"></script>';
const long = '我们的仓库在杭州，工作日下午四点前的订单当天发货。'.repeat(30);

describe('needsBrowser', () => {
  it.each([
    [
      'Create React App',
      `<noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div>${script}`,
    ],
    ['Vite and Vue', `<div id="app"><!--app-html--></div>${script}`],
    ['Angular', `<app-root></app-root>${script}`],
    ['Nuxt without server rendering', `<div id="__nuxt"></div><script>window.__NUXT__={}</script>`],
    ['a loading notice', `<div id="app"><div class="spinner"><p>加载中…</p></div></div>${script}`],
    [
      'a static header and footer',
      `<nav><a href="/">首页</a></nav><div id="app"></div><footer>© 2026</footer>${script}`,
    ],
    [
      'a hint in Chinese',
      `<noscript><strong>请开启脚本后访问</strong></noscript><div class="x"></div>${script}`,
    ],
  ])('is sure about %s', (_name, body) => {
    expect(judge(page(body))).toBe('yes');
  });

  it.each([
    ['a long page with scripts', `<main><p>${long}</p></main>${script}`],
    ['a long page rendered on the server', `<div id="__next"><main><p>${long}</p></main></div>${script}`],
    ['a short page without scripts', '<main><p>电话 0571-1234。</p></main>'],
    ['an empty page without scripts', '<div id="app"></div>'],
  ])('leaves %s alone', (_name, body) => {
    expect(judge(page(body))).toBe('no');
  });

  it.each([
    ['a short page with a script', `<main><p>电话 0571-1234。</p></main>${script}`],
    [
      'some text beside an empty mount',
      `<div class="intro"><p>${long.slice(0, 200)}</p></div><div id="app"></div>${script}`,
    ],
    [
      'a tracking pixel for browsers without scripts',
      `<noscript><img src="https://stat.example/p.gif"></noscript><main><p>电话 0571-1234。</p></main>${script}`,
    ],
  ])('is not sure about %s', (_name, body) => {
    expect(judge(page(body))).toBe('maybe');
  });

  it('does not take long over hostile markup', () => {
    const started = cpuTime();
    needsBrowser(`<script></script>${'<noscript>'.repeat(300_000)}`, '');
    needsBrowser(`<script></script>${'<x-a>'.repeat(300_000)}`, '');
    needsBrowser(`<script></script>${'<div id="app">'.repeat(190)}${'some words '.repeat(90_000)}`, '');
    expect(cpuTime() - started).toBeLessThan(3000);
  });
});
