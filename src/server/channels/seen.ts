import type { Channel, ChannelSeen } from '../../shared/api.ts';
import { type Db, tx } from '../db/index.ts';

const HOUR = 3_600_000;
/** Per site and channel. With "https://*.example.com" allowed, a script could make up any number of websites. */
const MAX_SOURCES = 50;

/** Where a visitor's request comes from. */
export interface Origin {
  channel: Channel;
  /** The website's origin, the AppID, or empty for the chat page. */
  source: string;
}

/** Notes that the assistant was opened there, at most once an hour. */
export function recordSeen(db: Db, siteId: string, { channel, source }: Origin, now = Date.now()): void {
  const known = db
    .prepare('SELECT last_at AS lastAt FROM channels_seen WHERE site_id = ? AND channel = ? AND source = ?')
    .get(siteId, channel, source) as { lastAt: number } | undefined;
  if (known && now - known.lastAt < HOUR) return;
  tx(db, () => {
    db.prepare(
      `INSERT INTO channels_seen (site_id, channel, source, first_at, last_at) VALUES (?1, ?2, ?3, ?4, ?4)
       ON CONFLICT DO UPDATE SET last_at = excluded.last_at`,
    ).run(siteId, channel, source, now);
    if (known) return;
    db.prepare(
      `DELETE FROM channels_seen WHERE site_id = ?1 AND channel = ?2 AND source NOT IN (
         SELECT source FROM channels_seen WHERE site_id = ?1 AND channel = ?2 ORDER BY last_at DESC LIMIT ?3)`,
    ).run(siteId, channel, MAX_SOURCES);
  });
}

export function listSeen(db: Db, siteId: string): ChannelSeen[] {
  return db
    .prepare(
      `SELECT channel, source, first_at AS firstAt, last_at AS lastAt FROM channels_seen
       WHERE site_id = ? ORDER BY last_at DESC, channel, source`,
    )
    .all(siteId) as unknown as ChannelSeen[];
}
