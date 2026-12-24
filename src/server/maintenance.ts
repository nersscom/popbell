import { setImmediate } from 'node:timers/promises';
import type { Logger, SiteStore } from './contracts.ts';
import type { Db } from './db/index.ts';
import type { Extension } from './extension/index.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Small batches keep the database free for visitors while a large backlog is deleted. */
const BATCH = 200;
const AUDIT_DAYS = 180;
/** A program that has not looked in for so long starts afresh. */
const EVENT_DAYS = 90;
/** A busy team stays far below it. */
const MAX_AUDIT_ROWS = 50_000;
/** For each API key, so that a busy one pushes out neither what people did nor what other keys did. */
const MAX_AUDIT_ROWS_OF_KEY = 10_000;

/** Answers that a crash cut off will never finish. Call once, before serving. */
export function closeInterruptedAnswers(db: Db): void {
  db.exec("UPDATE messages SET status = 'error' WHERE status = 'streaming'");
}

/** Deletes what is older than each site's retention period, and records that have served their purpose. */
export async function deleteExpired(
  db: Db,
  sites: Pick<SiteStore, 'list'>,
  now = Date.now(),
): Promise<number> {
  let deleted = 0;
  const purge = async (table: string, condition: string, ...args: (string | number)[]) => {
    const statement = db.prepare(
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${condition} LIMIT ${BATCH})`,
    );
    for (;;) {
      const { changes } = statement.run(...args);
      deleted += Number(changes);
      if (Number(changes) < BATCH) return;
      await setImmediate();
    }
  };
  for (const site of sites.list()) {
    const cutoff = now - site.settings.privacy.retentionDays * DAY;
    await purge('sessions', 'site_id = ? AND last_active_at < ?', site.id, cutoff);
    await purge('contacts', 'site_id = ? AND created_at < ?', site.id, cutoff);
    await purge('gaps', 'site_id = ? AND last_at < ?', site.id, cutoff);
    await purge('answer_cache', 'site_id = ? AND kb_version <> ?', site.id, site.kbVersion);
  }
  await purge('answer_cache', 'created_at < ?', now - 30 * DAY);
  await purge('crawl_jobs', "started_at < ? AND json_extract(data, '$.status') <> 'running'", now - 30 * DAY);
  await purge('admin_sessions', 'expires_at < ?', now);
  await purge('audit', 'at < ?', now - AUDIT_DAYS * DAY);
  await purge('events', 'at < ?', now - EVENT_DAYS * DAY);
  const recorded = db.prepare('SELECT DISTINCT key_id AS id FROM audit').all() as { id: string }[];
  for (const { id } of recorded) {
    await purge(
      'audit',
      'key_id = ?1 AND at < (SELECT at FROM audit WHERE key_id = ?1 ORDER BY at DESC LIMIT 1 OFFSET ?2)',
      id,
      id ? MAX_AUDIT_ROWS_OF_KEY : MAX_AUDIT_ROWS,
    );
  }
  return deleted;
}

/** Runs now and every hour. Returns a function that stops it. */
export function startMaintenance(
  db: Db,
  sites: SiteStore,
  log: Logger,
  extension: () => Extension | null = () => null,
): () => void {
  const run = () =>
    deleteExpired(db, sites)
      .then(
        (deleted) => deleted > 0 && log.info('Deleted expired records', { deleted }),
        (err) => log.error('Cleaning up failed', { error: String(err) }),
      )
      .then(() => extension()?.tidy?.(Date.now()));
  void run();
  const timer = setInterval(run, HOUR);
  return () => clearInterval(timer);
}
