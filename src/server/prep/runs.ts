import type { Lang, PrepRun } from '../../shared/api.ts';
import type { Db } from '../db/index.ts';
import { newId } from '../security/crypto.ts';

const KEEP = 20;

/** A run remembers the language its owner reads, for the ones that start by themselves later. */
export type StoredRun = PrepRun & { lang?: Lang | undefined };

/** The history of runs. The latest one also says where to go on after a restart. */
export function createRuns(db: Db) {
  const latest = db.prepare(
    'SELECT data FROM prep_runs WHERE site_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1',
  );
  const done = db.prepare(
    `SELECT 1 FROM prep_runs WHERE site_id = ? AND data LIKE '%"status":"done"%' LIMIT 1`,
  );
  // Selecting from sites makes this a no-op for a site that was deleted while the run was going on.
  const insert = db.prepare(
    'INSERT INTO prep_runs (id, site_id, data, started_at) SELECT ?, id, ?, ? FROM sites WHERE id = ?',
  );
  const update = db.prepare('UPDATE prep_runs SET data = ? WHERE id = ?');
  const prune = db.prepare(`
    DELETE FROM prep_runs WHERE site_id = ?1
      AND id NOT IN (SELECT id FROM prep_runs WHERE site_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT ${KEEP})
      AND id NOT IN (SELECT id FROM prep_runs WHERE site_id = ?1 AND data LIKE '%"status":"done"%'
        ORDER BY started_at DESC LIMIT 1)`);

  return {
    latest(siteId: string): StoredRun | null {
      const row = latest.get(siteId) as { data: string } | undefined;
      return row ? JSON.parse(row.data) : null;
    },
    /** Whether the owner has let it work through once. Only then does it go on by itself. */
    hasFinishedOnce: (siteId: string): boolean => done.get(siteId) !== undefined,
    create(siteId: string, trigger: PrepRun['trigger'], lang: Lang | undefined): StoredRun {
      const run: StoredRun = {
        id: newId('run'),
        status: 'running',
        trigger,
        lang,
        stage: 'reading',
        documents: { done: 0, total: 0 },
        questions: { done: 0, total: 0 },
        published: 0,
        needsYou: 0,
        withdrawn: 0,
        tokens: 0,
        error: null,
        startedAt: Date.now(),
        finishedAt: null,
      };
      insert.run(run.id, JSON.stringify(run), run.startedAt, siteId);
      prune.run(siteId);
      return run;
    },
    save: (run: PrepRun): void => void update.run(JSON.stringify(run), run.id),
  };
}

export type Runs = ReturnType<typeof createRuns>;
