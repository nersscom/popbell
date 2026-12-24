import type { Usage } from './contracts.ts';
import type { Db } from './db/index.ts';
import { isPassing } from './db/retries.ts';

const COLUMNS = [
  'questions',
  'answered',
  'faq',
  'cache',
  'llm',
  'extractive',
  'blocked',
  'tokens',
  'human',
  'prep_tokens',
] as const;

export function utcDay(time = Date.now()): string {
  return new Date(time).toISOString().slice(0, 10);
}

type Delta = Parameters<Usage['add']>[1];

export function createUsage(db: Db): Usage {
  // Selecting from sites makes this a no-op for an answer that finishes after its site was deleted.
  const add = db.prepare(`
    INSERT INTO usage_daily (site_id, day, ${COLUMNS.join(', ')})
    SELECT id, ?, ${COLUMNS.map(() => '?').join(', ')} FROM sites WHERE id = ?
    ON CONFLICT (site_id, day) DO UPDATE SET ${COLUMNS.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')}
  `);
  const read = db.prepare(
    'SELECT questions, tokens, prep_tokens AS prepTokens FROM usage_daily WHERE site_id = ? AND day = ?',
  );
  /** What a full disk has kept from being counted. Nobody goes without an answer because of it. */
  const owed = new Map<string, { siteId: string; day: string; delta: Delta }>();

  function settle(): void {
    for (const [key, { siteId, day, delta }] of owed) {
      try {
        add.run(day, ...COLUMNS.map((c) => Math.round(delta[c] ?? 0)), siteId);
      } catch (err) {
        if (isPassing(err)) return;
        owed.delete(key);
        throw err;
      }
      owed.delete(key);
    }
  }

  return {
    add(siteId, delta) {
      const day = utcDay();
      const key = `${day} ${siteId}`;
      const sum: Delta = { ...owed.get(key)?.delta };
      for (const c of COLUMNS) if (delta[c]) sum[c] = (sum[c] ?? 0) + delta[c];
      owed.set(key, { siteId, day, delta: sum });
      settle();
    },
    today(siteId) {
      if (owed.size > 0) settle();
      const row = read.get(siteId, utcDay()) as ReturnType<Usage['today']> | undefined;
      return row ? { ...row } : { questions: 0, tokens: 0, prepTokens: 0 };
    },
  };
}
