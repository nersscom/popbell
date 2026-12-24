import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Services } from '../../../src/server/contracts.ts';
import { DEMOS } from '../../../src/server/demo.ts';
import { seedSite } from '../../../src/server/seed.ts';
import trialEn from '../../../src/server/trial/en.json' with { type: 'json' };
import type { Examples, Passage } from '../../../src/server/trial/examples.ts';
import trialZh from '../../../src/server/trial/zh.json' with { type: 'json' };
import { WEBSITE } from '../../../src/server/website.ts';
import type { Evidence } from '../../../src/shared/api.ts';
import { setup as withKnowledge } from '../knowledge/helpers.ts';
import { testConfig } from './helpers.ts';

const publicDir = fileURLToPath(new URL('../../../', import.meta.url));
const ORIGIN = 'http://demo.test';
const PAGES = ['', 'about.html', 'guide.html', 'pricing.html', 'product.html', 'shipping.html'];

function setup() {
  // The real knowledge base, because pages are told apart by the address keys it stores.
  const { db, sites, knowledge } = withKnowledge();
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const config = testConfig({ publicDir, publicUrl: ORIGIN });
  const services = { config, db, sites, knowledge, log } as unknown as Services;
  const seed = async () => {
    for (const site of DEMOS) await seedSite(services, site);
  };
  const urls = (id: string) =>
    db
      .prepare('SELECT url FROM documents WHERE site_id = ? ORDER BY url')
      .all(id)
      .map((row) => (row as { url: string }).url);
  const snapshot = () =>
    ['sites', 'documents', 'faqs'].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  return { db, sites, services, seed, urls, snapshot };
}

describe('demo sites', () => {
  it('seeds the English and the Chinese site with their pages, once', async () => {
    const { sites, seed, urls, snapshot } = setup();
    await seed();
    expect(sites.get('demo-en')?.baseUrl).toBe(`${ORIGIN}/demo/`);
    expect(sites.get('demo')?.baseUrl).toBe(`${ORIGIN}/demo/zh/`);
    expect(urls('demo-en')).toEqual(PAGES.map((page) => `${ORIGIN}/demo/${page}`));
    expect(urls('demo')).toEqual(PAGES.map((page) => `${ORIGIN}/demo/zh/${page}`));

    const before = snapshot();
    await seed();
    expect(snapshot()).toEqual(before);
  });

  it('moves the Chinese site of an earlier release and keeps edited FAQs', async () => {
    const { db, sites, services, seed, urls } = setup();
    const zh = DEMOS.find((site) => site.id === 'demo')!;
    // As it was: the Chinese pages at /demo/, with an English page beside them.
    await seedSite(services, {
      ...zh,
      path: '/demo/',
      settings: { behavior: { pinned: [{ pattern: '/demo/en*', questions: ['Old?'] }] } },
    });
    await services.knowledge.upsert('demo', {
      kind: 'page',
      url: `${ORIGIN}/demo/en.html`,
      title: 'Old English page',
      content: 'Old',
    });
    db.prepare("UPDATE faqs SET answer = 'Edited by the owner' WHERE site_id = 'demo'").run();

    await seed();
    const site = sites.get('demo')!;
    expect(site.baseUrl).toBe(`${ORIGIN}/demo/zh/`);
    expect(urls('demo')).toEqual(PAGES.map((page) => `${ORIGIN}/demo/zh/${page}`));
    expect(site.settings.behavior.pinned).toEqual(zh.settings.behavior!.pinned);
    const answers = db.prepare("SELECT answer FROM faqs WHERE site_id = 'demo'").all();
    expect(answers).toEqual(zh.faqs.map(() => ({ answer: 'Edited by the owner' })));
    const places = db.prepare("SELECT evidence FROM faqs WHERE site_id = 'demo' AND evidence <> '[]'").all();
    expect(places.length).toBeGreaterThan(0);
    const found = places.flatMap(({ evidence }) => JSON.parse(evidence as string) as Evidence[]);
    expect(found.filter(({ url }) => !url!.startsWith(`${ORIGIN}/demo/zh/`))).toEqual([]);
  });
});

it.each([WEBSITE, ...DEMOS])(
  'answers the main questions on $path with the place on the page that says so',
  async (own) => {
    const { db, services } = setup();
    await seedSite(services, own);
    const quoted = own.faqs.filter((faq) => faq.from);
    expect(quoted.length).toBeGreaterThan(0);
    for (const { question, from } of quoted) {
      const { evidence } = db
        .prepare('SELECT evidence FROM faqs WHERE site_id = ? AND question = ?')
        .get(own.id, question) as { evidence: string };
      const [place] = JSON.parse(evidence);
      const page = db.prepare('SELECT content, url FROM documents WHERE id = ?').get(place.docId) as {
        content: string;
        url: string;
      };
      expect(page.url).toBe(place.url);
      // Quote and heading as the visitor sees them. Whoever rewrites the page has to rewrite the answer.
      expect(page.content).toContain(from!.quote);
      expect(page.content).toContain(`# ${from!.heading}`);
    }
  },
);

/** Every passage of a demo page that the sample month of the trial console shows. */
function passages(examples: Examples): Passage[] {
  return [
    ...examples.faqs.flatMap((faq) => faq.evidence),
    ...examples.open.flatMap((item) => item.options.flatMap((option) => option.evidence)),
    ...examples.talks.flatMap((turn) => turn.sources),
    ...examples.leads.flatMap((turn) => turn.sources),
  ];
}

it.each([
  ['demo-en', trialEn as Examples],
  ['demo', trialZh as Examples],
])('keeps on the pages of %s every passage that the sample month quotes', async (id, examples) => {
  const { db, services } = setup();
  const own = DEMOS.find((site) => site.id === id)!;
  await seedSite(services, own);
  const pages = db.prepare('SELECT url, content FROM documents WHERE site_id = ?').all(id) as {
    url: string;
    content: string;
  }[];
  const contentOf = (file: string) =>
    pages.find((page) => (new URL(page.url).pathname.split('/').pop() || 'index.html') === file)?.content;
  const missing: string[] = [];
  for (const { page, heading, quote } of passages(examples)) {
    const content = contentOf(page);
    // The source link of an answer marks the quote on the page, so the page has to say it word for word.
    // A quote of several lines is several sentences of the same page.
    for (const line of quote.split('\n')) {
      if (!content?.includes(line)) missing.push(`${page}: ${line}`);
    }
    const last = heading?.split(' › ').pop();
    if (last && !content?.includes(`# ${last}`)) missing.push(`${page}: # ${last}`);
  }
  expect([...new Set(missing)]).toEqual([]);
});
