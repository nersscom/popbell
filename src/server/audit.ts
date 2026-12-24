import type { ApiKey, AuditEntry, Page } from '../shared/api.ts';
import type { StaffUser } from './contracts.ts';
import type { Db } from './db/index.ts';
import { newId } from './security/crypto.ts';

/** Everything that is recorded. The console has words for each. */
export const AUDIT_ACTIONS = [
  'login',
  /** Several wrong passwords in a row. */
  'login.failed',
  'password.change',
  /** With a link from an owner. */
  'password.reset',
  'user.invite',
  'user.link',
  'user.join',
  'user.update',
  'user.role.owner',
  'user.role.editor',
  'user.role.agent',
  'user.disable',
  'user.enable',
  'user.delete',
  'site.create',
  'site.update',
  'site.delete',
  'identity.view',
  'identity.rotate',
  'verify.update',
  'model.update',
  'document.create',
  'document.update',
  'document.delete',
  'crawl.start',
  'crawl.cancel',
  'faq.create',
  'faq.update',
  'faq.import',
  'faq.delete',
  /** An unanswered question was marked as done, dismissed or opened again. */
  'gap.update',
  'prep.start',
  'prep.stop',
  'prep.decide',
  'prep.source',
  /** Somebody may be asked for by visitors, or no longer. */
  'live.on',
  'live.off',
  /** Somebody answers in place of the assistant. */
  'conversation.claim',
  'conversation.block',
  'conversation.unblock',
  'conversation.delete',
  'contact.delete',
  'conversations.export',
  'contacts.export',
  'faqs.export',
  'backup',
  /** Something of an add-on was changed. */
  'extension.change',
  'key.create',
  'key.update',
  'key.delete',
  /** Used from an address that is not allowed. */
  'key.refused',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const MAX_TARGET = 200;
/** A key that does the same to the same thing again within this time gets no further line. */
const SAME_FOR_MS = 3_600_000;

type Named = Pick<StaffUser, 'login' | 'name'>;

/** An account as the target of an entry. */
export const accountName = ({ name, login }: Named): string =>
  name && name !== login ? `${name} (${login})` : login;

/**
 * `user` is null when nobody is signed in. Never pass a password, a key or a visitor's words as the target.
 * `key`: the API key that acted in place of this person.
 */
export function record(
  db: Db,
  user: Named | null,
  action: AuditAction,
  target = '',
  key: Pick<ApiKey, 'id' | 'name'> | null = null,
): void {
  const now = Date.now();
  const what = target.length > MAX_TARGET ? `${target.slice(0, MAX_TARGET - 1)}…` : target;
  // A program can repeat a request without end. Its lines must not push out what it did before.
  if (key) {
    const same = db.prepare('SELECT 1 FROM audit WHERE key_id = ? AND action = ? AND target = ? AND at > ?');
    if (same.get(key.id, action, what, now - SAME_FOR_MS)) return;
  }
  db.prepare(
    `INSERT INTO audit (id, at, user_name, user_login, action, target, key_name, key_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId('audit'),
    now,
    user ? user.name || user.login : '',
    user?.login ?? '',
    action,
    what,
    key?.name ?? '',
    key?.id ?? '',
  );
}

export function listAudit(db: Db, offset: number, limit: number): Page<AuditEntry> {
  const items = db
    .prepare(
      `SELECT id, at, user_name AS user, user_login AS login, action, target, key_name AS key
       FROM audit
       ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as unknown as AuditEntry[];
  const { total } = db.prepare('SELECT count(*) AS total FROM audit').get() as { total: number };
  return { items, total };
}
