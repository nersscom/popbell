import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Services } from '../../../src/server/contracts.ts';
import { DEMOS } from '../../../src/server/demo.ts';
import { insertFaq } from '../../../src/server/routes/admin-faqs.ts';
import { type OwnSite, seedSite } from '../../../src/server/seed.ts';
import type { Evidence } from '../../../src/shared/api.ts';
import { setup as withKnowledge } from '../knowledge/helpers.ts';
import { testConfig } from './helpers.ts';

const publicDir = fileURLToPath(new URL('../../../', import.meta.url));
const DEMO = DEMOS.find(({ id }) => id === 'demo-en')!;
const [first, second] = DEMO.faqs.filter(({ from }) => from) as [Faq, Faq];
type Faq = OwnSite['faqs'][number];
const NEW: Faq = { question: 'Is there a G3?', variants: ['G3'], answer: 'Not yet.' };

let world: ReturnType<typeof setup>;
beforeEach(() => {
  world = setup();
});

function setup() {
  const { db, sites, knowledge } = withKnowledge();
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const config = testConfig({ publicDir, publicUrl: 'http://demo.test' });
  const services = { config, db, sites, knowledge, log } as unknown as Services;
  return {
    db,
    sites,
    /** Starts a release that brings these answers and settings. */
    start: (over: Partial<OwnSite> = {}) => seedSite(services, { ...DEMO, faqs: [first, second], ...over }),
    faqs: () =>
      db
        .prepare("SELECT question, answer, enabled FROM faqs WHERE site_id = 'demo-en' ORDER BY rowid")
        .all() as { question: string; answer: string; enabled: number }[],
    faq: (question: string) =>
      db.prepare("SELECT * FROM faqs WHERE site_id = 'demo-en' AND question = ?").get(question) as
        | { id: string; answer: string; variants: string; evidence: string; hits: number }
        | undefined,
    version: () => sites.get('demo-en')!.kbVersion,
    behavior: () => sites.get('demo-en')!.settings.behavior,
    /** As a release up to 0.7.1 leaves the database. */
    forget: () => db.prepare("DELETE FROM kv WHERE key LIKE 'shipped.%'").run(),
    /** What the console does when somebody changes an answer. */
    edit: (question: string, change: string) =>
      db
        .prepare(`UPDATE faqs SET ${change}, updated_at = updated_at + 60000 WHERE question = ?`)
        .run(question),
  };
}
const questions = () => world.faqs().map(({ question }) => question);

describe.each([
  ['from a release that kept a record', false],
  ['from a release that kept none', true],
])('an update %s', (_, isOld) => {
  const release = async (over: Partial<OwnSite> = {}) => {
    if (isOld) {
      // The first release with a record brings the same answers as the ones before it.
      world.forget();
      await world.start();
    }
    await world.start(over);
  };

  it('replaces answers that nobody has changed, and keeps how often they were used', async () => {
    await world.start();
    const { id } = world.faq(first.question)!;
    world.db.prepare('UPDATE faqs SET hits = 7 WHERE id = ?').run(id);
    const before = world.version();
    await release({ faqs: [{ ...first, answer: 'Shorter.', variants: ['Another way'] }, second] });
    expect(world.faq(first.question)).toMatchObject({
      id,
      answer: 'Shorter.',
      variants: '["Another way"]',
      hits: 7,
    });
    expect(world.faq(second.question)!.answer).toBe(second.answer);
    // Answers from the cache may rest on the old one.
    expect(world.version()).toBeGreaterThan(before);
  });

  it('adds new answers and removes those that are gone', async () => {
    await world.start();
    await release({ faqs: [second, NEW] });
    expect(questions()).toEqual([second.question, NEW.question]);
  });

  it('keeps what the owner has changed, switched off or deleted', async () => {
    await world.start();
    world.edit(first.question, "answer = 'Mine'");
    world.edit(second.question, 'enabled = 0');
    const changed = [first, second].map((faq) => ({ ...faq, answer: 'From the new release' }));
    await release({ faqs: changed });
    await world.start({ faqs: changed });
    expect(world.faqs()).toEqual([
      { question: first.question, answer: 'Mine', enabled: 1 },
      { question: second.question, answer: second.answer, enabled: 0 },
    ]);

    world.db.prepare('DELETE FROM faqs WHERE question = ?').run(first.question);
    await release({ faqs: changed });
    expect(questions()).toEqual([second.question]);
    // Not even when the program no longer brings them.
    await release({ faqs: [] });
    expect(questions()).toEqual([second.question]);
  });

  it('takes over new settings, but not in the place of the owner’s', async () => {
    const settings = structuredClone(DEMO.settings);
    await world.start();
    world.sites.update('demo-en', { settings: { behavior: { starters: ['Mine?'] } } });
    settings.behavior!.starters = ['New?'];
    settings.behavior!.pinned = [{ pattern: '/demo/new', questions: ['New?'] }];
    await release({ settings });
    expect(world.behavior().starters).toEqual(['Mine?']);
    expect(world.behavior().pinned).toEqual(settings.behavior!.pinned);
    expect(world.behavior().instructions).toBe(DEMO.settings.behavior!.instructions);
  });
});

it('does not answer a question a second time that the owner has answered', async () => {
  await world.start();
  insertFaq(world.db, 'demo-en', { ...NEW, answer: 'Mine' });
  for (let i = 0; i < 2; i++) await world.start({ faqs: [first, second, NEW] });
  await world.start({ faqs: [first, second, { ...NEW, answer: 'Later' }] });
  expect(world.faqs().filter(({ question }) => question === NEW.question)).toHaveLength(1);
  expect(world.faq(NEW.question)!.answer).toBe('Mine');
});

it('looks up the passage again when it is another one, or was never stored', async () => {
  const place = () => (JSON.parse(world.faq(first.question)!.evidence) as Evidence[])[0];
  await world.start();
  expect(place()).toMatchObject({ quote: first.from!.quote });
  await world.start({ faqs: [{ ...first, from: second.from! }, second] });
  expect(place()).toMatchObject({ quote: second.from!.quote, heading: second.from!.heading });

  world.db.prepare("UPDATE faqs SET evidence = '[]'").run();
  await world.start({ faqs: [{ ...first, from: second.from! }, second] });
  expect(place()).toMatchObject({ quote: second.from!.quote });

  await world.start({ faqs: [{ ...first, from: undefined }, second] });
  expect(place()).toBeUndefined();
});

it('changes nothing when the same release starts again', async () => {
  await world.start();
  const all = () => ['sites', 'faqs', 'kv'].map((table) => world.db.prepare(`SELECT * FROM ${table}`).all());
  const before = all();
  await world.start();
  expect(all()).toEqual(before);
});
