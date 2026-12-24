import { randomBytes } from 'node:crypto';
import type { InvitedUser } from '../../shared/api.ts';
import { record } from '../audit.ts';
import { type Config, HttpError, type StaffUser } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import {
  type Accounts,
  applyServerPassword,
  countActive,
  createAccounts,
  FIRST_OWNER,
  insertFirstOwner,
  normalLogin,
} from './accounts.ts';
import { networkOf } from './address.ts';
import { deriveKey, hmac, newId, safeEqual, sha256Hex } from './crypto.ts';
import { SlidingWindow } from './limiter.ts';
import { checkPassword, decoyHash, hashPassword, newPassword } from './password.ts';

const SESSION_TTL_MS = 7 * 86_400_000;
const BROWSER_TTL_MS = 180 * 86_400_000;
const HOUR_MS = 3_600_000;
/** So many wrong passwords in a row are worth an entry in the activity record. */
const SUSPICIOUS = 5;

export interface AdminSession {
  /** Cookie value. Only its hash is stored. */
  cookie: string;
  csrf: string;
  expiresAt: number;
  browser: BrowserCookie;
  user: StaffUser;
}

/**
 * Proves that someone signed in to this account with its current password from this browser before. Such a browser has
 * its own count of wrong passwords, so a flood of guesses from elsewhere cannot keep people out.
 */
export interface BrowserCookie {
  value: string;
  expiresAt: number;
}

export interface LoginInput {
  /** May be left out while only one person can sign in. */
  login: unknown;
  password: unknown;
  ip: string;
  /** The browser cookie of an earlier sign-in. */
  browser?: string;
}

export interface AdminAuth {
  /** Non-null until the first password is set. Printed to the server log, so only the operator can claim the server. */
  readonly setupToken: string | null;
  /** Whether a password alone is not enough to tell who signs in. */
  readonly needsLogin: boolean;
  readonly accounts: Accounts;
  setup(token: unknown, password: unknown): Promise<AdminSession>;
  login(input: LoginInput): Promise<AdminSession>;
  /** Null once the session has expired or its account is disabled or gone. The role is the current one. */
  verify(cookie: string | undefined): { csrf: string; user: StaffUser } | null;
  logout(cookie: string): void;
  /** Ends every other session of this person and makes all their other browsers unknown. */
  changePassword(cookie: string, current: unknown, next: unknown): Promise<BrowserCookie>;
  /**
   * Asks a signed-in person for the own password again. Throws HttpError(unauthorized), also when the account was
   * switched off or got another role in the meantime.
   */
  confirm(cookie: string, password: unknown): Promise<void>;
  /** Whom an unused code was made for. */
  invitation(code: unknown, ip: string): InvitedUser;
  /** Sets the password and signs in. The code works once; other sessions of the account end. */
  join(code: unknown, password: unknown, ip: string): Promise<AdminSession>;
}

interface Account extends StaffUser {
  password: string;
}

const ACCOUNT =
  'SELECT id, login, name, role, password FROM users WHERE disabled = 0 AND password IS NOT NULL';

export function createAdminAuth(db: Db, config: Pick<Config, 'adminPassword' | 'secret'>): AdminAuth {
  const browserKey = deriveKey(config.secret, 'known-browser');
  const accounts = createAccounts(db, config);
  const decoy: Account = { id: '', login: '', name: '', role: 'agent', password: decoyHash() };
  /** Per address, network, known browser or session. */
  const attempts = new SlidingWindow(15 * 60_000, 10_000);
  const allAttempts = new SlidingWindow(60_000);
  /** Wrong passwords in a row for each account; unknown names share one entry. */
  const failures = new Map<string, { count: number; until: number }>();

  if (config.adminPassword) applyServerPassword(db, config.adminPassword);
  const { n: users } = db.prepare('SELECT count(*) AS n FROM users').get() as { n: number };
  let setupToken = users ? null : newId('setup', 24);

  // ------------------------------------------------------------- known browsers

  /** The password hash is part of the signature: a new password makes every old cookie of this account worthless. */
  const signBrowser = (head: string, account: Account) =>
    hmac(browserKey, `${head}|${account.id}|${account.password}`).toString('base64url');

  function rememberBrowser(account: Account): BrowserCookie {
    const expiresAt = Date.now() + BROWSER_TTL_MS;
    const head = `${newId('browser')}.${expiresAt.toString(36)}`;
    return { value: `${head}.${signBrowser(head, account)}`, expiresAt };
  }

  /** The id of a browser that this account has used, or null. */
  function knownBrowser(cookie: string | undefined, account: Account): string | null {
    if (!cookie || cookie.length > 200) return null;
    const cut = cookie.lastIndexOf('.');
    const head = cookie.slice(0, Math.max(0, cut));
    if (!safeEqual(cookie.slice(cut + 1), signBrowser(head, account))) return null;
    const [id = '', expiry = ''] = head.split('.');
    return Number.parseInt(expiry, 36) > Date.now() ? id : null;
  }

  // ------------------------------------------------------------- counting attempts

  type Counter = [window: SlidingWindow, key: string, limit: number];

  function hit(counters: Counter[]): void {
    const wait = Math.max(...counters.map(([window, key, limit]) => window.retryAfter(key, limit)));
    if (wait > 0) {
      throw new HttpError(429, 'rate_limited', 'Too many attempts. Try again later.', { retryAfter: wait });
    }
    for (const [window, key] of counters) window.hit(key);
  }

  /**
   * Counts the attempt before the slow comparison, so that parallel guesses cannot slip through. Success clears the
   * first counter, which belongs to this account. The shared ones only forget this attempt: otherwise anyone with an
   * account could guess the passwords of others without end by signing in in between.
   */
  async function requirePassword(password: unknown, account: Account, counters: Counter[]): Promise<void> {
    hit(counters);
    if (!(await checkPassword(password, account.password))) {
      throw new HttpError(401, 'unauthorized', 'Wrong password');
    }
    const [own, ...shared] = counters;
    own![0].reset(own![1]);
    for (const [window, key] of shared) window.release(key);
  }

  function sharedCounters(ip: string): Counter[] {
    const network = networkOf(ip);
    return [
      [attempts, ip, 30],
      ...(network ? [[attempts, network, 30] satisfies Counter] : []),
      [allAttempts, 'all', 60],
    ];
  }

  /** Once per hour and account, so that a flood of guesses cannot fill the record. */
  function noteFailure(account: Account): void {
    const now = Date.now();
    const streak = failures.get(account.id);
    const { count, until } = streak && streak.until > now ? streak : { count: 0, until: now + HOUR_MS };
    failures.set(account.id, { count: count + 1, until });
    if (count + 1 === SUSPICIOUS) record(db, null, 'login.failed', account.login);
  }

  // ------------------------------------------------------------- sessions

  const readSession = db.prepare(
    `SELECT s.csrf, u.id, u.login, u.name, u.role FROM admin_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
  );

  function openSession(id: string): AdminSession {
    // Read again: the account may have been disabled while the password was checked.
    const account = db.prepare(`${ACCOUNT} AND id = ?`).get(id) as Account | undefined;
    if (!account) throw new HttpError(401, 'unauthorized', 'Wrong password');
    const now = Date.now();
    const session = {
      cookie: randomBytes(32).toString('base64url'),
      csrf: randomBytes(24).toString('base64url'),
      expiresAt: now + SESSION_TTL_MS,
    };
    db.prepare(
      'INSERT INTO admin_sessions (id_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(sha256Hex(session.cookie), id, session.csrf, now, session.expiresAt);
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, id);
    const { password: _, ...user } = account;
    return { ...session, browser: rememberBrowser(account), user };
  }

  function accountOf(cookie: string): Account {
    const user = auth.verify(cookie)?.user;
    const account = user && (db.prepare(`${ACCOUNT} AND id = ?`).get(user.id) as Account | undefined);
    if (!account) throw new HttpError(401, 'unauthorized', 'Sign in first');
    return account;
  }

  /** Counted per session, so that nobody can keep the owner from it with a password that was guessed elsewhere. */
  async function ownPassword(cookie: string, account: Account, password: unknown): Promise<void> {
    await requirePassword(password, account, [[attempts, sha256Hex(cookie), 10]]);
    // The comparison is slow, and another owner may have been quicker.
    if (accountOf(cookie).role !== account.role) {
      throw new HttpError(403, 'unauthorized', 'Your role has changed. Reload the page.');
    }
  }

  const auth: AdminAuth = {
    accounts,
    get setupToken() {
      return setupToken;
    },
    get needsLogin() {
      return countActive(db) > 1;
    },

    // Not throttled: the token has 120 random bits, and a limit would let strangers block the owner.
    async setup(token, password) {
      if (!setupToken) throw new HttpError(409, 'conflict', 'A password is already set. Sign in instead.');
      if (typeof token !== 'string' || !safeEqual(token.trim(), setupToken)) {
        throw new HttpError(401, 'unauthorized', 'Wrong setup token. It is printed in the server log.');
      }
      const valid = newPassword(password);
      // Taken before the slow hash: a second request with the same token must not win a race.
      const taken = setupToken;
      setupToken = null;
      try {
        insertFirstOwner(db, await hashPassword(valid));
      } catch (err) {
        setupToken = taken;
        throw err;
      }
      return openSession(FIRST_OWNER);
    },

    async login({ login, password, ip, browser }) {
      if (setupToken) {
        throw new HttpError(409, 'conflict', 'No password is set yet. Finish the setup first.');
      }
      let name = normalLogin(login);
      if (!name) {
        // Says no more than `needsLogin` does.
        if (auth.needsLogin) throw new HttpError(400, 'bad_request', 'Enter your sign-in name as well');
        name = (db.prepare(ACCOUNT).get() as Account | undefined)?.login ?? '';
      }
      // An unknown name, a disabled account and an unused invitation take the same time and get the same answer.
      const account = (db.prepare(`${ACCOUNT} AND login = ?`).get(name) as Account | undefined) ?? decoy;
      const known = knownBrowser(browser, account);
      const counters: Counter[] = known
        ? [[attempts, known, 10]]
        : [[attempts, `${ip} ${name}`, 10], ...sharedCounters(ip)];
      try {
        await requirePassword(password, account, counters);
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) noteFailure(account);
        throw err;
      }
      const session = openSession(account.id);
      failures.delete(account.id);
      record(db, session.user, 'login');
      return session;
    },

    verify(cookie) {
      if (!cookie) return null;
      const row = readSession.get(sha256Hex(cookie), Date.now()) as
        | (StaffUser & { csrf: string })
        | undefined;
      if (!row) return null;
      const { csrf, ...user } = row;
      return { csrf, user };
    },

    logout(cookie) {
      db.prepare('DELETE FROM admin_sessions WHERE id_hash = ?').run(sha256Hex(cookie));
    },

    async changePassword(cookie, current, next) {
      const account = accountOf(cookie);
      if (config.adminPassword && account.id === FIRST_OWNER) {
        throw new HttpError(
          409,
          'conflict',
          'The password is set by POPBELL_ADMIN_PASSWORD. Change it there.',
        );
      }
      const valid = newPassword(next);
      await ownPassword(cookie, account, current);
      const password = await hashPassword(valid);
      tx(db, () => {
        // A link that an owner made meanwhile must not undo the change.
        db.prepare(
          'UPDATE users SET password = ?, invite_hash = NULL, invite_expires = NULL WHERE id = ?',
        ).run(password, account.id);
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ? AND id_hash <> ?').run(
          account.id,
          sha256Hex(cookie),
        );
        record(db, account, 'password.change');
      });
      return rememberBrowser({ ...account, password });
    },

    confirm: (cookie, password) => ownPassword(cookie, accountOf(cookie), password),

    invitation(code, ip) {
      const { login, name, role } = findInvited(code, ip);
      return { login, name, role };
    },

    async join(code, password, ip) {
      const invited = findInvited(code, ip);
      const hash = await hashPassword(newPassword(password));
      tx(db, () => {
        // Of two requests with the same code, the first to get here has used it up.
        const { changes } = db
          .prepare(
            `UPDATE users SET password = ?, invite_hash = NULL, invite_expires = NULL
             WHERE id = ? AND invite_hash = ? AND disabled = 0`,
          )
          .run(hash, invited.id, sha256Hex(code as string));
        if (!changes) throw invalidCode();
        db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(invited.id);
        record(db, invited, invited.pending ? 'user.join' : 'password.reset');
      });
      failures.delete(invited.id);
      return openSession(invited.id);
    },
  };

  /** Only wrong codes are counted. They cannot be guessed anyway, and nobody may block those who hold a right one. */
  function findInvited(code: unknown, ip: string): StaffUser & { pending: number } {
    const invited =
      typeof code === 'string' && code.length <= 100
        ? (db
            .prepare(
              `SELECT id, login, name, role, password IS NULL AS pending FROM users
               WHERE invite_hash = ? AND invite_expires > ? AND disabled = 0`,
            )
            .get(sha256Hex(code), Date.now()) as (StaffUser & { pending: number }) | undefined)
        : undefined;
    if (invited) return invited;
    const network = networkOf(ip);
    hit([
      [attempts, `code ${ip}`, 10],
      ...(network ? [[attempts, `code ${network}`, 30] satisfies Counter] : []),
    ]);
    throw invalidCode();
  }

  return auth;
}

const invalidCode = () =>
  new HttpError(404, 'not_found', 'This link is not valid any more. Ask for a new one.');
