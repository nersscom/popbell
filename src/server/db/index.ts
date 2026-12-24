import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from './schema.ts';

export type Db = DatabaseSync;

/**
 * Whether this Node's SQLite can do what the queries here need: full-text search (missing before 22.16) and numbered
 * parameters bound by position (broken before 22.20, and in 24 before 24.7).
 */
export function sqliteIsUsable(): boolean {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE VIRTUAL TABLE probe USING fts5(x)');
    db.prepare('SELECT ?1, ?2, ?1').get('a', 'b');
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/** Opens (and migrates) the database. Pass ":memory:" in tests. */
export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;',
  );
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = user_version; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

/** Runs fn in a transaction. fn must be synchronous. Nested calls join the outer transaction. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    // SQLite may have rolled back already, on a full disk for example. Doing it again would hide the reason.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}
