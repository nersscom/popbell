import { describe, expect, it } from 'vitest';
import { closeAll } from '../../../src/server/close.ts';
import type { Logger } from '../../../src/server/contracts.ts';
import { openDb, tx } from '../../../src/server/db/index.ts';

describe('a transaction that SQLite has ended itself', () => {
  it('reports the real reason, and leaves the database usable', () => {
    const db = openDb(':memory:');
    db.exec("CREATE TABLE t (a UNIQUE); INSERT INTO t VALUES ('x')");
    // As a full disk does, this rolls back the whole transaction and not only the statement.
    const insert = () => db.exec("INSERT OR ROLLBACK INTO t VALUES ('x')");
    expect(() => tx(db, insert)).toThrow('UNIQUE constraint failed: t.a');
    tx(db, () => db.exec("INSERT INTO t VALUES ('y')"));
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 2 });
    db.close();
  });

  it('is rolled back as usual when the code throws', () => {
    const db = openDb(':memory:');
    db.exec('CREATE TABLE t (a)');
    const fail = () => {
      db.exec('INSERT INTO t VALUES (1)');
      throw new Error('stop');
    };
    expect(() => tx(db, fail)).toThrow('stop');
    expect(db.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 0 });
    db.close();
  });
});

describe('closeAll', () => {
  it('waits for every part and only logs what fails, so that the database can be closed', async () => {
    const logged: unknown[] = [];
    const log: Logger = { info() {}, warn() {}, error: (msg, more) => logged.push([msg, more]) };
    let isClosed = false;
    const slow = {
      async close() {
        await new Promise((resolve) => setTimeout(resolve, 20));
        isClosed = true;
      },
    };
    const broken = {
      async close() {
        throw new Error('disk full');
      },
    };
    await closeAll(log, { broken, slow, trial: undefined });
    expect(isClosed).toBe(true);
    expect(logged).toEqual([['closing failed', { part: 'broken', error: 'Error: disk full' }]]);
  });
});
