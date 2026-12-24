import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startCheckpoints } from '../../../src/server/db/checkpoints.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import { setup, silent, until } from './helpers.ts';

/** Long enough that writing all passages takes far more than one turn. */
const FILLER = Array.from({ length: 150 }, (_, i) => `filler${i * 7919}`).join(' ');
const text = (word: string, paragraphs: number) => ({
  kind: 'page' as const,
  url: 'https://www.yunzhou.example/long',
  title: 'Long page',
  content: Array.from(
    { length: paragraphs },
    (_, i) => `## Part ${i}\n\nThe ${word} number ${i}. ${FILLER}`,
  ).join('\n\n'),
});
const count = (db: Db, table: string) =>
  (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

afterEach(() => vi.restoreAllMocks());

describe('storing a long page', () => {
  it('spreads the work over many turns, and shows the old text until the new one is complete', async () => {
    const { knowledge, site, db } = setup();
    // A turn is limited by time. With a clock that moves on by itself, the speed of the machine does not matter.
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now++);
    /** The most index entries that came or went in one turn, and which texts were there. */
    const watch = async (saving: Promise<unknown>) => {
      let isDone = false;
      void saving.then(() => {
        isDone = true;
      });
      let words = count(db, 'chunks_fts');
      let largest = 0;
      const seen = new Set<string>();
      while (!isDone) {
        await nextTurn();
        const current = count(db, 'chunks_fts');
        largest = Math.max(largest, Math.abs(current - words));
        words = current;
        const { old, fresh } = db
          .prepare(
            `SELECT count(*) FILTER (WHERE text LIKE '%grinder%') AS old,
              count(*) FILTER (WHERE text LIKE '%roaster%') AS fresh FROM chunks`,
          )
          .get() as { old: number; fresh: number };
        seen.add(`${old} ${fresh}`);
      }
      return { largest, seen: [...seen] };
    };
    const first = await watch(knowledge.upsert(site.id, text('grinder', 250)));
    expect(first.seen).toEqual(['0 0', '250 0']);
    expect(first.largest).toBeLessThan(20);
    const second = await watch(knowledge.upsert(site.id, text('roaster', 250)));
    expect(second.seen).toEqual(['250 0', '0 250']);
    expect(count(db, 'chunks_fts')).toBe(250);
    expect((await knowledge.search(site.id, { text: 'roaster number 77' }))[0]?.text).toContain('77');
    expect(await knowledge.search(site.id, { text: 'grinder' })).toEqual([]);
  });

  it('finds nothing of a page that is not stored completely', async () => {
    const { knowledge, site, db } = setup();
    await knowledge.upsert(site.id, text('grinder', 3));
    db.exec(
      `CREATE TRIGGER full BEFORE INSERT ON chunks WHEN new.ord = 5 BEGIN SELECT RAISE(FAIL, 'disk full'); END`,
    );
    await expect(knowledge.upsert(site.id, text('roaster', 10))).rejects.toThrow('disk full');
    expect([count(db, 'chunks'), count(db, 'chunks_fts')]).toEqual([3, 3]);
    expect(await knowledge.search(site.id, { text: 'grinder' })).not.toEqual([]);
    expect(await knowledge.search(site.id, { text: 'roaster' })).toEqual([]);
  });

  it('ignores words that a crash has left behind, and removes them at the next start', async () => {
    const { knowledge, site, db } = setup();
    await knowledge.upsert(site.id, text('grinder', 3));
    db.exec(
      `INSERT INTO chunks_fts (title, heading, body) SELECT title, heading, 'leftover' FROM chunks_fts`,
    );
    expect(await knowledge.search(site.id, { text: 'leftover' })).toEqual([]);
    setup({ db });
    expect(count(db, 'chunks_fts')).toBe(3);
  });
});

it('copies the write-ahead log into the database in a thread', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'popbell-checkpoints-'));
  try {
    const file = join(dir, 'knowledge.db');
    const db = openDb(file);
    const limit = () => Object.values(db.prepare('PRAGMA wal_autocheckpoint').get()!)[0];
    const stop = startCheckpoints(db, file, silent, 20);
    await until(() => limit() === 25_000, 'the thread');
    const before = statSync(file).size;
    db.prepare("INSERT INTO kv VALUES ('large', ?)").run('x'.repeat(200_000));
    await until(() => statSync(file).size > before + 200_000, 'the copy');
    await stop();
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
