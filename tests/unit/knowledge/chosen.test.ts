/** The owner's choice of pages: `behavior.reading`. */
import { afterEach, describe, expect, it } from 'vitest';
import type { SiteSettings } from '../../../src/shared/api.ts';
import { until } from './helpers.ts';
import { closeWebsites, crawlSetup, html, link, type Routes, website } from './website.ts';

afterEach(closeWebsites);

const map = (...paths: string[]) => ({
  headers: { 'content-type': 'application/xml' },
  body: `<urlset>${paths.map((path) => `<url><loc>${path}</loc></url>`).join('')}</urlset>`,
});

const routes = (): Routes => ({
  '/': html('Home', ['/zh/', '/en/', '/zh/pricing'].map(link).join('')),
  '/sitemap.xml': map('/en/pricing', '/zh/blog/old', '/zh/docs/start'),
  '/zh/': html('首页'),
  '/zh/pricing': html('价格'),
  '/zh/blog/old': html('旧文'),
  '/zh/docs/start': html('开始', link('/en/guide')),
  '/en/': html('English'),
  '/en/pricing': html('Price'),
  '/en/guide': html('Guide'),
});

async function start(extra: Routes = {}) {
  const web = await website({ ...routes(), ...extra });
  const all = crawlSetup(web.base);
  const choose = (reading: Partial<SiteSettings['behavior']['reading']>) =>
    all.sites.update(all.site.id, { settings: { behavior: { reading } } });
  return { ...web, ...all, choose };
}

describe('reading chosen pages', () => {
  it('stores only what include takes in and exclude leaves, and looks for links on the start page', async () => {
    const s = await start();
    const site = s.choose({ include: ['/zh/'], exclude: ['/zh/blog'] });
    expect(await s.crawl({}, site)).toMatchObject({ status: 'done', failed: 0, indexed: 3 });
    expect(s.urls()).toEqual(['/zh', '/zh/docs/start', '/zh/pricing'].map((p) => expect.stringContaining(p)));
    expect(s.requests).toContain('/');
    for (const path of ['/en/', '/en/pricing', '/en/guide', '/zh/blog/old']) {
      expect(s.requests).not.toContain(path);
    }
  });

  it('takes patterns with a star', async () => {
    const s = await start();
    await s.crawl({}, s.choose({ include: ['/*/pricing'] }));
    expect(s.urls()).toEqual(['/en/pricing', '/zh/pricing']);
  });

  it('neither removes nor reads again what was stored outside the choice', async () => {
    const s = await start();
    await s.crawl();
    const all = s.urls();
    delete s.routes['/en/pricing'];
    s.routes['/en/'] = html('Changed');
    s.requests.length = 0;
    expect(await s.crawl({}, s.choose({ include: ['/zh/'] }))).toMatchObject({ failed: 0, indexed: 0 });
    expect(s.urls()).toEqual(all);
    expect(s.requests.filter((path) => path.startsWith('/en'))).toEqual([]);
  });

  it('does not store where a chosen address leads when that is outside', async () => {
    const s = await start({ '/zh/away': { status: 301, headers: { location: '/en/' } } });
    s.routes['/sitemap.xml'] = map('/zh/away');
    await s.crawl({}, s.choose({ include: ['/zh/'] }));
    expect(s.urls()).not.toContain('/en/');
  });

  it('reads single pages alone, without sitemap or links', async () => {
    const s = await start();
    const site = s.choose({ urls: [`${s.base}/zh/docs/start`, `${s.base}/en/pricing`] });
    expect(await s.crawl({}, site)).toMatchObject({ status: 'done', indexed: 2, fetched: 2, failed: 0 });
    expect(s.urls()).toEqual(['/en/pricing', '/zh/docs/start']);
    expect(s.requests).not.toContain('/sitemap.xml');
    expect(s.requests).not.toContain('/en/guide');
  });

  it('keeps a single page under the address that it leads to', async () => {
    const s = await start({ '/short': { status: 301, headers: { location: '/en/guide' } } });
    await s.crawl({}, s.choose({ urls: [`${s.base}/short`] }));
    expect(s.urls()).toEqual(['/en/guide']);
  });

  it('keeps robots rules for single pages', async () => {
    const s = await start({ '/robots.txt': 'User-agent: *\nDisallow: /zh/\n' });
    await s.crawl({}, s.choose({ urls: [`${s.base}/zh/pricing`] }));
    expect(s.urls()).toEqual([]);
    expect(s.requests).not.toContain('/zh/pricing');
  });

  it('holds for pages learned from visits', async () => {
    const s = await start();
    const site = s.choose({ include: ['/zh/'] });
    s.knowledge.noteVisit(site, `${s.base}/en/`);
    s.knowledge.noteVisit(site, `${s.base}/zh/pricing`);
    await until(() => s.knowledge.getPage(site.id, `${s.base}/zh/pricing`) !== null, 'the chosen page');
    expect(s.urls()).toEqual(['/zh/pricing']);
    expect(s.requests).not.toContain('/en/');
  });

  it('leaves a typed document with the same address as it is', async () => {
    const s = await start();
    const url = `${s.base}/zh/pricing`;
    const { id } = await s.knowledge.upsert(s.site.id, {
      kind: 'text',
      title: '补充',
      content: '年付打八折。',
    });
    s.knowledge.setUrl(s.site.id, id, url);
    await s.crawl();
    await s.crawl();
    const rows = s.db.prepare('SELECT kind, content FROM documents WHERE url = ? ORDER BY kind').all(url);
    expect(rows).toEqual([
      expect.objectContaining({ kind: 'page', content: expect.stringContaining('价格的正文内容') }),
      { kind: 'text', content: '年付打八折。' },
    ]);
  });
});
