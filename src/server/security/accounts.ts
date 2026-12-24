import type { AdminUser, Invitation, Role, UserInput, UserPatch } from '../../shared/api.ts';
import { type Config, HttpError, type StaffUser } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { newId, sha256Hex } from './crypto.ts';
import { checkPasswordSync, hashPasswordSync } from './password.ts';

/** The account of whoever installed the server. POPBELL_ADMIN_PASSWORD belongs to it. */
export const FIRST_OWNER = 'usr_owner';
const FIRST_LOGIN = 'admin';
const INVITATION_MS = 7 * 86_400_000;
const MAX_USERS = 200;
const ROLES: readonly Role[] = ['owner', 'editor', 'agent'];

/** Who has a password to sign in with. */
const ACTIVE = 'disabled = 0 AND password IS NOT NULL';

export interface Accounts {
  /** Owners first, then by age. */
  list(): AdminUser[];
  /** Throws HttpError(not_found). */
  get(id: string): AdminUser;
  create(input: Partial<Record<keyof UserInput, unknown>>): Invitation;
  update(id: string, change: Partial<Record<keyof UserPatch, unknown>>, by: StaffUser): AdminUser;
  /** A new one-time link. The password keeps working until the link is used; earlier links stop at once. */
  invite(id: string): Invitation;
  remove(id: string, by: StaffUser): void;
}

interface UserRow {
  id: string;
  login: string;
  name: string;
  role: Role;
  disabled: number;
  pending: number;
  createdAt: number;
  lastLoginAt: number | null;
}

const COLUMNS = `id, login, name, role, disabled, password IS NULL AS pending, created_at AS createdAt,
  last_login_at AS lastLoginAt`;

const badRequest = (message: string) => new HttpError(400, 'bad_request', message);
const conflict = (message: string) => new HttpError(409, 'conflict', message);

/** One spelling for what may look the same: "Ｗang", "WANG" and " wang". */
export const normalLogin = (value: unknown): string =>
  typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().slice(0, 200) : '';

function cleanLogin(value: unknown): string {
  const login = normalLogin(value);
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}._@+-]{0,59}$/u.test(login)) {
    throw badRequest('login needs 1 to 60 letters, digits or . _ @ + - and starts with a letter or digit');
  }
  return login;
}

/** Visitors see it, so it stays on one line. */
export function cleanName(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('name must be text');
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
    .slice(0, 40)
    .trim();
}

export function cleanRole(value: unknown): Role {
  if (!ROLES.includes(value as Role)) throw badRequest(`role must be one of ${ROLES.join(', ')}`);
  return value as Role;
}

/**
 * Applies POPBELL_ADMIN_PASSWORD to the first owner's account, and brings that account back if it is missing, disabled or
 * demoted: whoever controls the server's environment can always get in. Ends its sessions, because whoever knew the
 * old password may still be signed in.
 */
export function applyServerPassword(db: Db, password: string): void {
  const now = db.prepare('SELECT password, role, disabled FROM users WHERE id = ?').get(FIRST_OWNER) as
    | { password: string | null; role: Role; disabled: number }
    | undefined;
  if (now?.password && now.role === 'owner' && !now.disabled && checkPasswordSync(password, now.password)) {
    return;
  }
  const hash = hashPasswordSync(password);
  tx(db, () => {
    if (now) {
      db.prepare(
        `UPDATE users SET password = ?, role = 'owner', disabled = 0, invite_hash = NULL, invite_expires = NULL
         WHERE id = ?`,
      ).run(hash, FIRST_OWNER);
      db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(FIRST_OWNER);
    } else insertFirstOwner(db, hash);
  });
}

export function insertFirstOwner(db: Db, hash: string): void {
  const taken = db.prepare('SELECT 1 FROM users WHERE login = ?');
  let login = FIRST_LOGIN;
  // Someone else may have got the name after the first owner's account was deleted.
  for (let n = 2; taken.get(login); n++) login = `${FIRST_LOGIN}${n}`;
  db.prepare("INSERT INTO users (id, login, role, password, created_at) VALUES (?, ?, 'owner', ?, ?)").run(
    FIRST_OWNER,
    login,
    hash,
    Date.now(),
  );
}

/** How many people can sign in. */
export const countActive = (db: Db): number =>
  (db.prepare(`SELECT count(*) AS n FROM users WHERE ${ACTIVE}`).get() as { n: number }).n;

export function createAccounts(db: Db, config: Pick<Config, 'adminPassword'>): Accounts {
  const find = (id: string): AdminUser => {
    const row = db.prepare(`SELECT ${COLUMNS} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
    if (!row) throw new HttpError(404, 'not_found', 'This account does not exist');
    return toUser(row);
  };

  function refuseTaken(login: string, id = ''): void {
    if (db.prepare('SELECT 1 FROM users WHERE login = ? AND id <> ?').get(login, id)) {
      throw conflict(`The sign-in name "${login}" is already in use`);
    }
  }

  /** For changes after which this person can no longer do what they can do now. */
  function refuseLockout(user: AdminUser, by: StaffUser): void {
    if (user.id === by.id) {
      throw conflict('You cannot disable, remove or demote yourself. Ask another owner.');
    }
    if (user.id === FIRST_OWNER && config.adminPassword) {
      throw conflict('This account belongs to POPBELL_ADMIN_PASSWORD. Remove that setting first.');
    }
    // Two owners may act on each other at the same moment.
    const others = db.prepare(`SELECT 1 FROM users WHERE role = 'owner' AND ${ACTIVE} AND id <> ?`);
    if (user.role === 'owner' && !others.get(user.id)) throw conflict('Someone has to stay owner');
  }

  function invite(id: string): Invitation {
    const user = find(id);
    if (user.disabled) throw conflict('This account is disabled. Enable it first.');
    if (id === FIRST_OWNER && config.adminPassword) {
      throw conflict('The password of this account is set by POPBELL_ADMIN_PASSWORD. Change it there.');
    }
    // 140 random bits. Only the hash is stored.
    const code = newId('join', 28);
    const expiresAt = Date.now() + INVITATION_MS;
    db.prepare('UPDATE users SET invite_hash = ?, invite_expires = ? WHERE id = ?').run(
      sha256Hex(code),
      expiresAt,
      id,
    );
    return { user, code, expiresAt };
  }

  return {
    list: () =>
      (
        db
          .prepare(`SELECT ${COLUMNS} FROM users ORDER BY role <> 'owner', created_at, id LIMIT ?`)
          .all(MAX_USERS) as unknown as UserRow[]
      ).map(toUser),
    get: find,
    invite,

    create(input) {
      const login = cleanLogin(input.login);
      const name = cleanName(input.name ?? '');
      const role = cleanRole(input.role);
      return tx(db, () => {
        const { n } = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
        if (n >= MAX_USERS) throw conflict(`There can be at most ${MAX_USERS} accounts`);
        refuseTaken(login);
        const id = newId('usr');
        db.prepare('INSERT INTO users (id, login, name, role, created_at) VALUES (?, ?, ?, ?, ?)').run(
          id,
          login,
          name,
          role,
          Date.now(),
        );
        return invite(id);
      });
    },

    update(id, change, by) {
      const user = find(id);
      const login = change.login === undefined ? user.login : cleanLogin(change.login);
      const name = change.name === undefined ? user.name : cleanName(change.name);
      const role = change.role === undefined ? user.role : cleanRole(change.role);
      const disabled = change.disabled === undefined ? user.disabled : change.disabled;
      if (typeof disabled !== 'boolean') throw badRequest('disabled must be true or false');
      return tx(db, () => {
        if (role !== user.role || (disabled && !user.disabled)) refuseLockout(user, by);
        refuseTaken(login, id);
        db.prepare('UPDATE users SET login = ?, name = ?, role = ?, disabled = ? WHERE id = ?').run(
          login,
          name,
          role,
          disabled ? 1 : 0,
          id,
        );
        if (disabled) {
          // Otherwise they would work again once the account is enabled.
          db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(id);
          db.prepare('UPDATE users SET invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(id);
        }
        if (role === 'owner' && user.role !== 'owner') {
          // Making the link took no password, because it was not for an owner then.
          db.prepare('UPDATE users SET invite_hash = NULL, invite_expires = NULL WHERE id = ?').run(id);
        }
        return find(id);
      });
    },

    remove(id, by) {
      tx(db, () => {
        refuseLockout(find(id), by);
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
      });
    },
  };
}

const toUser = (row: UserRow): AdminUser => ({
  ...row,
  disabled: row.disabled === 1,
  pending: row.pending === 1,
});
