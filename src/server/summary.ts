import type { Lang, SummaryNumbers } from '../shared/api.ts';
import { createWebhook, type Delivery } from './chat/webhook.ts';
import type { Services, Site } from './contracts.ts';
import type { Db } from './db/index.ts';
import type { PeopleHost } from './extension/people.ts';
import { listGaps } from './routes/admin-conversations.ts';
import { teamLanguage } from './team-language.ts';
import { utcDay } from './usage.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LOOK_EVERY_MS = 10 * 60_000;
/** Monday morning in Asia, in the night in Europe, on Sunday evening in America. */
const FROM_HOUR = 1;
/** The Monday that was dealt with last. */
const SENT_KEY = 'summary.sent';

/** The Monday whose summaries are due, or null. A server that was off on Monday catches up on Tuesday. */
export function dueMonday(now: number): string | null {
  const date = new Date(now);
  const weekday = date.getUTCDay();
  const isDue = (weekday === 1 && date.getUTCHours() >= FROM_HOUR) || weekday === 2;
  return isDue ? utcDay(now - (weekday - 1) * DAY) : null;
}

/** What happened on the seven days before `until`, which is a day in UTC like all the counters. */
export function summarize(db: Db, site: Site, until: string): SummaryNumbers {
  const end = Date.parse(until);
  const start = end - 7 * DAY;
  const count = (from: number, to: number) =>
    db
      .prepare(
        `SELECT coalesce(sum(questions), 0) AS questions, coalesce(sum(answered), 0) AS answered
         FROM usage_daily WHERE site_id = ? AND day >= ? AND day < ?`,
      )
      .get(site.id, utcDay(from), utcDay(to)) as { questions: number; answered: number };
  const { questions, answered } = count(start, end);
  const { leads, open } = db
    .prepare(
      `SELECT count(*) AS leads, count(*) FILTER (WHERE read = 0) AS open FROM contacts
       WHERE site_id = ? AND lead = 1 AND created_at >= ? AND created_at < ?`,
    )
    .get(site.id, start, end) as { leads: number; open: number };
  const gap = listGaps(db, site.id, 'open', 100).find(({ lastAt }) => lastAt >= start && lastAt < end);
  return {
    from: utcDay(start),
    to: utcDay(end - DAY),
    questions,
    answered: Math.min(answered, questions),
    previousQuestions: count(start - 7 * DAY, start).questions,
    leads,
    openLeads: open,
    topGap: gap?.question ?? null,
  };
}

/**
 * While nobody knows what the team reads: the language the website is set to. Otherwise that of most visitors, and without any,
 * that of its name.
 */
export function languageOf(db: Db, site: Site): Lang {
  const { lang } = site.settings.appearance;
  if (lang !== 'auto') return lang;
  const row = db
    .prepare(
      `SELECT lang FROM (SELECT lang FROM sessions WHERE site_id = ? ORDER BY created_at DESC LIMIT 200)
       GROUP BY lang ORDER BY count(*) DESC LIMIT 1`,
    )
    .get(site.id) as { lang: string } | undefined;
  if (row) return row.lang === 'zh' ? 'zh' : 'en';
  return /[\u3400-\u9fff]/.test(site.name) ? 'zh' : 'en';
}

type Deps = Pick<Services, 'config' | 'db' | 'sites'> & PeopleHost;

const readsIn = (deps: Omit<Deps, 'sites'>, site: Site): Lang =>
  teamLanguage(deps, site) ?? languageOf(deps.db, site);

/** Sends the last seven days at once: shows the owner what arrives, and whether it arrives. */
export function createTrialSummary(deps: Omit<Deps, 'sites'>) {
  const webhook = createWebhook(deps);
  return (site: Site): Promise<Delivery> => {
    const numbers = summarize(deps.db, site, utcDay(Date.now() + DAY));
    return webhook.summary(site, numbers, readsIn(deps, site), 'trial');
  };
}

/** Sends every website's summary on Mondays. Returns a function that stops it. */
export function startSummaries(deps: Deps): () => void {
  const { db, log, sites } = deps;
  const webhook = createWebhook(deps);
  const look = async () => {
    const monday = dueMonday(Date.now());
    if (!monday) return;
    const sent = db.prepare('SELECT value FROM kv WHERE key = ?').get(SENT_KEY) as
      | { value: string }
      | undefined;
    if (sent?.value === monday) return;
    // First the note, then the messages: none at all is better than the same one again and again.
    db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SENT_KEY, monday);
    for (const site of sites.list()) {
      const { webhookUrl, weekly } = site.settings.behavior;
      if (!webhookUrl || !weekly) continue;
      const summary = summarize(db, site, monday);
      // A week without visitors is no news.
      if (summary.questions || summary.leads) {
        await webhook.summary(site, summary, readsIn(deps, site), 'weekly');
      }
    }
  };
  const run = () => look().catch((err) => log.error('The weekly summary failed', { error: String(err) }));
  void run();
  const timer = setInterval(run, LOOK_EVERY_MS);
  return () => clearInterval(timer);
}
