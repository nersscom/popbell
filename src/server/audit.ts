import type { AuditEntry, Page } from '../shared/api.ts';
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
  'document.delete',
  'crawl.start',
  'faq.create',
  'faq.import',
  'faq.delete',
  'prep.decide',
  'prep.source',
  'conversation.delete',
  'contact.delete',
  'conversations.export',
  'contacts.export',
  'faqs.export',
  'backup',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const MAX_TARGET = 200;

type Named = Pick<StaffUser, 'login' | 'name'>;

/** An account as the target of an entry. */
export const accountName = ({ name, login }: Named): string =>
  name && name !== login ? `${name} (${login})` : login;

/** `user` is null when nobody is signed in. Never pass a password, a key or a visitor's words as the target. */
export function record(db: Db, user: Named | null, action: AuditAction, target = ''): void {
  db.prepare(
    'INSERT INTO audit (id, at, user_name, user_login, action, target) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    newId('audit'),
    Date.now(),
    user ? user.name || user.login : '',
    user?.login ?? '',
    action,
    target.length > MAX_TARGET ? `${target.slice(0, MAX_TARGET - 1)}…` : target,
  );
}

export function listAudit(db: Db, offset: number, limit: number): Page<AuditEntry> {
  const items = db
    .prepare(
      `SELECT id, at, user_name AS user, user_login AS login, action, target FROM audit
       ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as unknown as AuditEntry[];
  const { total } = db.prepare('SELECT count(*) AS total FROM audit').get() as { total: number };
  return { items, total };
}
