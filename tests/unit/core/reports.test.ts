/** What programs that write reports or keep the content rely on. */
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import type {
  AdminConversationDetail,
  AdminOverview,
  AdminSite,
  CrawlStart,
  Page,
} from '../../../src/shared/api.ts';
import { Client, status } from './client.ts';
import { testServices } from './helpers.ts';

const PASSWORD = 'correct horse battery';
const DAY = 86_400_000;
const at = (day: string, time = '12:00:00') => Date.parse(`${day}T${time}Z`);

async function start() {
  const s = testServices({ adminPassword: PASSWORD });
  const app = createApp(s.services, createAdminAuth(s.db, s.config));
  const client = await new Client(app).signIn('login', { password: PASSWORD });
  const site = await client.ok<AdminSite>('POST', 'sites', { name: 'A', baseUrl: 'https://a.com' });
  const run = (sql: string, ...values: (string | number | null)[]) => s.db.prepare(sql).run(...values);
  let n = 0;
  const conversation = (id: string, channel: string, time: number) =>
    run(
      `INSERT INTO sessions (id, site_id, ip_hash, lang, channel, created_at, last_active_at)
       VALUES (?, ?, '', 'en', ?, ?, ?)`,
      id,
      site.id,
      channel,
      time,
      time,
    );
  /** A message of the assistant, unless `role` says otherwise. */
  const message = (session: string, time: number, more: Record<string, string | number | null> = {}) => {
    const row = {
      id: `m${++n}`,
      session_id: session,
      site_id: site.id,
      role: 'assistant',
      text: 'x',
      status: 'done',
      created_at: time,
      ...more,
    };
    const names = Object.keys(row);
    run(
      `INSERT INTO messages (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
    return row.id;
  };
  const overview = (query: string) => client.ok<AdminOverview>('GET', `sites/${site.id}/overview?${query}`);
  return { ...s, client, site, run, conversation, message, overview };
}

describe('the overview of a period', () => {
  it('has exactly the days asked for, in UTC, with the tokens of Prep', async () => {
    const { run, site, overview } = await start();
    for (const [day, questions, prep] of [
      ['2026-11-30', 100, 1000],
      ['2026-12-01', 1, 10],
      ['2026-12-03', 2, 20],
      ['2026-12-04', 100, 1000],
    ] as const) {
      run(
        `INSERT INTO usage_daily (site_id, day, questions, answered, tokens, prep_tokens, human, blocked)
         VALUES (?, ?, ?, 1, 5, ?, 1, 2)`,
        site.id,
        day,
        questions,
        prep,
      );
    }
    const data = await overview('from=2026-12-01&to=2026-12-03');
    expect(data).toMatchObject({ from: '2026-12-01', to: '2026-12-03', timeZone: 'UTC' });
    expect(data.days.map(({ day, questions, prepTokens }) => [day, questions, prepTokens])).toEqual([
      ['2026-12-01', 1, 10],
      ['2026-12-02', 0, 0],
      ['2026-12-03', 2, 20],
    ]);
    expect(data.totals).toMatchObject({
      questions: 3,
      answered: 2,
      tokens: 10,
      prepTokens: 30,
      human: 2,
      blocked: 4,
    });
    expect((await overview('to=2026-12-03&days=2')).days.map(({ day }) => day)).toEqual([
      '2026-12-02',
      '2026-12-03',
    ]);
    expect((await overview('')).days).toHaveLength(30);
    expect((await overview('days=7')).to).toBe(new Date().toISOString().slice(0, 10));
  });

  it('refuses a period that makes no sense', async () => {
    const { client, site } = await start();
    const code = (query: string) => status(client.send('GET', `sites/${site.id}/overview?${query}`));
    expect(await code('from=2026-12-03&to=2026-12-01')).toBe(400);
    expect(await code('from=2026-02-30')).toBe(400);
    expect(await code('to=yesterday')).toBe(400);
    expect(await code('from=2024-01-01&to=2024-12-31')).toBe(200);
    expect(await code('from=2024-01-01&to=2025-01-01')).toBe(400);
  });

  it('counts stored messages of these days only, by channel and by kind of answer', async () => {
    const { conversation, message, overview, run, site } = await start();
    const day = '2026-12-02';
    conversation('web1', 'web', at(day));
    conversation('web2', 'web', at(day));
    conversation('page1', 'page', at(day));
    const answer = (session: string, more: Record<string, string | number | null>, time = at(day)) =>
      message(session, time, { reply_to: 'q', ...more });
    message('web1', at(day), { role: 'user' });
    answer('web1', { mode: 'llm', answered: 1, rating: 1 });
    answer('web1', { mode: 'none', answered: 1 });
    answer('web2', { mode: 'none', answered: 0, interest: 1 });
    answer('web2', { mode: 'none', status: 'error' });
    answer('page1', { mode: 'faq', answered: 1, rating: -1 });
    answer('page1', { mode: 'llm', status: 'stopped' });
    // The first and the last moment belong to it, their neighbours do not.
    answer('page1', { mode: 'cache', answered: 1 }, at(day, '00:00:00'));
    answer('page1', { mode: 'cache', answered: 1 }, at(day, '23:59:59'));
    answer('page1', { mode: 'cache', answered: 1 }, at(day, '00:00:00') - 1);
    answer('page1', { mode: 'cache', answered: 1 }, at(day, '00:00:00') + DAY);
    for (const id of ['c1', 'c2']) {
      run(
        `INSERT INTO contacts (id, site_id, session_id, contact, message, lead, created_at)
         VALUES (?, ?, 'page1', 'a@b.example', '', 1, ?)`,
        id,
        site.id,
        at(day),
      );
    }

    const data = await overview(`from=${day}&to=${day}`);
    expect(data.answers).toEqual({ fromContent: 4, fixed: 1, unanswered: 1, failed: 1, stopped: 1 });
    expect(data.channels).toEqual([
      {
        channel: 'web',
        conversations: 2,
        questions: 4,
        unanswered: 1,
        positive: 1,
        negative: 0,
        interested: 1,
        leads: 0,
      },
      {
        channel: 'page',
        conversations: 1,
        questions: 4,
        unanswered: 0,
        positive: 0,
        negative: 1,
        interested: 1,
        leads: 2,
      },
    ]);
    expect(data.totals).toMatchObject({ conversations: 3, interested: 2, leads: 2, leadVisitors: 1 });
    expect((await overview('from=2026-12-10&to=2026-12-11')).channels).toEqual([]);
  });

  it('says how long visitors waited for a person', async () => {
    const { conversation, message, overview } = await start();
    const start0 = at('2026-12-02');
    const notice = (session: string, seconds: number, text: string) =>
      message(session, start0 + seconds * 1000, { mode: 'notice', text });
    const reply = (session: string, seconds: number) =>
      message(session, start0 + seconds * 1000, { mode: 'human' });
    for (const id of ['quick', 'slow', 'missed', 'left']) conversation(id, 'web', start0);
    notice('quick', 0, 'human.waiting');
    notice('quick', 5, 'human.joined');
    reply('quick', 20);
    reply('quick', 30);
    notice('quick', 60, 'human.left');
    notice('slow', 0, 'human.waiting');
    reply('slow', 100);
    notice('missed', 0, 'human.waiting');
    notice('missed', 180, 'human.missed');
    // Asked again, and then somebody came. The first request stays a missed one.
    notice('missed', 200, 'human.waiting');
    reply('missed', 240);
    notice('left', 0, 'human.waiting');
    notice('left', 10, 'human.left');

    const { support } = await overview('from=2026-12-02&to=2026-12-02');
    expect(support).toEqual({ requests: 5, replied: 3, missed: 1, medianFirstReplyMs: 40_000 });
    expect((await overview('from=2026-12-03&to=2026-12-03')).support).toEqual({
      requests: 0,
      replied: 0,
      missed: 0,
      medianFirstReplyMs: null,
    });
  });
});

describe('answers that a program can trust', () => {
  it('shows why a visitor rated an answer', async () => {
    const { client, conversation, message } = await start();
    conversation('s', 'web', 1);
    const rated = message('s', 1, { mode: 'llm', answered: 1, rating: -1, rating_reason: 'Out of date' });
    const plain = message('s', 2, { mode: 'llm', answered: 1 });
    const { items } = await client.ok<AdminConversationDetail>('GET', 'conversations/s');
    expect(items.map(({ id, ratingReason }) => [id, ratingReason])).toEqual([
      [rated, 'Out of date'],
      [plain, undefined],
    ]);
  });

  it('answers a question only once', async () => {
    const { client, site, run } = await start();
    run(
      "INSERT INTO gaps (id, site_id, norm, question, count, last_at) VALUES ('g', ?, 'n', 'Why?', 1, 1)",
      site.id,
    );
    await client.ok('POST', 'gaps/g/answer', { answer: 'So' });
    expect(await status(client.send('POST', 'gaps/g/answer', { answer: 'So' }))).toBe(409);
    expect(await client.ok('GET', `sites/${site.id}/faqs`)).toHaveLength(1);
    await client.ok('PATCH', 'gaps/g', { status: 'open' });
    await client.ok('POST', 'gaps/g/answer', { answer: 'So' });
  });

  it('says when a crawl was running already', async () => {
    const { client, site } = await start();
    const crawl = () => client.ok<CrawlStart>('POST', `sites/${site.id}/crawl`, {});
    const first = await crawl();
    expect(first).toMatchObject({ status: 'running', alreadyRunning: false });
    expect(await crawl()).toEqual({ ...first, alreadyRunning: true });
    await client.ok('POST', `crawls/${first.id}/cancel`);
    expect(await crawl()).toMatchObject({ alreadyRunning: false });
  });

  it('refuses a text of which a part would be lost', async () => {
    const { client, site } = await start();
    const path = `sites/${site.id}/documents`;
    const refused = async (body: object) => {
      const res = await client.send('POST', path, { title: 'T', content: 'C', ...body });
      return [res.status, (await res.json()).error?.message];
    };
    expect(await refused({ title: 'x'.repeat(201) })).toEqual([400, 'title is longer than 200 characters']);
    expect(await refused({ content: 'x'.repeat(500_001) })).toEqual([
      400,
      'content is longer than 500000 characters',
    ]);
    const doc = await client.ok<{ id: string }>('POST', path, {
      title: 'x'.repeat(200),
      content: 'x'.repeat(500_000),
    });
    expect(await status(client.send('PATCH', `documents/${doc.id}`, { title: 'x'.repeat(201) }))).toBe(400);
  });

  it('gives lists that are cut in pages with a total as well', async () => {
    const { client, site, run } = await start();
    for (let i = 0; i < 3; i++) {
      run(
        'INSERT INTO gaps (id, site_id, norm, question, count, last_at) VALUES (?, ?, ?, ?, 1, 1)',
        `g${i}`,
        site.id,
        `n${i}`,
        `Q${i}`,
      );
      run(
        "INSERT INTO contacts (id, site_id, contact, message, lead, created_at) VALUES (?, ?, 'x', '', ?, 1)",
        `c${i}`,
        site.id,
        Number(i === 0),
      );
    }
    const page = (path: string) => client.ok<Page<{ id: string }>>('GET', `sites/${site.id}/${path}`);
    expect(await page('gaps?limit=2')).toMatchObject({ total: 3, items: [{ id: 'g0' }, { id: 'g1' }] });
    expect(await page('gaps?offset=2')).toMatchObject({ total: 3, items: [{ id: 'g2' }] });
    expect(await page('contacts?limit=2&offset=2')).toMatchObject({ total: 3, items: [{ id: 'c2' }] });
    expect(await page('contacts?limit=5&kind=leads')).toMatchObject({ total: 1, items: [{ id: 'c0' }] });
    // The console reads them whole.
    expect(await page('gaps')).toHaveLength(3);
    expect(await page('contacts')).toHaveLength(3);
  });

  it('gives conversations and contacts of certain days, both included', async () => {
    const { client, conversation, message, run, site } = await start();
    const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
    for (const [i, day] of days.entries()) {
      const time = at(day, i === 2 ? '23:59:59' : '00:00:00');
      conversation(`s${i}`, 'web', time);
      message(`s${i}`, time, { rating: i === 2 ? -1 : null });
      run(
        "INSERT INTO contacts (id, site_id, contact, message, lead, created_at) VALUES (?, ?, 'x', '', ?, ?)",
        `c${i}`,
        site.id,
        Number(i === 2),
        time,
      );
    }
    // Counts for the day of the message, not only for the latest one.
    message('s1', at('2026-12-20'));
    const ids = async (path: string) => {
      const { items, total } = await client.ok<Page<{ id: string }>>('GET', `sites/${site.id}/${path}`);
      expect(total).toBe(items.length);
      return items.map(({ id }) => id);
    };
    const span = 'from=2026-12-01&to=2026-12-02';
    expect(await ids(`conversations?${span}`)).toEqual(['s2', 's1']);
    expect(await ids(`conversations?${span}&filter=negative&q=x`)).toEqual(['s2']);
    expect(await ids('conversations?from=2026-12-03')).toEqual(['s3', 's1']);
    expect(await ids(`contacts?${span}&limit=50`)).toEqual(['c2', 'c1']);
    expect(await ids(`contacts?${span}&limit=50&kind=leads`)).toEqual(['c2']);
    expect(await ids('contacts?to=2026-11-30&limit=50')).toEqual(['c0']);
    for (const list of ['conversations', 'contacts']) {
      const path = `sites/${site.id}/${list}`;
      expect(await status(client.send('GET', `${path}?from=2026-12-03&to=2026-12-01`))).toBe(400);
      expect(await status(client.send('GET', `${path}?from=soon`))).toBe(400);
    }
  });
});
