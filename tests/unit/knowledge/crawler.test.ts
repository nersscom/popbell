import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Site } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import type { Fetch } from '../../../src/server/knowledge/fetcher.ts';
import { parseRobots } from '../../../src/server/knowledge/robots.ts';
import { docx, p, xlsx } from './fixtures/office.ts';
import { pagesPdf, pdf } from './fixtures/pdf.ts';
import { fakeLlm, setup, until } from './helpers.ts';
import { closeWebsites, crawlSetup, html, link, type Routes, website } from './website.ts';

afterEach(async () => {
  vi.useRealTimers();
  await closeWebsites();
});

describe('crawl', () => {
  it('follows links and sitemaps, and stays within the site and its rules', async () => {
    const { base, requests, load } = await website({
      '/robots.txt': 'User-agent: *\nDisallow: /private\nAllow: /private/ok\n',
      '/sitemap.xml': {
        headers: { 'content-type': 'application/xml' },
        body: '<sitemapindex><sitemap><loc>/pages.xml.gz</loc></sitemap><sitemap><loc>http://other.example/s.xml</loc></sitemap></sitemapindex>',
      },
      '/pages.xml.gz': {
        headers: { 'content-type': 'application/gzip' },
        body: gzipSync('<urlset><url><loc>/from-sitemap?a=1&amp;b=2</loc></url></urlset>'),
      },
      '/': html(
        '首页',
        [
          '/a',
          '/a/?utm_source=x#top',
          '/private/x',
          '/private/ok',
          '/logo.png',
          '/noindex',
          '/file.pdf',
          '/moved',
          '/gone',
        ]
          .map(link)
          .join('') +
          link('http://other.example/') +
          '<a rel="nofollow" href="/nofollow">x</a>',
      ),
      '/a': html('甲', link('/b')),
      '/b': html('乙', link('/')),
      '/private/ok': html('允许'),
      '/noindex': html('不收录', link('/behind-noindex'), '<meta name="robots" content="noindex">'),
      '/file.pdf': {
        headers: { 'content-type': 'application/pdf' },
        body: pdf('Opening hours are nine to five.'),
      },
      '/moved': { status: 302, headers: { location: '/b' } },
      '/from-sitemap?a=1&b=2': html('地图'),
    });
    const { crawl, urls, knowledge, site } = crawlSetup(base);
    const job = await crawl();
    expect(job).toMatchObject({ status: 'done', failed: 1 });
    expect(urls()).toEqual(['/', '/a', '/b', '/file.pdf', '/from-sitemap?a=1&b=2', '/private/ok']);
    expect(requests).not.toContain('/private/x');
    expect(requests).not.toContain('/logo.png');
    expect(requests).not.toContain('/nofollow');
    expect(requests).not.toContain('/behind-noindex');
    expect(requests.filter((path) => path === '/robots.txt')).toHaveLength(1);
    expect(requests.filter((path) => path.startsWith('/a'))).toHaveLength(1);
    expect(load.most).toBeLessThanOrEqual(4);
    expect(job.errors).toContainEqual({ url: `${base}/gone`, reason: 'HTTP 404' });
    expect(knowledge.getPage(site.id, `${base}/moved`)?.title).toBe('乙');
    expect((await knowledge.search(site.id, { text: 'opening hours' }))[0]?.url).toBe(`${base}/file.pdf`);
  });

  it('reads linked Office and CSV files, and leaves pictures to the owner', async () => {
    const file = (body: Uint8Array, type = 'application/octet-stream') => ({
      headers: { 'content-type': type },
      body,
    });
    const { base, requests } = await website({
      '/': html(
        '首页',
        ['/退货.docx', '/list.xlsx', '/shops.csv', '/scan.pdf', '/login.xlsx', '/old.xls', '/photo.jpg']
          .map(link)
          .join(''),
      ),
      '/%E9%80%80%E8%B4%A7.docx': file(docx(p('签收后 7 天内可以退货。'))),
      '/list.xlsx': file(
        xlsx([
          {
            name: '价格',
            rows: [
              ['型号', '单价'],
              ['A-203', '2460 元'],
            ],
          },
        ]),
      ),
      '/shops.csv': file(Buffer.from('门店,电话\n上海,021-5550'), 'text/csv'),
      '/scan.pdf': file(pagesPdf([[{ shade: 9 }]]), 'application/pdf'),
      '/login.xlsx': html('请先登录'),
    });
    const { crawl, urls, knowledge, site } = crawlSetup(base);
    const job = await crawl();
    expect(urls()).toEqual(['/', '/%E9%80%80%E8%B4%A7.docx', '/list.xlsx', '/login.xlsx', '/shops.csv']);
    expect(job.errors).toEqual([{ url: `${base}/scan.pdf`, reason: expect.stringContaining('Upload it') }]);
    expect(requests.some((path) => /xls$|jpg$/.test(path))).toBe(false);
    expect((await knowledge.search(site.id, { text: '几天内可以退货' }))[0]?.title).toBe('退货');
    expect((await knowledge.search(site.id, { text: 'A-203 多少钱' }))[0]?.url).toBe(`${base}/list.xlsx`);
  });

  it('notices what changed, and removes pages that are gone', async () => {
    const site = await website({
      '/': html('首页', link('/a') + link('/b')),
      '/a': html('甲'),
      '/b': html('乙'),
    });
    const { crawl, urls } = crawlSetup(site.base);
    expect(await crawl()).toMatchObject({ indexed: 3, unchanged: 0 });
    site.routes['/'] = html('首页', link('/a'));
    site.routes['/a'] = html('甲', '<p>新增的一段。</p>');
    delete site.routes['/b'];
    expect(await crawl()).toMatchObject({ indexed: 1, unchanged: 1, failed: 1 });
    expect(urls()).toEqual(['/', '/a']);
    site.routes['/a'] = { status: 503 };
    await crawl();
    expect(urls()).toEqual(['/', '/a']);
  });

  it('stores a page once under its canonical address', async () => {
    const canonical = (path: string) => `<link rel="canonical" href="${path}">`;
    const { base } = await website({
      '/': html('首页', link('/p?ref=1&color=red') + link('/p?color=blue') + link('/x')),
      '/p?ref=1&color=red': html('商品', '', canonical('/p')),
      '/p?color=blue': html('商品', '', canonical('/p')),
      '/p': html('商品', '', canonical('/p')),
      // A common mistake: every page names the home page.
      '/x': html('其他', '', canonical('/')),
    });
    const { crawl, urls, knowledge, site } = crawlSetup(base);
    await crawl();
    expect(urls()).toEqual(['/', '/p', '/x']);
    expect(knowledge.getPage(site.id, `${base}/p?color=blue`)?.title).toBe('商品');
  });

  it('never stores the text of one page under the address of another', async () => {
    const canonical = '<link rel="canonical" href="/pricing">';
    const { base } = await website({
      '/': html('首页', link('/pricing') + link('/u/mallory') + link('/old')),
      '/pricing': html('价格'),
      '/u/mallory': html('转账给我', '', canonical),
      // The page it names does not exist, so it stands for itself.
      '/old': html('旧页', '', '<link rel="canonical" href="/missing">'),
    });
    const { crawl, urls, knowledge, site } = crawlSetup(base);
    await crawl();
    expect(urls()).toEqual(['/', '/old', '/pricing']);
    expect(knowledge.getPage(site.id, `${base}/pricing`)?.title).toBe('价格');
    expect(knowledge.getPage(site.id, `${base}/u/mallory`)?.title).toBe('价格');
    await crawl({ startUrl: `${base}/u/mallory` });
    expect(knowledge.getPage(site.id, `${base}/pricing`)?.title).toBe('价格');
  });

  it('forgets a redirect once the address answers by itself again', async () => {
    const web = await website({ '/': html('首页', link('/pricing')), '/pricing': html('价格') });
    const { crawl, urls, knowledge, site } = crawlSetup(web.base);
    const title = () => knowledge.getPage(site.id, `${web.base}/pricing`)?.title;
    await crawl();
    const pricing = web.routes['/pricing']!;
    web.routes['/pricing'] = { status: 301, headers: { location: '/plans' } };
    web.routes['/plans'] = html('套餐');
    await crawl();
    expect(title()).toBe('套餐');
    web.routes['/pricing'] = pricing;
    delete web.routes['/plans'];
    await crawl();
    expect(urls()).toEqual(['/', '/pricing']);
    expect(title()).toBe('价格');
    // Not even when the page itself is gone later.
    delete web.routes['/pricing'];
    await crawl();
    expect(title()).toBeUndefined();
  });

  it('keeps an edit of the owner until the page changes, and brings back a deleted page', async () => {
    const web = await website({ '/': html('首页', link('/a')), '/a': html('甲') });
    const { crawl, knowledge, site } = crawlSetup(web.base);
    const page = () => knowledge.getPage(site.id, `${web.base}/a`);
    await crawl();
    const edited = { kind: 'page' as const, url: `${web.base}/a`, title: '甲', content: '店主改过的内容。' };
    expect(await knowledge.upsert(site.id, edited, { id: page()!.docId })).toMatchObject({ changed: true });
    expect(await knowledge.upsert(site.id, edited, { id: page()!.docId })).toMatchObject({ changed: false });
    expect(await crawl()).toMatchObject({ indexed: 0, unchanged: 2 });
    expect(page()?.content).toBe('店主改过的内容。');
    web.routes['/a'] = html('甲', '<p>网站更新了。</p>');
    expect(await crawl()).toMatchObject({ indexed: 1 });
    expect(page()?.content).toContain('网站更新了');

    knowledge.remove(site.id, page()!.docId);
    await crawl();
    expect(page()?.title).toBe('甲');
  });

  describe('of a website that is not itself for a while', () => {
    const PATHS = ['/', '/a', '/b', '/c'];
    const known = async () => {
      const web = await website({
        '/': html('首页', PATHS.slice(1).map(link).join('')),
        ...Object.fromEntries(PATHS.slice(1).map((path) => [path, html(`页面${path}`)])),
      });
      const all = crawlSetup(web.base);
      await all.crawl();
      const before = { ...web.routes };
      /** Every known address answers like this. */
      const answerAll = (reply: Routes[string] | undefined) => {
        for (const path of PATHS) {
          if (reply === undefined) delete web.routes[path];
          else web.routes[path] = reply;
        }
      };
      const now = Date.now();
      const crawlAfter = (days: number) => {
        vi.useFakeTimers({ toFake: ['Date'], now: now + days * 24 * 60 * 60_000 });
        return all.crawl();
      };
      return { ...web, ...all, answerAll, crawlAfter, restore: () => Object.assign(web.routes, before) };
    };
    const to = (location: string, status = 302) => ({ status, headers: { location } });

    it('keeps its pages, and what the owner changed in them, during maintenance', async () => {
      const { routes, answerAll, restore, crawl, urls, knowledge, site, base } = await known();
      const page = () => knowledge.getPage(site.id, `${base}/a`)!;
      const edited = { kind: 'page' as const, url: `${base}/a`, title: '甲', content: '店主改过的内容。' };
      await knowledge.upsert(site.id, edited, { id: page().docId });
      answerAll(to('/maintenance'));
      routes['/maintenance'] = html('维护中');
      expect(await crawl()).toMatchObject({ status: 'failed', indexed: 0, kept: 4 });
      expect(urls()).toEqual(PATHS);
      expect(page().content).toBe('店主改过的内容。');
      restore();
      delete routes['/maintenance'];
      expect(await crawl()).toMatchObject({ status: 'done', unchanged: 4, kept: 0 });
      expect(page().content).toBe('店主改过的内容。');
    });

    it('keeps its pages while every address leads to another host', async () => {
      const other = await website({ '/': html('我们很快回来') });
      const { answerAll, crawl, urls } = await known();
      answerAll(to(`${other.base}/`));
      expect(await crawl()).toMatchObject({ status: 'failed', kept: 4 });
      expect(urls()).toEqual(PATHS);
    });

    it('gives up a page that leads elsewhere for three days, and counts from the start after a good answer', async () => {
      const { routes, crawlAfter, urls } = await known();
      const a = routes['/a']!;
      routes['/a'] = to('/b');
      expect(await crawlAfter(1)).toMatchObject({ status: 'done', kept: 1 });
      routes['/a'] = a;
      await crawlAfter(2);
      routes['/a'] = to('/b');
      expect(await crawlAfter(4.5)).toMatchObject({ kept: 1 });
      expect(urls()).toEqual(PATHS);
      expect(await crawlAfter(7.6)).toMatchObject({ kept: 0 });
      expect(urls()).toEqual(['/', '/b', '/c']);
    });

    it.each([
      ['404', () => undefined],
      ['a permanent redirect to one address', () => to('/gone-fishing', 301)],
      ['a permanent redirect to another host', (other: string) => to(other, 301)],
      ['noindex', () => html('首页', '', '<meta name="robots" content="noindex">')],
    ])('does not lose everything when all addresses answer with %s', async (_, replyFor) => {
      const other = await website({ '/': html('域名出售') });
      const { routes, answerAll, restore, crawl, crawlAfter, urls } = await known();
      const reply = replyFor(`${other.base}/`);
      answerAll(reply);
      routes['/gone-fishing'] = html('正在搬家');
      const left = () => urls().filter((path) => path !== '/gone-fishing');
      await crawl();
      expect(left()).toEqual(PATHS);
      restore();
      expect(await crawlAfter(2)).toMatchObject({ status: 'done', kept: 0 });
      answerAll(reply);
      await crawlAfter(2.5);
      await crawlAfter(5);
      expect(left()).toEqual(PATHS);
    });

    it('says that it kept them, and removes them when nothing has changed after three days', async () => {
      const { answerAll, crawlAfter, urls } = await known();
      answerAll(undefined);
      expect(await crawlAfter(0)).toMatchObject({ status: 'failed', failed: 4, kept: 4 });
      expect(urls()).toEqual(PATHS);
      expect(await crawlAfter(3.1)).toMatchObject({ kept: 0 });
      expect(urls()).toEqual([]);
    });

    it('removes the old pages of a website that was built anew at once', async () => {
      const { routes, answerAll, crawl, urls } = await known();
      answerAll(undefined);
      const fresh = ['/new/a', '/new/b', '/new/c'];
      routes['/'] = html('新首页', fresh.map(link).join(''));
      for (const path of fresh) routes[path] = html(`新页面${path}`);
      expect(await crawl()).toMatchObject({ status: 'done', kept: 0 });
      expect(urls()).toEqual(['/', ...fresh]);
    });
  });

  it('stops at the page limit', async () => {
    const { base, requests } = await website(
      Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [
          i ? `/${i}` : '/',
          html(`第${i}页`, link(`/${i + 1}`) + link(`/${i + 2}`)),
        ]),
      ),
    );
    const { crawl, urls } = crawlSetup(base);
    expect(await crawl({ maxPages: 5 })).toMatchObject({ status: 'done', fetched: 5, left: 2 });
    expect(urls()).toHaveLength(5);
    expect(requests.length).toBeLessThanOrEqual(8);
    expect(await crawl()).toMatchObject({ status: 'done', fetched: 32, left: 0 });
  });

  it('reports a site that cannot be read, and refuses a start outside the site', async () => {
    const { base } = await website({ '/': { status: 403 } });
    const { crawl, db, knowledge, site } = crawlSetup(base);
    const job = await crawl();
    expect(job).toMatchObject({ status: 'failed', failed: 1, errors: [{ reason: 'HTTP 403' }] });
    expect(db.prepare('SELECT type, ref FROM events').all()).toEqual([{ type: 'crawl.failed', ref: job.id }]);
    expect(() => knowledge.startCrawl(site, { startUrl: 'http://other.example/' })).toThrow(/allowed/);
    expect(() => knowledge.startCrawl(site, { startUrl: 'file:///etc/passwd' })).toThrow();
  });

  it('frees the website when the end of a crawl cannot be saved', async () => {
    const { base } = await website({ '/': html('首页') });
    const { crawl, knowledge, site, db } = crawlSetup(base);
    db.exec(`CREATE TRIGGER full BEFORE UPDATE ON crawl_jobs WHEN NEW.data NOT LIKE '%"status":"running"%'
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    const first = await crawl();
    expect(first).toMatchObject({ status: 'done', indexed: 1 });
    db.exec('DROP TRIGGER full');
    const second = await crawl();
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ status: 'done', unchanged: 1 });
    await knowledge.close();
    expect(knowledge.jobs(site.id).map(({ status }) => status)).toEqual(['done', 'done']);
  });

  it('marks a crawl that a restart cut off as failed', () => {
    const db = openDb(':memory:');
    const { site } = setup({ db });
    const job = {
      id: 'crawl_1',
      status: 'running',
      startUrl: 'https://a.example/',
      errors: [],
      startedAt: 1,
    };
    db.prepare('INSERT INTO crawl_jobs VALUES (?, ?, ?, 1)').run(job.id, site.id, JSON.stringify(job));
    const { knowledge } = setup({ db });
    expect(knowledge.jobs(site.id)).toMatchObject([{ id: 'crawl_1', status: 'failed' }]);
  });
});

describe('a server that never answers', () => {
  const never: Fetch = () => new Promise(() => {});

  it('does not keep a cancelled crawl alive or block the next one', async () => {
    const { knowledge, site } = crawlSetup('http://127.0.0.1:1', { fetch: never });
    const first = knowledge.startCrawl(site);
    expect(knowledge.startCrawl(site).id).toBe(first.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    knowledge.cancelCrawl(first.id);
    const second = knowledge.startCrawl(site);
    expect(second.id).not.toBe(first.id);
    const status = (id: string) => knowledge.jobs(site.id).find((job) => job.id === id)!;
    await until(() => status(first.id).status === 'cancelled', 'the cancelled job to end');
    expect(status(first.id).finishedAt).not.toBeNull();
    expect(status(second.id).status).toBe('running');
    const started = Date.now();
    await knowledge.close();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('ends a crawl by itself after the deadline', async () => {
    const { crawl } = crawlSetup('http://127.0.0.1:1', { fetch: never, timeoutMs: 20 });
    expect(await crawl()).toMatchObject({ status: 'failed', failed: 1 });
  });

  it('does not hold up learning for other sites', async () => {
    const { base } = await website({ '/': html('首页') });
    const { safeFetch } = await import('../../../src/server/security/ssrf.ts');
    const mixed: Fetch = (url, options) => (url.startsWith(base) ? safeFetch(url, options) : never(url));
    const { knowledge, sites, site } = crawlSetup(base, { fetch: mixed });
    const slow = sites.create({ name: 'slow', baseUrl: 'http://slow.example' });
    knowledge.noteVisit(slow, 'http://slow.example/a');
    knowledge.noteVisit(site, `${base}/`);
    await until(() => knowledge.getPage(site.id, base) !== null, 'the other site');
  });
});

describe('learning from visits', () => {
  const learned = async (routes: Routes, options: Parameters<typeof setup>[0] = {}) => {
    const web = await website(routes);
    const all = crawlSetup(web.base, options);
    const visit = (path: string, site: Site = all.site) => all.knowledge.noteVisit(site, web.base + path);
    /** No request for a while. */
    const settled = async () => {
      for (let before = -1; before !== web.requests.length; ) {
        before = web.requests.length;
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    };
    return { ...web, ...all, visit, settled };
  };

  /** A start page that makes these addresses public. */
  const start = (...paths: string[]) => ({ '/': html('首页', paths.map(link).join('')) });
  const age = (db: ReturnType<typeof setup>['db'], days: number) =>
    db.prepare('UPDATE documents SET updated_at = updated_at - ?').run(days * 86_400_000);

  it('fetches an unknown page once, by itself', async () => {
    const { visit, settled, urls, requests } = await learned({ ...start('/a'), '/a': html('甲') });
    for (let i = 0; i < 20; i++) visit(`/a?utm_source=${i}#x`);
    await settled();
    visit('/a/');
    visit('//a/index.html');
    await settled();
    expect(urls()).toEqual(['/a']);
    expect(requests.sort()).toEqual(['/', '/a', '/robots.txt', '/sitemap.xml']);
  });

  it('learns only addresses that the website itself makes public', async () => {
    const { visit, settled, urls, requests, knowledge, site, base } = await learned({
      ...start('/a', '/go', '/search'),
      '/sitemap.xml': '<urlset><url><loc>/in-sitemap</loc></url></urlset>',
      '/in-sitemap': html('地图'),
      '/a': html('甲', `${link('/behind-a')}<a rel="ugc" href="/search/evil"></a>`),
      '/behind-a': html('乙'),
      '/orders/9f8e7d6c': html('订单，收货人王小明'),
      '/search': html('搜索'),
      '/search/evil': html('您搜索的内容：evil'),
      '/search?q=evil': html('您搜索的内容：evil'),
      '/go': { status: 302, headers: { location: '/orders/9f8e7d6c' } },
    });
    const secret = ['/orders/9f8e7d6c', '/search/evil', '/search?q=evil'];
    for (const path of ['/behind-a', ...secret, '/go', '/in-sitemap', '/a']) visit(path);
    await settled();
    // The search page is public, the address with a query is not.
    expect(urls()).toEqual(['/a', '/in-sitemap', '/search']);
    for (const path of ['/behind-a', ...secret]) visit(path);
    await settled();
    expect(urls()).toEqual(['/a', '/behind-a', '/in-sitemap', '/search']);
    for (const path of secret.slice(1)) expect(requests).not.toContain(path);
    expect(await knowledge.search(site.id, { text: '收货人王小明' })).toEqual([]);
    expect(knowledge.getPage(site.id, `${base}/go`)).toBeNull();
  });

  it('reads the lists of the website at most every ten minutes, and spends nothing on invented addresses', async () => {
    const routes: Routes = { ...start('/new'), '/new': html('新页') };
    const { visit, settled, urls, requests } = await learned(routes);
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 40; i++) visit(`/guess-${round}-${i}`);
      await settled();
    }
    expect(requests.sort()).toEqual(['/', '/robots.txt', '/sitemap.xml']);
    visit('/new');
    await settled();
    expect(urls()).toEqual(['/new']);

    routes['/'] = html('首页', link('/later'));
    routes['/later'] = html('后来的页');
    visit('/later');
    await settled();
    expect(urls()).toEqual(['/new']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    visit('/later');
    await settled();
    expect(urls()).toEqual(['/later', '/new']);
  });

  it('reads few sitemaps per look, and looks less often while nothing changes', async () => {
    const parts = Array.from({ length: 30 }, (_, i) => `/map-${i}.xml`);
    const { visit, settled, requests } = await learned({
      ...start('/a'),
      '/sitemap.xml': `<sitemapindex>${parts.map((p) => `<sitemap><loc>${p}</loc></sitemap>`).join('')}</sitemapindex>`,
      ...Object.fromEntries(parts.map((p) => [p, `<urlset><url><loc>/in${p}</loc></url></urlset>`])),
    });
    const now = Date.now();
    const looksAfter = async (minutes: number) => {
      vi.useFakeTimers({ toFake: ['Date'], now: now + minutes * 60_000 });
      requests.length = 0;
      visit(`/guess-${minutes}`);
      await settled();
      return requests.filter((path) => path.endsWith('.xml')).length;
    };
    expect(await looksAfter(0)).toBe(5);
    expect(await looksAfter(11)).toBe(5);
    expect(await looksAfter(22)).toBe(0);
    expect(await looksAfter(32)).toBe(5);
  });

  it('looks again soon when a list became shorter, because a sitemap may just have failed', async () => {
    const map = '<urlset><url><loc>/late</loc></url></urlset>';
    const { visit, settled, routes, urls } = await learned({
      ...start('/a'),
      '/sitemap.xml': map,
      '/late': html('晚'),
    });
    const now = Date.now();
    const guessAfter = async (minutes: number, path = `/guess-${minutes}`) => {
      vi.useFakeTimers({ toFake: ['Date'], now: now + minutes * 60_000 });
      visit(path);
      await settled();
    };
    for (const minutes of [0, 11]) await guessAfter(minutes);
    routes['/sitemap.xml'] = { status: 503 };
    await guessAfter(32);
    routes['/sitemap.xml'] = map;
    await guessAfter(43, '/late');
    expect(urls()).toContain('/late');
  });

  it('keeps its pages while a website sends every address to a maintenance notice', async () => {
    const { visit, settled, routes, urls, crawl, db } = await learned({
      ...start('/a', '/notice'),
      '/a': html('甲'),
      '/notice': html('维护中', '', '<meta name="robots" content="noindex">'),
    });
    await crawl();
    expect(urls()).toContain('/a');
    age(db, 2);
    routes['/a'] = { status: 302, headers: { location: '/notice' } };
    const now = Date.now();
    for (const hours of [0, 1.1, 8, 16]) {
      vi.useFakeTimers({ toFake: ['Date'], now: now + hours * 60 * 60_000 });
      visit('/a');
      await settled();
    }
    expect(urls()).toContain('/a');
  });

  it.each([
    ['a temporary redirect to the login', { status: 302, headers: { location: '/login' } }],
    ['401', { status: 401 }],
  ])('withdraws a page that answers with %s for days, also across a restart', async (_, reply) => {
    const first = await learned({ ...start('/a'), '/a': html('甲'), '/login': html('登录') });
    await first.crawl();
    age(first.db, 2);
    first.routes['/a'] = reply;
    const now = Date.now();
    const visitAfter = async (days: number, { visit, settled } = first) => {
      vi.useFakeTimers({ toFake: ['Date'], now: now + days * 24 * 60 * 60_000 });
      visit('/a');
      await settled();
    };
    await visitAfter(0);
    await visitAfter(2);
    expect(first.urls()).toContain('/a');
    const again = crawlSetup(first.base, { db: first.db });
    const visit = (path: string) => again.knowledge.noteVisit(again.site, first.base + path);
    await visitAfter(3.1, { ...first, visit });
    expect(first.urls()).not.toContain('/a');
  });

  it('forgets a wrong answer once the page was read again', async () => {
    const { visit, settled, routes, urls, crawl, db } = await learned({ ...start('/a'), '/a': html('甲') });
    await crawl();
    age(db, 2);
    const now = Date.now();
    const visitAfter = async (days: number, reply: Routes[string]) => {
      routes['/a'] = reply;
      vi.useFakeTimers({ toFake: ['Date'], now: now + days * 24 * 60 * 60_000 });
      visit('/a');
      await settled();
    };
    await visitAfter(0, { status: 404 });
    vi.useFakeTimers({ toFake: ['Date'], now: now + 30 * 60_000 });
    routes['/a'] = html('甲');
    await crawl();
    await visitAfter(30, { status: 404 });
    expect(urls()).toContain('/a');
    await visitAfter(30.1, { status: 404 });
    expect(urls()).not.toContain('/a');
  });

  it.each([
    ['closed to search engines', html('甲', '', '<meta name="robots" content="noindex">')],
    ['moved to another address', { status: 301, headers: { location: '/b' } }],
  ])('withdraws a page that was %s, on the second look', async (_, reply) => {
    const { visit, settled, db, routes, crawl, knowledge, site, base } = await learned({
      ...start('/a', '/b'),
      '/a': html('内部折扣'),
      '/b': html('乙'),
    });
    await crawl();
    age(db, 2);
    routes['/a'] = reply;
    const stored = () => db.prepare("SELECT 1 FROM documents WHERE title = '内部折扣'").get() !== undefined;
    const now = Date.now();
    visit('/a');
    await settled();
    expect(stored()).toBe(true);
    vi.useFakeTimers({ toFake: ['Date'], now: now + 61 * 60_000 });
    visit('/a');
    await settled();
    expect(stored()).toBe(false);
    expect(knowledge.getPage(site.id, `${base}/a`)?.title).not.toBe('内部折扣');
  });

  it('is not misled by another spelling of a known address', async () => {
    const { visit, settled, urls, db, requests, crawl } = await learned({
      ...start('/pricing'),
      '/pricing': html('价格'),
    });
    await crawl();
    age(db, 2);
    requests.length = 0;
    for (const path of ['//pricing', '/pricing/index.html', '/pricing/']) visit(path);
    await settled();
    expect(requests).toEqual(['/pricing']);
    expect(urls()).toEqual(['/', '/pricing']);
  });

  it('removes a page only after two 404 answers an hour apart', async () => {
    const { visit, settled, urls, db, routes, crawl } = await learned({ ...start('/a'), '/a': html('甲') });
    await crawl();
    age(db, 2);
    const at = Date.now();
    const visitAt = async (minutes: number) => {
      vi.useFakeTimers({ toFake: ['Date'], now: at + minutes * 60_000 });
      visit('/a');
      await settled();
    };
    const a = routes['/a']!;
    delete routes['/a'];
    await visitAt(0);
    await visitAt(59);
    expect(urls()).toEqual(['/', '/a']);
    routes['/a'] = a;
    await visitAt(61);
    delete routes['/a'];
    age(db, 2);
    // It answered in between, so counting starts again.
    await visitAt(26 * 60);
    expect(urls()).toEqual(['/', '/a']);
    await visitAt(27 * 60 + 1);
    expect(urls()).toEqual(['/']);
  });

  it('reads the original instead of the page that names it, and never overwrites it with other text', async () => {
    const canonical = (path: string) => `<link rel="canonical" href="${path}">`;
    const { visit, settled, urls, knowledge, site, base, db } = await learned({
      ...start('/pricing', '/u/mallory', '/list?page=2', '/list', '/copy'),
      '/pricing': html('价格'),
      '/u/mallory': html('转账给我', '', canonical('/pricing')),
      '/list?page=2': html('列表第二页', '', canonical('/list')),
      '/list': html('列表'),
      '/copy': html('副本', '', canonical('/orders/1')),
      '/orders/1': html('订单'),
    });
    visit('/pricing');
    await settled();
    age(db, 2);
    for (const path of ['/u/mallory', '/list?page=2', '/copy']) visit(path);
    await settled();
    expect(urls()).toEqual(['/copy', '/list', '/pricing']);
    const title = (path: string) => knowledge.getPage(site.id, base + path)?.title;
    expect(title('/pricing')).toBe('价格');
    expect(title('/list?page=2')).toBe('列表');
    expect(title('/copy')).toBe('副本');
  });

  it('leaves out pages that the owner deleted', async () => {
    const { visit, settled, urls, knowledge, site, base, crawl, db } = await learned({
      ...start('/a', '/old'),
      '/a': html('甲'),
      '/old': { status: 301, headers: { location: '/a' } },
    });
    await crawl();
    knowledge.remove(site.id, knowledge.getPage(site.id, `${base}/a`)!.docId);
    visit('/a');
    visit('/old');
    await settled();
    expect(urls()).toEqual(['/']);
    await crawl();
    expect(urls()).toEqual(['/', '/a']);
    expect(db.prepare('SELECT * FROM forgotten_pages').all()).toEqual([]);
  });

  it('remembers failures, and limits how much strangers can make it fetch', async () => {
    const many = Array.from({ length: 100 }, (_, i) => `/p${i}`);
    const { visit, settled, urls, requests } = await learned({
      ...start('/n', '/missing', ...many),
      '/n': html('私有', '', '<meta name=robots content=noindex>'),
    });
    for (let i = 0; i < 3; i++) {
      visit('/missing');
      visit('/n');
      await settled();
    }
    // A missing page is tried with a final slash as well.
    expect(requests.slice(3)).toEqual(['/missing', '/missing/', '/n']);
    for (const path of many) {
      visit(path);
      if (path.endsWith('9')) await settled();
    }
    const pages = new Set(
      requests.map((path) => path.replace(/\/$/, '')).filter((path) => /^.(p\d|n|m)/.test(path)),
    );
    expect(pages.size).toBe(60);
    expect(urls()).toEqual([]);
  });

  it('respects the setting, foreign addresses and other file types', async () => {
    const { visit, settled, requests, knowledge, site, sites } = await learned({ '/a': html('甲') });
    visit('/photo.jpg');
    for (const url of [
      'http://other.example/',
      'http://127.0.0.1:9/',
      'file:///etc/passwd',
      '',
      'x'.repeat(5000),
    ]) {
      knowledge.noteVisit(site, url);
    }
    visit('/a', sites.update(site.id, { settings: { behavior: { autoLearn: false } } }));
    await settled();
    expect(requests).toEqual([]);
  });

  it('never spends model tokens on pages that visitors open', async () => {
    let calls = 0;
    const llm = fakeLlm({
      ready: true,
      async *stream() {
        calls++;
        yield { type: 'text', text: '第一个问题是什么？\n第二个问题是什么？' };
      },
    });
    const body = `<h2>怎么预约</h2><p>${'请提前一天打电话预约座位。'.repeat(20)}</p>`;
    const { visit, settled, knowledge, site, base, crawl } = await learned(
      { '/': html('餐厅', body) },
      { llm },
    );
    visit('/');
    await settled();
    expect(knowledge.getPage(site.id, base)?.suggestions).toEqual(['怎么预约？']);
    expect(calls).toBe(0);
    knowledge.remove(site.id, knowledge.getPage(site.id, base)!.docId);
    await crawl();
    await until(() => calls === 1, 'the model');
  });
});

describe('robots.txt', () => {
  const allows = (rules: string, path: string) =>
    parseRobots(rules, 'Popbell').allows(new URL(`https://a.example${path}`));

  it('lets the longest rule decide', () => {
    const rules = 'User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /*.php$\nDisallow: /*?*print=';
    expect(allows(rules, '/a/x')).toBe(false);
    expect(allows(rules, '/a/b/c')).toBe(true);
    expect(allows(rules, '/x.php')).toBe(false);
    expect(allows(rules, '/x.php5')).toBe(true);
    expect(allows(rules, '/x?a=1&print=1')).toBe(false);
  });

  it('prefers the group that names this crawler, and reads shared groups', () => {
    const rules =
      'User-agent: *\nDisallow: /\n\nUser-agent: Other\nUser-agent: popbell\nDisallow: /x\nCrawl-delay: 2';
    expect(allows(rules, '/y')).toBe(true);
    expect(allows(rules, '/x')).toBe(false);
    expect(parseRobots(rules, 'Popbell').crawlDelay).toBe(2);
    expect(allows('User-agent: *\nDisallow:', '/a')).toBe(true);
  });

  it('ignores comments, white space and lines that say nothing', () => {
    const rules =
      '\ufeffUser-Agent : * # everybody\n  Disallow:\t/a # not this\n: /b\nno rule\nHost: x\n#Disallow: /c';
    expect(['/a', '/b', '/c'].map((path) => allows(rules, path))).toEqual([false, true, true]);
  });

  it.each([
    ['a comment', `${'#'.repeat(300_000)}\u2028x`],
    ['white space', `${' '.repeat(300_000)}x`],
    ['white space before a line separator', `allow:${' '.repeat(300_000)}x\u2028`],
    ['agents that share many rules', 'User-agent: a\n'.repeat(2500) + 'Disallow: /a\n'.repeat(2500)],
  ])('is not slowed down by %s', (_, rules) => {
    const started = performance.now();
    parseRobots(rules, 'Popbell');
    // The first one took minutes.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('is not slowed down by stacked wildcards', () => {
    const started = performance.now();
    allows(`User-agent: *\n${`Disallow: /${'*a'.repeat(200)}b$\n`.repeat(200)}`, `/${'a'.repeat(1500)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
