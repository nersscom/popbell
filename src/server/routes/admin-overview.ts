import { Hono } from 'hono';
import type { AdminOverview, DailyStat } from '../../shared/api.ts';
import type { Services } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { utcDay } from '../usage.ts';
import { listGaps } from './admin-conversations.ts';
import { type AdminEnv, numberQuery, siteParam } from './admin-input.ts';

const DAY_MS = 86_400_000;

export function overviewRoutes(services: Services): Hono<AdminEnv> {
  const { db, usage } = services;
  const app = new Hono<AdminEnv>();
  app.get('/sites/:id/overview', (c) => {
    const { id } = siteParam(c, services);
    const count = numberQuery(c, 'days', 30, 1, 365);
    const since = Date.parse(utcDay()) - (count - 1) * DAY_MS;
    const days = dailyStats(db, id, since, count);
    const sum = (key: keyof Omit<DailyStat, 'day'>) => days.reduce((total, day) => total + day[key], 0);
    const instant = sum('faq') + sum('cache') + sum('extractive');
    const answers = instant + sum('llm');
    const questions = sum('questions');
    return c.json<AdminOverview>({
      days,
      totals: {
        questions,
        ...messageTotals(db, id, since),
        ...leadTotals(db, id, since),
        answeredRate: questions ? Math.min(1, sum('answered') / questions) : null,
        instantRate: answers ? instant / answers : null,
      },
      tokensToday: usage.today(id).tokens,
      topPages: topPages(db, id, since),
      topGaps: listGaps(db, id, 'open', 8),
    });
  });
  return app;
}

/** One entry per day, also for days without traffic. */
function dailyStats(db: Db, siteId: string, since: number, count: number): DailyStat[] {
  const rows = db
    .prepare(
      `SELECT day, questions, answered, faq, cache, llm, extractive, blocked, tokens, human
       FROM usage_daily WHERE site_id = ? AND day >= ?`,
    )
    .all(siteId, utcDay(since)) as unknown as DailyStat[];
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
        human: 0,
      }
    );
  });
}

function messageTotals(db: Db, siteId: string, since: number) {
  const totals = db
    .prepare(
      `SELECT count(DISTINCT session_id) FILTER (WHERE mode IS NOT 'notice') AS conversations,
              count(*) FILTER (WHERE rating = 1) AS positive,
              count(*) FILTER (WHERE rating = -1) AS negative,
              count(first_token_ms) AS timed
       FROM messages WHERE site_id = ? AND created_at >= ?`,
    )
    .get(siteId, since) as { conversations: number; positive: number; negative: number; timed: number };
  const median = db
    .prepare(
      `SELECT first_token_ms AS ms FROM messages
       WHERE site_id = ? AND created_at >= ? AND first_token_ms IS NOT NULL
       ORDER BY first_token_ms LIMIT 1 OFFSET ?`,
    )
    .get(siteId, since, Math.floor(totals.timed / 2)) as { ms: number } | undefined;
  const { conversations, positive, negative } = totals;
  return { conversations, positive, negative, medianFirstTokenMs: median?.ms ?? null };
}

function leadTotals(db: Db, siteId: string, since: number) {
  return db
    .prepare(
      // A visitor can leave contact details twice, and ask about prices only in the message that goes with them.
      `WITH lead AS (SELECT coalesce(session_id, id) AS visitor FROM contacts
                     WHERE site_id = ?1 AND created_at >= ?2 AND lead = 1)
       SELECT (SELECT count(*) FROM (SELECT session_id FROM messages
                                     WHERE site_id = ?1 AND created_at >= ?2 AND interest = 1
                                     UNION SELECT visitor FROM lead)) AS interested,
              (SELECT count(*) FROM lead) AS leads,
              (SELECT count(DISTINCT visitor) FROM lead) AS leadVisitors`,
    )
    .get(siteId, since) as { interested: number; leads: number; leadVisitors: number };
}

function topPages(db: Db, siteId: string, since: number): AdminOverview['topPages'] {
  return db
    .prepare(
      `SELECT page_url AS url, coalesce(max(page_title), '') AS title, count(*) AS questions FROM messages
       WHERE site_id = ? AND created_at >= ? AND role = 'user' AND mode IS NULL AND page_url IS NOT NULL
       GROUP BY page_url ORDER BY questions DESC, url LIMIT 8`,
    )
    .all(siteId, since) as unknown as AdminOverview['topPages'];
}
