import { type Context, Hono } from 'hono';
import type { AdminOverview, AnswerCounts, ChannelStat, DailyStat, SupportStat } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { utcDay } from '../usage.ts';
import { listGaps } from './admin-conversations.ts';
import { type AdminEnv, dayQuery, numberQuery, siteParam } from './admin-input.ts';

const DAY_MS = 86_400_000;
/** A whole leap year. */
const MAX_DAYS = 366;

/** A site and a period, as the named values of a statement. `until` is the first moment after it. */
interface Span extends Record<string, string | number> {
  site: string;
  since: number;
  until: number;
}
const IN_SPAN = 'site_id = :site AND created_at >= :since AND created_at < :until';

export function overviewRoutes(services: Services): Hono<AdminEnv> {
  const { db, usage } = services;
  const app = new Hono<AdminEnv>();
  app.get('/sites/:id/overview', (c) => {
    const { id } = siteParam(c, services);
    const { from, count } = period(c);
    const span: Span = { site: id, since: from, until: from + count * DAY_MS };
    const days = dailyStats(db, id, from, count);
    const sum = (key: keyof Omit<DailyStat, 'day'>) => days.reduce((total, day) => total + day[key], 0);
    const instant = sum('faq') + sum('cache') + sum('extractive');
    const answers = instant + sum('llm');
    const questions = sum('questions');
    return c.json<AdminOverview>({
      from: days[0]!.day,
      to: days.at(-1)!.day,
      timeZone: 'UTC',
      days,
      totals: {
        questions,
        ...messageTotals(db, span),
        ...leadTotals(db, span),
        answeredRate: questions ? Math.min(1, sum('answered') / questions) : null,
        instantRate: answers ? instant / answers : null,
        answered: sum('answered'),
        blocked: sum('blocked'),
        tokens: sum('tokens'),
        prepTokens: sum('prepTokens'),
        human: sum('human'),
      },
      answers: answerCounts(db, span),
      channels: channelStats(db, span),
      support: supportStats(db, span),
      tokensToday: usage.today(id).tokens,
      topPages: topPages(db, span),
      topGaps: listGaps(db, id, 'open', 8),
    });
  });
  return app;
}

/** `from` to `to`, both included. Without `from`: the last `days` up to `to`, which is today unless given. */
function period(c: Context): { from: number; count: number } {
  const to = dayQuery(c, 'to') ?? Date.parse(utcDay());
  const from = dayQuery(c, 'from') ?? to - (numberQuery(c, 'days', 30, 1, 365) - 1) * DAY_MS;
  if (from > to) throw new HttpError(400, 'bad_request', 'from must not be later than to');
  const count = (to - from) / DAY_MS + 1;
  if (count > MAX_DAYS) throw new HttpError(400, 'bad_request', `Ask for at most ${MAX_DAYS} days at once`);
  return { from, count };
}

/** One entry per day, also for days without traffic. */
function dailyStats(db: Db, siteId: string, since: number, count: number): DailyStat[] {
  const rows = db
    .prepare(
      `SELECT day, questions, answered, faq, cache, llm, extractive, blocked, tokens, prep_tokens AS prepTokens, human
       FROM usage_daily WHERE site_id = ? AND day BETWEEN ? AND ?`,
    )
    .all(siteId, utcDay(since), utcDay(since + (count - 1) * DAY_MS)) as unknown as DailyStat[];
  const byDay = new Map(rows.map((row) => [row.day, { ...row }]));
  return Array.from({ length: count }, (_, i) => {
    const day = utcDay(since + i * DAY_MS);
    return (
      byDay.get(day) ?? {
        day,
        questions: 0,
        answered: 0,
        faq: 0,
        cache: 0,
        llm: 0,
        extractive: 0,
        blocked: 0,
        tokens: 0,
        prepTokens: 0,
        human: 0,
      }
    );
  });
}

function messageTotals(db: Db, span: Span) {
  const totals = db
    .prepare(
      `SELECT count(DISTINCT session_id) FILTER (WHERE mode IS NOT 'notice') AS conversations,
              count(*) FILTER (WHERE rating = 1) AS positive,
              count(*) FILTER (WHERE rating = -1) AS negative,
              count(first_token_ms) AS timed
       FROM messages WHERE ${IN_SPAN}`,
    )
    .get(span) as { conversations: number; positive: number; negative: number; timed: number };
  const median = db
    .prepare(
      `SELECT first_token_ms AS ms FROM messages WHERE ${IN_SPAN} AND first_token_ms IS NOT NULL
       ORDER BY first_token_ms LIMIT 1 OFFSET :middle`,
    )
    .get({ ...span, middle: Math.floor(totals.timed / 2) }) as { ms: number } | undefined;
  const { conversations, positive, negative } = totals;
  return { conversations, positive, negative, medianFirstTokenMs: median?.ms ?? null };
}

function leadTotals(db: Db, span: Span) {
  return db
    .prepare(
      // A visitor can leave contact details twice, and ask about prices only in the message that goes with them.
      `WITH lead AS (SELECT coalesce(session_id, id) AS visitor FROM contacts WHERE ${IN_SPAN} AND lead = 1)
       SELECT (SELECT count(*) FROM (SELECT session_id FROM messages WHERE ${IN_SPAN} AND interest = 1
                                     UNION SELECT visitor FROM lead)) AS interested,
              (SELECT count(*) FROM lead) AS leads,
              (SELECT count(DISTINCT visitor) FROM lead) AS leadVisitors`,
    )
    .get(span) as { interested: number; leads: number; leadVisitors: number };
}

function answerCounts(db: Db, span: Span): AnswerCounts {
  const row = db
    .prepare(
      `SELECT count(*) FILTER (WHERE status = 'done' AND answered = 1 AND mode <> 'none') AS fromContent,
              count(*) FILTER (WHERE status = 'done' AND answered = 1 AND mode = 'none') AS fixed,
              count(*) FILTER (WHERE status = 'done' AND answered = 0) AS unanswered,
              count(*) FILTER (WHERE status = 'error') AS failed,
              count(*) FILTER (WHERE status = 'stopped') AS stopped
       FROM messages WHERE ${IN_SPAN} AND role = 'assistant' AND reply_to IS NOT NULL`,
    )
    .get(span) as unknown as AnswerCounts;
  return { ...row };
}

function channelStats(db: Db, span: Span): ChannelStat[] {
  const rows = db
    .prepare(
      `WITH said AS (
         SELECT session_id, count(*) FILTER (WHERE role = 'assistant' AND reply_to IS NOT NULL) AS questions,
                count(*) FILTER (WHERE answered = 0) AS unanswered,
                count(*) FILTER (WHERE rating = 1) AS positive,
                count(*) FILTER (WHERE rating = -1) AS negative,
                max(interest) AS interested
         FROM messages WHERE ${IN_SPAN} AND mode IS NOT 'notice' GROUP BY session_id),
       lead AS (
         SELECT session_id, count(*) AS leads FROM contacts
         WHERE ${IN_SPAN} AND lead = 1 AND session_id IS NOT NULL GROUP BY session_id)
       SELECT s.channel, count(*) AS conversations, sum(questions) AS questions, sum(unanswered) AS unanswered,
              sum(positive) AS positive, sum(negative) AS negative,
              sum(interested = 1 OR leads IS NOT NULL) AS interested, coalesce(sum(leads), 0) AS leads
       FROM said JOIN sessions s ON s.id = said.session_id LEFT JOIN lead ON lead.session_id = s.id
       GROUP BY s.channel ORDER BY conversations DESC, s.channel`,
    )
    .all(span) as unknown as ChannelStat[];
  return rows.map((row) => ({ ...row }));
}

function supportStats(db: Db, span: Span): SupportStat {
  const next = (condition: string) =>
    `(SELECT min(m.created_at) FROM messages m
      WHERE m.session_id = asked.session_id AND m.created_at >= asked.created_at AND ${condition})`;
  const requests = db
    .prepare(
      `SELECT created_at AS at, ${next("m.mode = 'human'")} AS replyAt,
              ${next("m.mode = 'notice' AND m.text = 'human.missed'")} AS missedAt,
              ${next("m.mode = 'notice' AND m.text IN ('human.missed', 'human.left')")} AS endAt
       FROM messages asked WHERE ${IN_SPAN} AND mode = 'notice' AND text = 'human.waiting'`,
    )
    .all(span) as { at: number; replyAt: number | null; missedAt: number | null; endAt: number | null }[];
  const waits = requests
    .filter(({ replyAt, endAt }) => replyAt !== null && (endAt === null || replyAt <= endAt))
    .map(({ at, replyAt }) => replyAt! - at)
    .sort((a, b) => a - b);
  return {
    requests: requests.length,
    replied: waits.length,
    missed: requests.filter(({ missedAt, endAt }) => missedAt !== null && missedAt === endAt).length,
    medianFirstReplyMs: waits[Math.floor(waits.length / 2)] ?? null,
  };
}

function topPages(db: Db, span: Span): AdminOverview['topPages'] {
  return db
    .prepare(
      `SELECT page_url AS url, coalesce(max(page_title), '') AS title, count(*) AS questions FROM messages
       WHERE ${IN_SPAN} AND role = 'user' AND mode IS NULL AND page_url IS NOT NULL
       GROUP BY page_url ORDER BY questions DESC, url LIMIT 8`,
    )
    .all(span) as unknown as AdminOverview['topPages'];
}
