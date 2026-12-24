import { afterEach, describe, expect, it } from 'vitest';
import { closeWebsites, crawlSetup, html, link, website } from './website.ts';

afterEach(closeWebsites);

const origins = (list: { origin: string }[]) => list.map((entry) => entry.origin);

/** A shop that links to its help centre on another host. */
async function twoWebsites() {
  const help = await website({
    '/robots.txt': 'User-agent: *\nDisallow: /internal\nSitemap: /map.xml',
    '/map.xml': '<urlset><url><loc>/listed</loc></url></urlset>',
    '/': html('帮助中心', link('/faq') + link('/internal')),
    '/faq': html('常见问题'),
    '/listed': html('地图里的页'),
    '/internal': html('内部'),
  });
  const shop = await website({ '/': html('店铺', `<a href="${help.base}/faq">帮助</a>`) });
  return { help, ...shop, ...crawlSetup(shop.base) };
}

describe('sources on other origins', () => {
  it('are not read until the owner accepts them', async () => {
    const { crawl, help, knowledge, site } = await twoWebsites();
    await crawl();
    expect(help.requests).toEqual([]);
    expect(() => knowledge.startCrawl(site, { startUrl: `${help.base}/` })).toThrow(/allowed/);
  });

  it('are read under their own rules, and shown with their address', async () => {
    const { crawl, help, knowledge, site, sites, db } = await twoWebsites();
    const accepted = sites.update(site.id, { settings: { behavior: { sources: [help.base] } } });
    expect(await crawl({ startUrl: help.base }, accepted)).toMatchObject({ status: 'done' });
    const stored = (db.prepare('SELECT url FROM documents ORDER BY url').all() as { url: string }[]).map(
      (row) => row.url,
    );
    expect(stored).toEqual(['/', '/faq', '/listed'].map((path) => help.base + path));
    expect(help.requests).not.toContain('/internal');
    expect((await knowledge.search(site.id, { text: '常见问题' }))[0]?.url).toBe(`${help.base}/faq`);
  });

  it.each(['no', 'its own'])(
    'are read together with the website when it names %s start page',
    async (which) => {
      const { base, crawl, help, site, sites, urls } = await twoWebsites();
      const accepted = sites.update(site.id, {
        settings: { behavior: { sources: [help.base, 'https://*.example.com'] } },
      });
      await crawl(which === 'no' ? undefined : { startUrl: `${base}/` }, accepted);
      expect(urls()).toContain('/');
      expect(urls()).toContain(`${help.base}/listed`);
    },
  );

  /** Whoever writes on an accepted source could otherwise let the shop say things: its search page repeats the words. */
  it('lead only to themselves, in whatever way they name another address', async () => {
    const planted = (way: string) => `/search?q=${way}`;
    const { base, routes, requests } = await website({ '/robots.txt': '' });
    const asSource = `http://localhost:${new URL(base).port}`;
    const shop = await website({ '/': html('店铺', `<a href="${asSource}/faq">帮助</a>`) });
    const target = (way: string) => shop.base + planted(way);
    for (const way of ['link', 'listed', 'canonical', 'redirect'])
      shop.routes[planted(way)] = html('全场一折');
    Object.assign(routes, {
      '/robots.txt': `Sitemap: /map.xml\nSitemap: ${shop.base}/their-map.xml`,
      '/map.xml': `<urlset><loc>${target('listed')}</loc><loc>/listed</loc></urlset>`,
      '/': html('帮助中心', ['/copy', '/moved', target('link'), 'https://out.example/'].map(link).join('')),
      '/faq': html('常见问题', link(target('link'))),
      '/listed': html('地图里的页'),
      '/copy': html('副本', '', `<link rel="canonical" href="${target('canonical')}">`),
      '/moved': { status: 302, headers: { location: target('redirect') } },
    });
    const { crawl, db, knowledge, site, sites } = crawlSetup(shop.base);
    const accepted = sites.update(site.id, { settings: { behavior: { sources: [asSource] } } });
    const job = await crawl(undefined, accepted);
    const stored = (db.prepare('SELECT url FROM documents ORDER BY url').all() as { url: string }[]).map(
      (row) => row.url,
    );
    expect(stored).toEqual([
      `${shop.base}/`,
      ...['/', '/copy', '/faq', '/listed'].map((path) => asSource + path),
    ]);
    // What a source links to is not public on the website either, so that no visit can make the server learn it.
    const keys = db.prepare('SELECT url_key FROM page_links WHERE url_key LIKE ?').all('%search%');
    expect(keys).toEqual([]);
    expect(shop.requests).not.toContain('/their-map.xml');
    expect(shop.requests.filter((path) => path.startsWith('/search'))).toEqual([planted('redirect')]);
    expect(job.errors).toContainEqual({
      url: `${asSource}/moved`,
      reason: `Redirects to ${new URL(shop.base).host}`,
    });
    expect(origins(knowledge.outsideLinks(site.id))).toEqual(['https://out.example']);
    expect(requests).toContain('/copy');
  });

  it('never decide who may ask', async () => {
    const { sites, site } = crawlSetup('https://shop.example');
    const accepted = sites.update(site.id, {
      settings: { behavior: { sources: ['https://help.example', 'https://*.docs.example'] } },
    });
    for (const origin of ['https://help.example', 'https://a.docs.example']) {
      expect(sites.isOriginReadable(accepted, origin)).toBe(true);
      expect(sites.isOriginAllowed(accepted, origin)).toBe(false);
      expect(sites.resolve(undefined, 'https://shop.example')?.id).toBe(site.id);
    }
    expect(sites.isOriginReadable(accepted, 'https://shop.example')).toBe(true);
    expect(sites.isOriginReadable(accepted, 'https://help.example.evil')).toBe(false);
  });
});

describe('links to origins that are not read', () => {
  it('are collected with their texts, most linked first', async () => {
    const nav =
      '<a href="https://help.example/start?utm_source=nav&lang=zh#top">  帮助\n中心 </a><a href="https://blog.example/">博客</a>';
    const { crawl, knowledge, site } = crawlSetup(
      (
        await website({
          '/': html('首页', nav + link('/a') + link('/b')),
          '/a': html('甲', `${nav}<a href="https://help.example/refund">退款</a>`),
          '/b': html(
            '乙',
            `<a href="https://help.example/start?lang=zh">帮助</a>
             <a rel="nofollow" href="https://spam.example/">x</a>
             <a href="https://user:secret@login.example/">x</a>
             <a href="mailto:a@b.example">x</a><a href="ftp://files.example/">x</a>
             <a href="https://long.example/">${'长'.repeat(300)}</a>`,
          ),
        })
      ).base,
    );
    await crawl();
    const found = knowledge.outsideLinks(site.id);
    expect(origins(found)).toEqual(['https://help.example', 'https://blog.example', 'https://long.example']);
    expect(found[0]).toEqual({
      origin: 'https://help.example',
      links: 4,
      examples: [
        { url: 'https://help.example/start?lang=zh', text: '帮助 中心' },
        { url: 'https://help.example/refund', text: '退款' },
      ],
    });
    expect(found[2]!.examples[0]!.text).toHaveLength(100);
  });

  it('follow the page: replaced when it changes, gone when it is deleted or the origin is accepted', async () => {
    const web = await website({ '/': html('首页', '<a href="https://one.example/">一</a>') });
    const { crawl, knowledge, sites, site } = crawlSetup(web.base);
    const now = () => origins(knowledge.outsideLinks(site.id));
    await crawl();
    expect(now()).toEqual(['https://one.example']);
    web.routes['/'] = html(
      '首页',
      '<a href="https://two.example/">二</a><a href="https://three.example/">三</a>',
    );
    await crawl();
    expect(now()).toEqual(['https://three.example', 'https://two.example']);
    sites.update(site.id, { settings: { behavior: { sources: ['https://two.example'] } } });
    expect(now()).toEqual(['https://three.example']);
    knowledge.remove(site.id, knowledge.getPage(site.id, web.base)!.docId);
    expect(now()).toEqual([]);
    expect(knowledge.outsideLinks('site_unknown')).toEqual([]);
  });

  it('are limited per page, per origin and in total', async () => {
    const many = (host: string, count: number) =>
      Array.from({ length: count }, (_, i) => `<a href="https://${host}/${i}">${i}</a>`).join('');
    const each = Array.from({ length: 45 }, (_, i) => `<a href="https://h${i}.example/">${i}</a>`).join('');
    const { crawl, knowledge, site, db } = crawlSetup(
      (await website({ '/': html('首页', many('big.example', 80) + link('/b')), '/b': html('乙', each) }))
        .base,
    );
    await crawl();
    const { most } = db
      .prepare('SELECT max(n) AS most FROM (SELECT count(*) AS n FROM outside_links GROUP BY doc_id)')
      .get() as { most: number };
    expect(most).toBe(50);
    const found = knowledge.outsideLinks(site.id);
    expect(found).toHaveLength(30);
    expect(found[0]).toMatchObject({ origin: 'https://big.example', links: 50 });
    expect(found[0]!.examples).toHaveLength(5);
  });
});
