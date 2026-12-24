/** GET /events: what needs attention, for programs that look in now and then. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { recordGap } from '../../../src/server/chat/store.ts';
import { EVENT_TYPES, noteEvent, noteLimit, noteRating } from '../../../src/server/events.ts';
import { deleteExpired } from '../../../src/server/maintenance.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import type { AdminEvents, AdminSite, EventType, NewApiKey, Role } from '../../../src/shared/api.ts';
import { Client, status } from './client.ts';
import { testServices } from './helpers.ts';

const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;
afterEach(() => vi.useRealTimers());

async function start() {
  const s = testServices({ adminPassword: PASSWORD, publicUrl: 'https://chat.example.com' });
  const app = createApp(s.services, createAdminAuth(s.db, s.config));
  const client = await new Client(app).signIn('login', { password: PASSWORD });
  const add = (name: string) =>
    client.ok<AdminSite>('POST', 'sites', { name, baseUrl: `https://${name}.com` });
  const site = await add('shop');
  const read = (query = '') => client.ok<AdminEvents>('GET', `events${query}`);
  const note = (type: EventType, siteId: string | null = site.id, more: object = {}) =>
    noteEvent(s.db, type, { siteId, ...more });
  const session = (id: string) =>
    s.db
      .prepare(
        "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, '', 'en', ?, ?)",
      )
      .run(id, site.id, Date.now(), Date.now());
  const withKey = async (role: Role) => {
    const { secret } = await client.ok<NewApiKey>('POST', 'keys', {
      name: role,
      role,
      allowedIps: [],
      days: null,
      password: PASSWORD,
    });
    const bot = new Client(app);
    return (query = '') =>
      bot.send('GET', `events${query}`, undefined, { Authorization: `Bearer ${secret}` });
  };
  /** Reads until there is no more, as a program does. */
  const readAll = async (cursor: string, query: string) => {
    const pages: AdminEvents[] = [];
    let after = cursor;
    do {
      pages.push(await read(`?after=${after}${query}`));
      after = pages.at(-1)!.cursor;
    } while (pages.at(-1)!.more);
    return { pages, after, types: pages.flatMap(({ items }) => items.map(({ type }) => type)) };
  };
  return { ...s, client, site, add, read, readAll, note, session, withKey };
}

describe('the cursor', () => {
  it('reports nothing old on the first round, then each event once, also with equal times and pages of one', async () => {
    const { note, read, readAll } = await start();
    note('lead.created');
    const first = await read();
    expect(first).toEqual({ items: [], cursor: expect.any(String), more: false, hidden: [] });
    // A shell loop has an empty file at first.
    expect(await read('?after=')).toEqual(first);

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const types = ['human.waiting', 'human.missed', 'message.created', 'lead.created'] as const;
    for (const type of types) note(type);
    const { pages, after, types: got } = await readAll(first.cursor, '&limit=1');
    expect(got).toEqual(types);
    expect(pages).toHaveLength(4);
    expect(new Set(pages.map(({ items }) => items[0]!.at)).size).toBe(1);
    expect(new Set(pages.map(({ items }) => items[0]!.id)).size).toBe(4);
    expect((await read(`?after=${after}`)).items).toEqual([]);
    // Nothing is marked as read: the same question gets the same answer.
    expect((await read(`?after=${first.cursor}`)).items).toHaveLength(4);
  });

  it('keeps its place when the clock is set back and when old events are deleted', async () => {
    const { db, note, read, readAll, sites } = await start();
    const { cursor } = await read();
    note('lead.created');
    const { after } = await readAll(cursor, '');
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: now - 100 * DAY });
    note('human.waiting');
    vi.setSystemTime(now);
    expect((await readAll(after, '')).types).toEqual(['human.waiting']);
    await deleteExpired(db, sites);
    expect((await readAll(cursor, '')).types).toEqual(['lead.created']);
    db.exec('DELETE FROM events');
    expect((await read(`?after=${cursor}`)).items).toEqual([]);
    note('human.missed');
    expect((await readAll(after, '')).types).toEqual(['human.missed']);
  });

  it('passes what the filters leave out', async () => {
    const { add, client, note, read, readAll, site } = await start();
    const other = await add('other');
    const { cursor } = await read();
    note('lead.created');
    note('lead.created', other.id);
    note('human.waiting', other.id);
    note('model.failing', null, { backup: null });
    const one = await readAll(cursor, `&site=${other.id}&types=lead.created,human.missed&limit=1`);
    expect(one.types).toEqual(['lead.created']);
    expect(one.pages[0]).toMatchObject({ more: false, items: [{ siteName: 'other' }] });
    expect((await read(`?after=${one.after}`)).items).toEqual([]);
    expect((await readAll(cursor, `&site=${site.id}`)).types).toEqual(['lead.created']);
    // A website that is deleted takes its events along.
    await client.ok('DELETE', `sites/${other.id}`);
    expect((await readAll(cursor, '')).types).toEqual(['lead.created', 'model.failing']);
    note('lead.created', other.id);
    expect((await readAll(cursor, '')).types).toHaveLength(2);
  });

  it('refuses what it does not know', async () => {
    const { client, note, read } = await start();
    note('lead.created');
    const { cursor } = await read();
    const code = (query: string) => status(client.send('GET', `events${query}`));
    expect(await code('?after=yesterday')).toBe(400);
    expect(await code('?after=c1_zzz')).toBe(400);
    expect(await code('?types=lead')).toBe(400);
    expect(await code('?site=site_none')).toBe(404);
    expect(await code(`?after=${cursor}&limit=9999`)).toBe(200);
  });
});

describe('an event', () => {
  it('shows each role what it may see, and names the rest', async () => {
    const { note, read, withKey } = await start();
    const { cursor } = await read();
    for (const type of EVENT_TYPES) note(type);
    const agent = await withKey('agent');
    const got = (await (await agent(`?after=${cursor}`)).json()) as AdminEvents;
    const knowledge = ['prep.finished', 'prep.paused', 'prep.failed', 'crawl.failed', 'document.failed'];
    expect(got.hidden).toEqual(knowledge);
    expect(got.items.map(({ type }) => type)).toEqual(
      EVENT_TYPES.filter((type) => !knowledge.includes(type)),
    );
    const asked = (await (await agent(`?after=${cursor}&types=prep.failed`)).json()) as AdminEvents;
    expect(asked).toMatchObject({ items: [], hidden: knowledge });
    const editor = await withKey('editor');
    expect(await (await editor(`?after=${cursor}`)).json()).toMatchObject({
      hidden: [],
      items: { length: EVENT_TYPES.length },
    });
  });

  it('leaves nothing behind when it is read', async () => {
    const { db, live, note, read, withKey } = await start();
    const { cursor } = await read();
    note('human.waiting');
    const agent = await withKey('agent');
    const before = db.prepare('SELECT count(*) AS n FROM audit').get();
    await agent(`?after=${cursor}`);
    expect(db.prepare('SELECT count(*) AS n FROM audit').get()).toEqual(before);
    expect(live.overview({ id: 'usr_owner', login: '', name: '', role: 'owner' }).staff).toEqual([]);
  });

  it('keeps contact details and long texts out, and the visitor’s words in one field', async () => {
    const { db, client, note, read, session, site } = await start();
    const { cursor } = await read();
    session('s1');
    const contact = db.prepare(
      `INSERT INTO contacts (id, site_id, session_id, name, contact, message, lead, created_at)
       VALUES (?, ?, 's1', 'Mei Lin', 'mei@b.example', ?, 1, 1)`,
    );
    contact.run('ct1', site.id, `Call 415-555-2671. ${'x'.repeat(300)}`);
    note('lead.created', site.id, { ref: 'ct1', conversationId: 's1' });
    const one = async () => (await read(`?after=${cursor}`)).items[0]!;
    const lead = await one();
    expect(JSON.stringify(lead)).not.toMatch(/Mei Lin|mei@|2671/);
    expect(lead).toMatchObject({
      siteId: site.id,
      siteName: 'shop',
      conversationId: 's1',
      contactId: 'ct1',
      read: false,
      url: `https://chat.example.com/admin/#/sites/${site.id}/leads`,
    });
    expect(lead.visitorText).toMatch(/^Call \[phone\]\. x+…$/);
    expect([...lead.visitorText!]).toHaveLength(200);
    await client.ok('PATCH', 'contacts/ct1', { read: true });
    expect(await one()).toMatchObject({ read: true });
    // A messenger ID that the visitor repeats is masked like an address.
    db.exec("UPDATE contacts SET contact = 'mei_lin88', message = 'Add mei_lin88 on WeChat'");
    expect((await one()).visitorText).toBe('Add [contact] on WeChat');
    // It happened all the same.
    await client.ok('DELETE', 'conversations/s1');
    await client.ok('DELETE', 'contacts/ct1');
    expect(await one()).toMatchObject({
      type: 'lead.created',
      contactId: null,
      conversationId: null,
      visitorText: null,
    });
  });

  it('comes when a question joins the list, and not each time it is asked', async () => {
    const { db, read, session, site } = await start();
    const { cursor } = await read();
    session('s1');
    const ask = (id: string) =>
      recordGap(db, {
        id,
        siteId: site.id,
        norm: 'why',
        question: 'Why?',
        pageUrl: null,
        conversationId: 's1',
      });
    const events = async () => (await read(`?after=${cursor}`)).items;
    ask('g1');
    ask('g2');
    expect(await events()).toMatchObject([
      { type: 'question.unanswered', gapId: 'g1', status: 'open', visitorText: 'Why?', conversationId: 's1' },
    ]);
    db.exec("UPDATE gaps SET status = 'ignored'");
    ask('g3');
    expect(await events()).toMatchObject([{ status: 'ignored' }]);
    db.exec("UPDATE gaps SET status = 'resolved'");
    ask('g4');
    expect(await events()).toMatchObject([{ gapId: 'g1' }, { gapId: 'g1', status: 'open' }]);
  });

  it('comes once more for a rating when its reason follows later', async () => {
    const { db, read, session, site } = await start();
    session('s1');
    const { cursor } = await read();
    const rate = (isReasonNew: boolean) =>
      noteRating(db, { siteId: site.id, conversationId: 's1', messageId: 'm1', isReasonNew });
    rate(false);
    rate(false);
    const first = await read(`?after=${cursor}`);
    expect(first.items).toHaveLength(1);
    rate(true);
    expect((await read(`?after=${first.cursor}`)).items).toHaveLength(1);
    // Whoever looks only now reads of it once.
    expect((await read(`?after=${cursor}`)).items).toHaveLength(1);
  });

  it('keeps the reason of a rating only while the answer is marked as not helpful', async () => {
    const { db, read, session, site } = await start();
    session('s1');
    const { cursor } = await read();
    db.prepare(
      `INSERT INTO messages (id, session_id, site_id, role, text, status, rating, rating_reason, created_at)
       VALUES ('m1', 's1', ?, 'assistant', 'a', 'done', -1, 'wrong price', 1)`,
    ).run(site.id);
    noteRating(db, { siteId: site.id, conversationId: 's1', messageId: 'm1', isReasonNew: true });
    const one = async () => (await read(`?after=${cursor}`)).items[0]!;
    expect(await one()).toMatchObject({ messageId: 'm1', visitorText: 'wrong price' });
    db.exec("UPDATE messages SET rating = 1, rating_reason = 'thanks'");
    expect(await one()).toMatchObject({ messageId: 'm1', visitorText: null });
  });

  it('says once a day that a limit is reached', async () => {
    const { db, read, site } = await start();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T23:00:00Z') });
    const { cursor } = await read();
    const reach = () => noteLimit(db, site.id, 'dailyTokenBudget');
    reach();
    reach();
    noteLimit(db, site.id, 'perSiteDailyQuestions');
    expect((await read(`?after=${cursor}`)).items).toMatchObject([
      { type: 'limit.reached', limit: 'dailyTokenBudget' },
      { type: 'limit.reached', limit: 'perSiteDailyQuestions' },
    ]);
    vi.setSystemTime(Date.parse('2026-12-25T00:00:00Z'));
    reach();
    expect((await read(`?after=${cursor}`)).items).toHaveLength(3);
  });
});
