/** What an AI agent sends to maintain the material: chosen pages, documents with a link, a filtered list of answers. */
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import { createServices } from '../../../src/server/services.ts';
import type {
  AdminDocumentDetail,
  AdminFaq,
  AdminSite,
  ApiError,
  CrawlJob,
  Page,
} from '../../../src/shared/api.ts';
import { silent } from '../knowledge/helpers.ts';
import { Client } from './client.ts';
import { testConfig } from './helpers.ts';

const PASSWORD = 'correct horse battery';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function start() {
  const db = openDb(':memory:');
  const services = createServices(testConfig({ adminPassword: PASSWORD }), silent, db);
  const app = createApp(services, createAdminAuth(db, services.config));
  const owner = await new Client(app).signIn('login', { password: PASSWORD });
  const site = services.sites.create({
    name: 'Gulu Roast',
    baseUrl: 'https://gulu.example',
    allowedOrigins: ['https://gulu.example', 'https://shop.gulu.example'],
  });
  cleanups.push(async () => {
    await Promise.all([services.chat.close(), services.live.close(), services.prep.close()]);
    await services.knowledge.close();
    db.close();
  });
  const refused = async (method: string, path: string, body: unknown) => {
    const res = await owner.send(method, path, body);
    expect(res.status).toBe(400);
    return ((await res.json()) as ApiError).error.message;
  };
  const stored = () => services.sites.get(site.id)!.settings.behavior.reading;
  return { ...services, db, owner, site, refused, stored };
}

describe('documents that link to a page', () => {
  it('take an address of the website or an allowed origin, and nothing else', async () => {
    const s = await start();
    const path = `sites/${s.site.id}/documents`;
    for (const url of ['https://other.example/a', 'ftp://gulu.example/a', 'javascript:alert(1)', 7]) {
      expect(await s.refused('POST', path, { title: 'A', content: 'B', url })).toContain('url must be');
    }
    expect((await s.owner.ok<Page<unknown>>('GET', path)).total).toBe(0);

    const url = 'https://shop.gulu.example/pricing';
    const doc = await s.owner.ok<AdminDocumentDetail>('POST', path, { title: 'A', content: 'B', url });
    expect(doc.url).toBe(url);
    // Sent again with another address: the same document, linked elsewhere.
    const moved = await s.owner.ok<AdminDocumentDetail>('POST', path, {
      title: 'A',
      content: 'B',
      url: 'https://gulu.example/price',
    });
    expect(moved).toMatchObject({ id: doc.id, url: 'https://gulu.example/price' });
  });

  it('keep the link through edits and uploads until it is taken away', async () => {
    const s = await start();
    const form = (text: string, url?: string) => {
      const data = new FormData();
      data.set('file', new File([text], 'price, 2026.md'));
      if (url) data.set('url', url);
      return data;
    };
    const url = 'https://gulu.example/pricing';
    const path = `sites/${s.site.id}/files`;
    const doc = await s.owner.ok<AdminDocumentDetail>('POST', path, form('# Price\n\n10 euros.', url));
    expect(doc.url).toBe(url);
    const again = await s.owner.ok<AdminDocumentDetail>('POST', path, form('# Price\n\n12 euros.'));
    expect(again).toMatchObject({ id: doc.id, url });
    const edit = (body: object) => s.owner.ok<AdminDocumentDetail>('PATCH', `documents/${doc.id}`, body);
    expect((await edit({ title: 'Prices' })).url).toBe(url);
    expect((await edit({ url: null })).url).toBeNull();
    expect((await edit({ url })).url).toBe(url);
  });

  it('give the link to the answers that already quote them, and refuse it for pages', async () => {
    const s = await start();
    const doc = await s.owner.ok<AdminDocumentDetail>('POST', `sites/${s.site.id}/documents`, {
      title: 'Returns',
      content: 'Returns within 14 days.',
    });
    const evidence = (docId: string) => ({ docId, title: 't', url: null, heading: null, quote: 'q' });
    const faq = await s.owner.ok<AdminFaq>('POST', `sites/${s.site.id}/faqs`, { question: 'Q', answer: 'A' });
    s.db
      .prepare('UPDATE faqs SET evidence = ? WHERE id = ?')
      .run(JSON.stringify([evidence('other'), evidence(doc.id)]), faq.id);
    const url = 'https://gulu.example/returns';
    await s.owner.ok('PATCH', `documents/${doc.id}`, { url });
    const [after] = await s.owner.ok<AdminFaq[]>('GET', `sites/${s.site.id}/faqs`);
    expect(after!.evidence).toEqual([evidence('other'), { ...evidence(doc.id), url }]);

    const page = await s.knowledge.upsert(s.site.id, {
      kind: 'page',
      title: 'P',
      url: 'https://gulu.example/p',
      content: 'P',
    });
    await s.refused('PATCH', `documents/${page.id}`, { url });
  });
});

describe('the choice of pages of a crawl', () => {
  // Port 9 on this machine: the crawl ends at once, the request is what counts here.
  it('is checked, stored with the website and replaced as a whole', async () => {
    const s = await start();
    const path = `sites/${s.site.id}/crawl`;
    const many = Array.from({ length: 201 }, (_, i) => `https://gulu.example/${i}`);
    for (const body of [
      { include: ['zh'] },
      { include: '/zh/' },
      { urls: ['https://other.example/a'] },
      { urls: many },
      { urls: ['https://gulu.example/a'], include: ['/a'] },
    ]) {
      await s.refused('POST', path, body);
    }
    expect(s.stored()).toEqual({ include: [], exclude: [], urls: [] });

    const crawl = async (body: object) => {
      const job = await s.owner.ok<CrawlJob>('POST', path, body);
      await s.owner.ok('POST', `crawls/${job.id}/cancel`, {});
      while (s.knowledge.jobs(s.site.id)[0]!.status === 'running')
        await new Promise((r) => setTimeout(r, 10));
      return job;
    };
    await crawl({ include: ['/zh-cn/'], exclude: ['/zh-cn/blog'] });
    expect(s.stored()).toEqual({ include: ['/zh-cn/'], exclude: ['/zh-cn/blog'], urls: [] });
    await crawl({});
    expect(s.stored().include).toEqual(['/zh-cn/']);
    const job = await crawl({ urls: ['https://gulu.example/pricing'] });
    expect(job.startUrl).toBe('https://gulu.example/pricing');
    expect(s.stored()).toEqual({ include: [], exclude: [], urls: ['https://gulu.example/pricing'] });
    await crawl({ urls: [] });
    expect(s.stored()).toEqual({ include: [], exclude: [], urls: [] });
    const settings = await s.owner.ok<AdminSite>('GET', `sites/${s.site.id}`);
    expect(settings.settings.behavior.reading).toEqual(s.stored());
  });
});

describe('the list of answers', () => {
  it('is whole without parameters and filtered and in pages with them', async () => {
    const s = await start();
    const path = `sites/${s.site.id}/faqs`;
    const add = (question: string, answer: string, over: object = {}) =>
      s.owner.ok<AdminFaq>('POST', path, { question, answer, ...over });
    const a = await add('Shipping?', 'Two days.', { variants: ['delivery time'] });
    const b = await add('Returns?', '14 days, 100% refund.', { enabled: false });
    const c = await add('Price?', 'Ten euros.');
    s.db.prepare("UPDATE faqs SET origin = 'ai' WHERE id = ?").run(c.id);
    for (const [i, faq] of [a, b, c].entries()) {
      s.db.prepare('UPDATE faqs SET updated_at = ? WHERE id = ?').run(1000 * (i + 1), faq.id);
    }
    const ids = async (query: string) => {
      const page = await s.owner.ok<Page<AdminFaq>>('GET', `${path}?${query}`);
      return [page.items.map(({ id }) => id), page.total];
    };
    expect(await s.owner.ok<AdminFaq[]>('GET', path)).toHaveLength(3);
    expect(await ids('q=delivery')).toEqual([[a.id], 1]);
    expect(await ids(`q=${encodeURIComponent('100%')}`)).toEqual([[b.id], 1]);
    expect(await ids('q=%25%25')).toEqual([[], 0]);
    expect(await ids('origin=ai')).toEqual([[c.id], 1]);
    expect(await ids('enabled=false')).toEqual([[b.id], 1]);
    expect(await ids('updatedAfter=1000&enabled=true')).toEqual([[c.id], 1]);
    expect(await ids('limit=1&offset=1')).toEqual([[b.id], 3]);
    for (const query of ['origin=x', 'enabled=1', 'updatedAfter=yesterday']) {
      expect((await s.owner.send('GET', `${path}?${query}`)).status).toBe(400);
    }
  });
});
