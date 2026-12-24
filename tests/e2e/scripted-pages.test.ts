/** Pages that show their content only after their scripts have run, read in real Chrome. */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { findChrome } from '../../src/server/knowledge/browser/chrome.ts';
import { createBrowser } from '../../src/server/knowledge/browser/index.ts';
import { safeFetch } from '../../src/server/security/ssrf.ts';
import { silent } from '../unit/knowledge/helpers.ts';
import { closeWebsites, crawlSetup, type Routes, website } from '../unit/knowledge/website.ts';

afterEach(closeWebsites);

const long = (text: string) => `${text}。`.repeat(40);
const script = (code: string) => ({ headers: { 'content-type': 'text/javascript' }, body: code });
const shell = (body: string) =>
  `<!doctype html><html lang="zh"><head><title>店铺</title></head><body>${body}</body></html>`;
const links = (paths: string[]) => paths.map((path) => `<a href="${path}">${path}</a>`).join('');

/** Builds its elements and loads its texts like an application made with React. One file serves all of its pages. */
const REACT = `
  const h = (tag, props, ...children) => {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children);
    return el;
  };
  fetch('/api' + location.pathname).then((res) => res.json()).then(({ title, text, next }) => {
    document.title = title;
    document.getElementById('root').replaceChildren(
      h('main', {}, h('h1', {}, title), h('p', {}, text), ...next.map((href) => h('a', { href }, href))));
  });`;
const react = shell(
  '<noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script src="/react.js"></script>',
);
const answer = (title: string, next: string[] = []) => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ title, text: long(`${title}的说明`), next }),
});

/** Everything that belongs to browsers of this process. */
function leftovers(): string[] {
  const mark = `popbell-browser-${process.pid}-`;
  const processes = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).split('\n');
  return [...readdirSync(tmpdir()), ...processes].filter((entry) => entry.includes(mark));
}

describe.skipIf(!findChrome('auto'))('pages that need JavaScript', () => {
  it('are read as visitors see them', { timeout: 120_000 }, async () => {
    const routes: Routes = {
      '/': shell(
        `<main><p>${long('首页')}</p>${links(['/about', '/vue', '/slow', '/shadow', '/old'])}</main>`,
      ),
      '/react.js': script(REACT),
      '/about': react,
      '/api/about': answer('关于我们', ['/returns']),
      '/returns': react,
      '/api/returns': answer('退换货'),
      '/vue': shell('<div id="app"></div><script type="module" src="/vue.js"></script>'),
      '/vue.js': script(`import { text } from '/text.js';
        document.getElementById('app').innerHTML = '<div data-v-1><h1>配送</h1><p>' + text + '</p></div>';`),
      '/text.js': script(`export const text = '${long('下单后两天送达')}';`),
      '/slow': shell(`<div id="app">加载中</div><script>setTimeout(() => {
        document.getElementById('app').innerHTML = '<h1>门店</h1><p>${long('周一店休')}</p>'; }, 2000)</script>`),
      '/shadow':
        shell(`<shop-card></shop-card><script>customElements.define('shop-card', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<h1>保修</h1><p>${long('保修三年')}</p>';
        } })</script>`),
      '/old': shell('<div id="app"></div><script>location.replace("/new")</script>'),
      '/new': shell(`<h1>搬家了</h1><p>${long('新的地址')}</p>`),
    };
    const { base } = await website(routes);
    // This is about what is read, not how fast: with the usual 15 seconds a page, a busy machine may miss one.
    const config = { chromePath: 'auto', chromeSandbox: true, allowPrivateNetwork: true, version: 'test' };
    const browser = createBrowser({ config, log: silent, fetch: safeFetch, pageMs: 60_000 });
    const { crawl, urls, knowledge, site } = crawlSetup(base, { chromePath: 'auto', browser });
    expect(knowledge.browser()).toBe('ready');
    expect(await crawl()).toMatchObject({ status: 'done', failed: 0, needBrowser: 0 });
    expect(urls()).toEqual(['/', '/about', '/new', '/returns', '/shadow', '/slow', '/vue']);
    const text = (path: string) => knowledge.getPage(site.id, base + path)?.content;
    expect(text('/about')).toContain('关于我们的说明');
    expect(text('/returns')).toContain('退换货的说明');
    expect(text('/vue')).toContain('下单后两天送达');
    expect(text('/slow')).toContain('周一店休');
    expect(text('/slow')).not.toContain('加载中');
    expect(text('/shadow')).toContain('保修三年');
    await knowledge.close();
    expect(leftovers()).toEqual([]);
  });

  it('cannot hold up the others, whatever they do', { timeout: 120_000 }, async () => {
    const bad = ['/spinner', '/stuck', '/circle', '/hungry', '/good'];
    const endless = (code: string) => shell(`<div id="app"></div><script>${code}</script>`);
    const { base } = await website({
      '/': shell(`<main><p>${long('首页')}</p>${links(bad)}</main>`),
      '/spinner': shell(
        '<div id="app">加载中</div><script>setInterval(() => fetch("/poll?" + Math.random()), 200)</script>',
      ),
      '/stuck': endless('for (;;);'),
      '/circle': endless('location.href = "/circle?" + Math.random()'),
      '/hungry': endless(`const all = [];
        (function more() { all.push(new Uint8Array(5e7).fill(7)); setTimeout(more); })()`),
      '/good': react,
      '/react.js': script(REACT),
      '/api/good': answer('一切正常'),
    });
    const { crawl, urls, knowledge } = crawlSetup(base, { chromePath: 'auto' });
    const job = await crawl();
    expect(urls()).toEqual(['/', '/good']);
    expect(job.errors.map(({ url }) => new URL(url).pathname).sort()).toEqual([
      '/circle',
      '/hungry',
      '/spinner',
      '/stuck',
    ]);
    await knowledge.close();
    expect(leftovers()).toEqual([]);
  });
});
