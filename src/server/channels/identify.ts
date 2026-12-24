import type { VisitorUser } from '../../shared/api.ts';
import { HttpError, type VisitorSession } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { newId } from '../security/crypto.ts';

/** A conversation this recent goes on when its user turns up somewhere else. */
const RECENT_MS = 7 * 86_400_000;

/**
 * The conversation of a user who has signed in, starting from the one the visitor has now:
 * - one of another user is never handed on: this user gets their own latest one, or a new one;
 * - when nothing has been said yet, their latest one goes on here;
 * - otherwise the present one becomes theirs.
 * Whoever blocked one conversation of a user meant the person, so it holds for the others as well.
 *
 * Anybody can send a link with their own identity in it and would then read what the visitor has said so far. Such an
 * identity is refused when the conversation has begun without one. The chat page puts it away before it comes here.
 */
export function identify(
  db: Db,
  { id, siteId }: VisitorSession,
  user: VisitorUser,
  { fromLink = false, now = Date.now() }: { fromLink?: boolean; now?: number } = {},
): VisitorSession {
  return tx(db, () => {
    const isUsed = 'EXISTS (SELECT 1 FROM messages WHERE session_id = s.id) AS isUsed';
    const present = db
      .prepare(`SELECT user_id AS userId, blocked, ${isUsed} FROM sessions s WHERE id = ?`)
      .get(id) as { userId: string | null; blocked: number; isUsed: number };
    if (fromLink && present.userId === null && present.isUsed) {
      throw new HttpError(
        401,
        'unauthorized',
        'A link cannot sign in to a conversation that has begun without it',
      );
    }
    const isForeign = present.userId !== null && present.userId !== user.id;
    const recent = db
      .prepare(
        `SELECT id, ${isUsed} FROM sessions s WHERE site_id = ? AND user_id = ? AND id <> ? AND last_active_at >= ?
         ORDER BY isUsed DESC, last_active_at DESC LIMIT 1`,
      )
      .get(siteId, user.id, id, now - RECENT_MS) as { id: string; isUsed: number } | undefined;

    let own = id;
    if (recent && (isForeign || (recent.isUsed && !present.isUsed && !present.blocked))) own = recent.id;
    else if (isForeign) {
      own = newId('ses');
      db.prepare(
        `INSERT INTO sessions (id, site_id, ip_hash, lang, channel, created_at, last_active_at)
         SELECT ?, site_id, ip_hash, lang, channel, ?, ? FROM sessions WHERE id = ?`,
      ).run(own, now, now, id);
    }
    db.prepare(
      `UPDATE sessions SET user_id = ?1, user_name = ?2, blocked = max(blocked,
         EXISTS (SELECT 1 FROM sessions WHERE site_id = ?3 AND user_id = ?1 AND blocked = 1))
       WHERE id = ?4`,
    ).run(user.id, user.name, siteId, own);
    return { id: own, siteId };
  });
}
