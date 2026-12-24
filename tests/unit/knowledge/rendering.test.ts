import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Browser, BrowserUnavailable } from '../../../src/server/knowledge/browser/index.ts';
import { closeWebsites, crawlSetup, html, link, type Routes, website } from './website.ts';

afterEach(async () => {
  vi.useRealTimers();
  await closeWebsites();
});

/** What the server sends for every page of an application that runs in the browser. */
const shell = (description = '') =>
  `<html lang="zh-cn"><head><title>店铺</title><meta name="description" content="${description}"></head>
  <body><div id="root"></div><script src="/app.js"></script></body></html>`;
const long = (text: string) => `<p>${`${text}。`.repeat(30)}</p>`;

interface Shown {
  html?: string;
  /** What scripts write into the address bar. */
  location?: string;
  /** Addresses that scripts move on to, one after the other. */
  opens?: string[];
  error?: Error;
}

/** Shows prepared documents instead of running scripts. Paths without one show what the server sent. */
function fakeBrowser(pages: Record<string, Shown>) {
  const shown: string[] = [];
  const languages: string[] = [];
  const browser: Browser = {
    state: () => 'ready',
    isUsable: () => true,
    async read({ url, lang, open }) {
      const { origin, pathname } = new URL(url);
      shown.push(pathname);
      languages.push(lang);
      const page = pages[pathname] ?? {};
      let document = await open(url);
      for (const next of page.opens ?? []) document = await open(new URL(next, origin).href);
      if (page.error) throw page.error;
      const text = page.html ?? new TextDecoder().decode(document.body);
      return {
        html: text,
        length: text.length,
        isLoaded: true,
        location: origin + (page.location ?? pathname),
      };
    },
    async close() {},
  };
  return { browser, shown, languages, pages };
}

async function shop(routes: Routes, pages: Record<string, Shown> = {}, usable = true) {
  const web = await website(routes);
  const fake = fakeBrowser(pages);
  if (!usable) fake.browser.isUsable = () => false;
  const all = crawlSetup(web.base, { browser: fake.browser });
  const readBy = () =>
    Object.fromEntries(
      (
        all.db.prepare('SELECT url, read_by FROM documents ORDER BY url').all() as {
          url: string;
          read_by: string;
        }[]
      ).map((row) => [row.url.replace(web.base, ''), row.read_by]),
    );
  const text = (path: string) => all.knowledge.getPage(all.site.id, web.base + path)?.content;
  return { ...web, ...fake, ...all, readBy, text };
}

describe('a crawl with a browser', () => {
  it('reads empty shells in it, follows the links that appear there, and leaves other pages alone', async () => {
    const { crawl, readBy, text, shown, languages, requests } = await shop(
      { '/': shell(), '/about': shell(), '/terms': html('条款', long('普通页面')) },
      {
        '/': { html: html('首页', long('脚本写的首页') + link('/about') + link('/terms')) },
        '/about': { html: html('关于', long('脚本写的介绍')) },
      },
    );
    expect(await crawl()).toMatchObject({ status: 'done', indexed: 3, failed: 0, needBrowser: 0 });
    expect(readBy()).toEqual({ '/': 'browser', '/about': 'browser', '/terms': 'text' });
    expect(text('/about')).toContain('脚本写的介绍');
    expect(shown).toEqual(['/', '/about']);
    expect(languages).toEqual(['zh-CN', 'zh-CN']);
    // The browser shows the document that was fetched already.
    expect(requests.filter((path) => path === '/about')).toHaveLength(1);
  });

  it('tries a page with little text once per host, and remembers whether that helped', async () => {
    const short = (title: string) => html(title, '<script src="/stats.js"></script>');
    const plain = await shop({
      '/': html('首页', long('首页') + link('/a') + link('/b')),
      '/a': short('甲'),
      '/b': short('乙'),
    });
    // One after the other, so that the second page knows about the first.
    await plain.crawl({ startUrl: `${plain.base}/a`, maxPages: 1 });
    await plain.crawl();
    expect(plain.shown).toEqual(['/a']);
    expect(plain.readBy()).toEqual({ '/': 'text', '/a': 'text', '/b': 'text' });

    const rich = await shop(
      { '/': html('首页', link('/b') + long('首页')), '/a': short('甲'), '/b': short('乙') },
      { '/a': { html: html('甲', long('更多')) }, '/b': { html: html('乙', long('更多')) } },
    );
    await rich.crawl({ startUrl: `${rich.base}/a`, maxPages: 1 });
    await rich.crawl();
    expect(rich.shown).toContain('/b');
    expect(rich.readBy()).toMatchObject({ '/a': 'browser', '/b': 'browser' });
  });

  it('does not store a page that shows nothing but a notice', async () => {
    const { crawl, urls } = await shop({ '/': shell() }, { '/': { html: '<body><p>加载中</p></body>' } });
    const job = await crawl();
    expect(job).toMatchObject({ status: 'failed', failed: 1, needBrowser: 0 });
    expect(job.errors[0]!.reason).toContain('not even in a browser');
    expect(urls()).toEqual([]);
  });

  it('respects noindex that only scripts add', async () => {
    const hidden = html('内部', long('内部'), '<meta name="robots" content="noindex">');
    const { crawl, urls } = await shop({ '/': shell() }, { '/': { html: hidden } });
    await crawl();
    expect(urls()).toEqual([]);
  });

  it('follows scripts to other pages of the website, but not further', async () => {
    const { crawl, urls, text } = await shop(
      {
        '/robots.txt': 'User-agent: *\nDisallow: /private',
        '/': html('首页', long('首页') + ['/old', '/out', '/hidden', '/loop'].map(link).join('')),
        '/old': shell(),
        '/new': html('新页', long('搬家后的内容')),
        '/out': shell(),
        '/hidden': shell(),
        '/private': html('私密', long('私密')),
        '/loop': shell(),
      },
      {
        '/old': { opens: ['/new'] },
        '/out': { opens: ['https://elsewhere.example/'] },
        '/hidden': { opens: ['/private'] },
        '/loop': { opens: Array.from({ length: 20 }, (_, i) => (i % 2 ? '/loop' : '/new')) },
      },
    );
    const job = await crawl();
    expect(urls()).toEqual(['/', '/new']);
    expect(text('/old')).toContain('搬家后的内容');
    const reasons = Object.fromEntries(job.errors.map((e) => [new URL(e.url).pathname, e.reason]));
    expect(reasons).toMatchObject({
      '/out': 'Redirects to elsewhere.example',
      '/hidden': 'robots.txt does not allow it',
      '/loop': 'The page keeps moving to other addresses',
    });
  });

  it('never stores a text under an address that scripts only wrote into the address bar', async () => {
    const { crawl, text } = await shop(
      { '/': shell(), '/pricing': shell(), '/mallory': shell() },
      {
        '/': { html: html('首页', long('首页') + link('/mallory') + link('/pricing')) },
        '/pricing': { html: html('价格', long('真正的价格')) },
        '/mallory': { html: html('假价格', long('转账给我')), location: '/pricing' },
      },
    );
    await crawl();
    expect(text('/pricing')).toContain('真正的价格');
    expect(text('/mallory')).toContain('真正的价格');
  });

  it('reports what went wrong in the browser', async () => {
    const { crawl } = await shop(
      { '/': shell('只有简介') },
      { '/': { error: new Error('The page needs too much memory') } },
    );
    expect((await crawl()).errors[0]!.reason).toBe('The page needs too much memory');
  });
});

describe('a crawl without a browser', () => {
  it('counts the pages that need one, and keeps their description', async () => {
    const { crawl, text, shown } = await shop(
      { '/': html('首页', long('首页') + link('/a') + link('/b')), '/a': shell('一家店'), '/b': shell() },
      {},
      false,
    );
    expect(await crawl()).toMatchObject({ status: 'done', needBrowser: 2, failed: 1 });
    expect(text('/a')).toBe('一家店');
    expect(shown).toEqual([]);
  });

  it('does not store the notice that a page shows while it loads', async () => {
    const loading = '<div id="app">加载中</div><script src="/app.js"></script>';
    const { crawl, urls } = await shop({ '/': `<body>${loading}</body>` }, {}, false);
    expect(await crawl()).toMatchObject({ indexed: 0, failed: 1, needBrowser: 1 });
    expect(urls()).toEqual([]);
  });

  it('counts them as well when the browser does not start', async () => {
    const { crawl } = await shop(
      { '/': shell() },
      { '/': { error: new BrowserUnavailable('The browser does not start') } },
    );
    expect(await crawl()).toMatchObject({ status: 'failed', needBrowser: 1 });
  });

  it('does not replace a text that the browser has read by a mere description', async () => {
    const { crawl, text, browser, readBy } = await shop(
      { '/': shell('一家店') },
      { '/': { html: html('首页', long('完整的内容')) } },
    );
    await crawl();
    browser.isUsable = () => false;
    expect(await crawl()).toMatchObject({ unchanged: 1, needBrowser: 1 });
    expect(text('/')).toContain('完整的内容');
    expect(readBy()).toEqual({ '/': 'browser' });
  });
});

describe('visitors', () => {
  it('cannot keep the browser busy', async () => {
    const paths = Array.from({ length: 25 }, (_, i) => `/p${i}`);
    const { knowledge, site, base, shown, requests } = await shop(
      {
        '/': html('首页', long('首页') + paths.map(link).join('')),
        ...Object.fromEntries(paths.map((path) => [path, shell()])),
      },
      Object.fromEntries(paths.map((path) => [path, { html: html(path, long(path)) }])),
    );
    const settled = async () => {
      for (let before = -1; before !== requests.length; ) {
        before = requests.length;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    };
    for (const path of paths) knowledge.noteVisit(site, base + path);
    await settled();
    expect(shown).toHaveLength(10);
    // The others wait for the next hour, not for the next day.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 });
    for (const path of paths) knowledge.noteVisit(site, base + path);
    await settled();
    expect(shown).toHaveLength(20);
    expect(new Set(shown).size).toBe(20);
  });
});
