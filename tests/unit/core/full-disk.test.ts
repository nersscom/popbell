import { describe, expect, it } from 'vitest';
import type { Llm } from '../../../src/server/contracts.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import { createUsage } from '../../../src/server/usage.ts';
import { createWorld, hit, manual, says } from '../chat/fakes.ts';
import { greyPng } from '../knowledge/fixtures/images.ts';
import { fakeLlm, setup, until } from '../knowledge/helpers.ts';
import { createLiveWorld } from '../live/world.ts';

/** No page more than now. Returns a function that makes room again. */
function fill(db: Db): () => void {
  const { page_count } = db.prepare('PRAGMA page_count').get() as { page_count: number };
  db.exec(`PRAGMA max_page_count = ${page_count}`);
  return () => db.exec('PRAGMA max_page_count = 1000000');
}
/** SQLite reports this like a full disk, also for the smallest write. */
const block = (db: Db) => db.exec('PRAGMA query_only = 1');
const unblock = (db: Db) => db.exec('PRAGMA query_only = 0');

describe('an answer that finishes while the disk is full', () => {
  const long = `可以退款。${'七天之内都可以。'.repeat(5000)}`;
  const stored = (db: Db, id: string) =>
    ({ ...db.prepare('SELECT status, text FROM messages WHERE id = ?').get(id) }) as {
      status: string;
      text: string;
    };

  it('is shown whole, can be opened again, and is stored as soon as there is room', async () => {
    const world = createWorld();
    const { db } = world;
    world.knowledge.hits = [hit({ text: '七天之内都可以退款。' })];
    const model = manual();
    world.llm.script = model.script;
    const id = world.ask('怎么退款');
    const watched = world.watch(id);
    const makeRoom = fill(db);
    model.write(long);
    model.end();
    const last = (await watched).at(-1)!;
    expect(last).toMatchObject({ type: 'done', message: { status: 'done' } });
    expect(stored(db, id).status).toBe('streaming');
    const [snapshot, end] = await world.watch(id, true);
    expect(snapshot).toMatchObject({ type: 'snapshot', message: { status: 'done' } });
    expect(end?.type).toBe('done');
    makeRoom();
    await until(() => stored(db, id).status === 'done', 'the answer to be stored');
    expect(stored(db, id).text).toContain(long);
    expect(await world.watch(id, true)).toMatchObject([{ message: { status: 'done' } }, { type: 'done' }]);
    await world.chat.close();
  });

  it('is stored at the latest when the server stops', async () => {
    const world = createWorld();
    world.llm.script = says('好的。');
    const id = world.ask('怎么退款');
    block(world.db);
    await world.watch(id);
    unblock(world.db);
    await world.chat.close();
    expect(stored(world.db, id).status).toBe('done');
  });

  it('counts as broken when it can never be stored', async () => {
    const world = createWorld();
    const { db } = world;
    db.exec(`CREATE TRIGGER never BEFORE UPDATE ON messages WHEN new.status = 'done'
      BEGIN SELECT RAISE(ABORT, 'broken'); END`);
    const { last } = await world.answer('怎么退款');
    expect(last.type).toBe('error');
    expect(db.prepare("SELECT status FROM messages WHERE role = 'assistant'").all()).toEqual([
      { status: 'error' },
    ]);
  });
});

it('counts later what could not be counted at once', () => {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO sites (id, name, base_url, allowed_origins, settings, created_at)
    VALUES ('s', 's', 'https://s.example', '[]', '{}', 0)`);
  const usage = createUsage(db);
  usage.add('s', { questions: 1 });
  block(db);
  usage.add('s', { questions: 1, tokens: 70 });
  usage.add('s', { tokens: 30 });
  unblock(db);
  expect(usage.today('s')).toEqual({ questions: 2, tokens: 100, prepTokens: 0 });
  usage.add('s', { questions: 1 });
  expect(usage.today('s')).toEqual({ questions: 3, tokens: 100, prepTokens: 0 });
});

it('stores the end of a crawl as soon as there is room', async () => {
  const db = openDb(':memory:');
  const { knowledge, site } = setup({
    db,
    fetch: async (url) => {
      block(db);
      return { status: 404, url: String(url), headers: new Headers(), body: new Uint8Array() } as never;
    },
  });
  knowledge.startCrawl(site);
  const status = () => JSON.parse(String(db.prepare('SELECT data FROM crawl_jobs').get()!.data)).status;
  await until(() => knowledge.jobs(site.id)[0]?.status === 'failed', 'the crawl to end');
  expect(status()).toBe('running');
  unblock(db);
  await until(() => status() === 'failed', 'the end to be stored');
  await knowledge.close();
});

it('marks files as unreadable as soon as there is room, and then reads others again', async () => {
  const db = openDb(':memory:');
  const plain = fakeLlm().describe();
  let answer = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let text = '[清晰]\n[空白]';
  const llm: Llm = fakeLlm({
    describe: () => ({
      ...plain,
      prep: { ...plain.prep, provider: 'openai', baseUrl: 'http://model.example', model: 'seer' },
    }),
    async *stream() {
      await asked;
      yield { type: 'text', text };
      yield { type: 'end', tokensIn: 10, tokensOut: 10, stopReason: 'end' };
    },
  });
  const { knowledge, site } = setup({ db, llm });
  const upload = async (name: string) =>
    (
      await knowledge.ingestFile(
        site.id,
        name,
        greyPng(40, 40, () => 120),
      )
    ).id;
  const state = (id: string) => db.prepare('SELECT state FROM documents WHERE id = ?').get(id)!.state;
  const ids = [await upload('a.png'), await upload('b.png')];
  block(db);
  answer();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(ids.map(state)).toEqual(['reading', 'reading']);
  unblock(db);
  await until(() => ids.every((id) => state(id) === 'failed'), 'the files to be marked');
  text = '[清晰]\n营业时间九点到五点';
  const third = await upload('c.png');
  await until(() => state(third) === 'ready', 'the next file to be read');
  await knowledge.close();
});

it('lets nobody join a conversation, or leave it, without saying so in it', async () => {
  const { live, services, mia, visitor, asked } = createLiveWorld();
  const { db } = services;
  asked(visitor('v'), '能退款吗', '可以');
  const stage = () => db.prepare("SELECT human FROM sessions WHERE id = 'v'").get()!.human;
  const never = `CREATE TRIGGER never BEFORE INSERT ON messages WHEN new.mode = 'notice'
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`;
  db.exec(never);
  expect(() => live.claim(mia, 'v')).toThrow('disk full');
  expect(stage()).toBeNull();
  db.exec('DROP TRIGGER never');
  live.claim(mia, 'v');
  db.exec(never);
  expect(() => live.release(mia, 'v')).toThrow('disk full');
  expect(stage()).toBe('active');
  await Promise.all([live.close(), services.prep.close()]);
});
