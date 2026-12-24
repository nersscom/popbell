import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SafeFetchOptions } from '../../../src/server/security/ssrf.ts';
import {
  createTrialSummary,
  dueMonday,
  languageOf,
  startSummaries,
  summarize,
} from '../../../src/server/summary.ts';
import { noteConsoleLanguage } from '../../../src/server/team-language.ts';
import { createLiveWorld, fakeTime } from './world.ts';

const texts: string[] = [];
let status = 200;
vi.mock('../../../src/server/security/ssrf.ts', async (original) => ({
  ...(await original<object>()),
  safeFetch: async (_url: string, options: SafeFetchOptions) => {
    texts.push(JSON.parse(options.body as string).text);
    return { status, body: new Uint8Array() };
  },
}));

const DAY = 86_400_000;
const MONDAY = '2026-12-21';
let world: ReturnType<typeof createLiveWorld>;
const settle = () => vi.advanceTimersByTimeAsync(0);
const at = (time: string) => vi.setSystemTime(new Date(time));
const counted = (day: string, questions: number, answered: number) =>
  world.services.db
    .prepare('INSERT INTO usage_daily (site_id, day, questions, answered) VALUES (?, ?, ?, ?)')
    .run(world.site.id, day, questions, answered);
const lead = (time: string, read = 0) =>
  world.services.db
    .prepare(
      "INSERT INTO contacts (id, site_id, contact, message, lead, read, created_at) VALUES (?, ?, 'x', '', 1, ?, ?)",
    )
    .run(crypto.randomUUID(), world.site.id, read, Date.parse(time));
const gap = (question: string, count: number, time: string) =>
  world.services.db
    .prepare(
      "INSERT INTO gaps (id, site_id, norm, question, count, status, last_at) VALUES (?, ?, ?, ?, ?, 'open', ?)",
    )
    .run(crypto.randomUUID(), world.site.id, question, question, count, Date.parse(time));

beforeEach(() => {
  fakeTime();
  world = createLiveWorld();
  texts.length = 0;
  status = 200;
  world.sites.update(world.site.id, {
    settings: { behavior: { webhookUrl: 'https://crm.example.com/hook' }, appearance: { lang: 'zh' } },
  });
});
afterEach(async () => {
  await Promise.all([world.live.close(), world.services.prep.close()]);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe('the weekly summary', () => {
  it('is due from Monday morning until Tuesday night', () => {
    const due = (time: string) => dueMonday(Date.parse(time));
    expect(due('2026-12-20T23:59:59Z')).toBeNull();
    expect(due('2026-12-21T00:59:59Z')).toBeNull();
    expect(due('2026-12-21T01:00:00Z')).toBe(MONDAY);
    expect(due('2026-12-22T23:59:59Z')).toBe(MONDAY);
    expect(due('2026-12-23T00:00:00Z')).toBeNull();
    expect(due('2027-01-05T03:00:00Z')).toBe('2027-01-04');
  });

  it('counts the seven days before, and nothing around them', () => {
    counted('2026-12-13', 40, 30);
    counted('2026-12-14', 10, 9);
    counted('2026-12-20', 5, 5);
    counted(MONDAY, 99, 99);
    lead('2026-12-13T23:59:59Z');
    lead('2026-12-14T00:00:00Z');
    lead('2026-12-20T23:59:59Z', 1);
    lead('2026-12-21T00:00:00Z');
    gap('去年的问题', 50, '2026-12-01T00:00:00Z');
    gap('能寄到香港吗', 3, '2026-12-18T00:00:00Z');
    gap('能开发票吗', 2, '2026-12-19T00:00:00Z');
    expect(summarize(world.services.db, world.sites.get(world.site.id)!, MONDAY)).toEqual({
      from: '2026-12-14',
      to: '2026-12-20',
      questions: 15,
      answered: 14,
      previousQuestions: 40,
      leads: 2,
      openLeads: 1,
      topGap: '能寄到香港吗',
    });
  });

  it('goes out once a week, also when the server restarts, and starts with the name of the website', async () => {
    at('2026-12-20T20:00:00Z');
    counted('2026-12-15', 20, 18);
    lead('2026-12-15T10:00:00Z');
    gap('能寄到香港吗', 3, '2026-12-18T00:00:00Z');
    let stop = startSummaries(world.services);
    await settle();
    expect(texts).toEqual([]);
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    expect(texts).toHaveLength(1);
    expect(texts[0]!.split('\n').slice(0, 4)).toEqual([
      `${world.site.name}：上周小结（12 月 14 日至 20 日）`,
      '访客问了 20 个问题，助手答上了 18 个。',
      '留下了 1 条线索，还没联系。',
      '没答上的问题里，问得最多的是：“能寄到香港吗”',
    ]);
    stop();
    stop = startSummaries(world.services);
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(texts).toHaveLength(1);
    counted('2026-12-22', 1, 1);
    await vi.advanceTimersByTimeAsync(5 * DAY);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('访客问了 1 个问题，助手都答上了。前 7 天问了 20 个。');
    stop();
  });

  it('is not sent after a silent week, when switched off, or without an address', async () => {
    at(`${MONDAY}T02:00:00Z`);
    const look = async () => {
      world.services.db.exec("DELETE FROM kv WHERE key = 'summary.sent'");
      startSummaries(world.services)();
      await settle();
      return texts.length;
    };
    expect(await look()).toBe(0);
    counted('2026-12-15', 20, 18);
    world.sites.update(world.site.id, { settings: { behavior: { weekly: false } } });
    expect(await look()).toBe(0);
    world.sites.update(world.site.id, { settings: { behavior: { weekly: true, webhookUrl: '' } } });
    expect(await look()).toBe(0);
    world.sites.update(world.site.id, {
      settings: { behavior: { webhookUrl: 'https://crm.example.com/hook' } },
    });
    expect(await look()).toBe(1);
  });

  it('can be tried at any time, today included, and says what went wrong', async () => {
    at('2026-12-23T04:00:00Z');
    const send = createTrialSummary(world.services);
    const trial = () => send(world.sites.get(world.site.id)!);
    expect(await trial()).toEqual({ ok: true });
    expect(texts[0]).toContain('最近 7 天小结（12 月 17 日至 23 日）\n这几天没有访客提问。');
    counted('2026-12-23', 4, 4);
    await trial();
    expect(texts[1]).toContain('访客问了 4 个问题，助手都答上了。');
    status = 404;
    expect(await trial()).toEqual({ ok: false, problem: 'refused', detail: 'HTTP 404' });
    // Whoever keeps pressing the button must not get the group's bot blocked.
    for (let i = 0; i < 5; i++) await trial();
    expect(await trial()).toEqual({ ok: false, problem: 'busy', detail: '' });
    world.sites.update(world.site.id, { settings: { behavior: { webhookUrl: '' } } });
    expect(await trial()).toBeNull();
    world.logged.length = 0;
  });

  it('is written in the language that the owner reads, whatever visitors speak', async () => {
    const { db } = world.services;
    at('2026-12-23T04:00:00Z');
    world.sites.update(world.site.id, { settings: { appearance: { lang: 'en' } } });
    const send = createTrialSummary(world.services);
    const title = async () => {
      await send(world.sites.get(world.site.id)!);
      return texts.at(-1)!.split('\n')[0];
    };
    expect(await title()).toContain('The last 7 days');
    // Prep has kept what its owner reads since it was there.
    db.prepare("INSERT INTO prep_runs (id, site_id, data, started_at) VALUES ('r', ?, ?, 1)").run(
      world.site.id,
      JSON.stringify({ lang: 'zh' }),
    );
    expect(await title()).toContain('最近 7 天小结');
    // Agents can read something else than the owner.
    noteConsoleLanguage(db, world.boss, 'en');
    noteConsoleLanguage(db, world.mia, 'zh');
    expect(await title()).toContain('The last 7 days');
    noteConsoleLanguage(db, world.boss, 'zh');
    expect(await title()).toContain('最近 7 天小结');
  });

  it('is otherwise written in the language of the website, or of its visitors', () => {
    const { db } = world.services;
    const lang = (setting: 'auto' | 'en') => {
      world.sites.update(world.site.id, { settings: { appearance: { lang: setting } } });
      return languageOf(db, world.sites.get(world.site.id)!);
    };
    expect(lang('en')).toBe('en');
    expect(lang('auto')).toBe(/[\u3400-\u9fff]/.test(world.site.name) ? 'zh' : 'en');
    for (const [id, l] of [
      ['a', 'en'],
      ['b', 'en'],
      ['c', 'zh'],
    ]) {
      db.prepare(
        "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, 'h', ?, 1, 1)",
      ).run(id!, world.site.id, l!);
    }
    expect(lang('auto')).toBe('en');
  });
});
