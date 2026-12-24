import type { ApiKey, NewApiKey, Role } from '../../shared/api.ts';
import { record } from '../audit.ts';
import { HttpError, type StaffUser } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { cleanName, cleanRole } from './accounts.ts';
import { cleanNetwork, isInNetwork, networkOf } from './address.ts';
import { newId, sha256Hex } from './crypto.ts';
import { SlidingWindow } from './limiter.ts';

const MAX_KEYS = 50;
const MAX_NETWORKS = 20;
const MAX_DAYS = 3650;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** 260 random bits. */
const SECRET_CHARS = 52;
const SECRET = new RegExp(`^popbell_[0-9a-z]{${SECRET_CHARS}}$`);
const HINT_CHARS = 4;

const PER_MINUTE = 600;
/** Requests that a key did not let in, for one address and for a whole IPv6 /48. */
const REFUSED = { perAddress: 30, perNetwork: 150 };

const RANK: Record<Role, number> = { agent: 0, editor: 1, owner: 2 };

/** Where a request comes from. */
export interface Caller {
  /** For the limits, see clientIp(). */
  ip: string;
  /** The exact one, see clientAddress(). */
  address: string | null;
}

/** Who a key stands for. */
export interface KeyHolder {
  key: Pick<ApiKey, 'id' | 'name' | 'role' | 'expiresAt'>;
  /** Who made the key. The role is the lower one of the key and of this account at present. */
  user: StaffUser;
}

export interface KeyInput {
  name: string;
  role: Role;
  allowedIps: string[];
  days: number | null;
}
export type KeyChange = Partial<Pick<KeyInput, 'name' | 'allowedIps'>>;

export interface ApiKeys {
  /** Newest first. */
  list(): ApiKey[];
  /** Throws HttpError(not_found). */
  get(id: string): ApiKey;
  create(input: KeyInput, by: StaffUser): NewApiKey;
  update(id: string, change: KeyChange): ApiKey;
  remove(id: string): void;
  /**
   * Once for each request: also counts it and remembers when the key was used. Throws HttpError with "unauthorized"
   * for every key that does not work, "address_not_allowed" or "rate_limited".
   */
  admit(secret: string, from: Caller): KeyHolder;
  /** The same question again, later in the same request. Counts nothing. */
  check(secret: string, address: string | null): KeyHolder;
}

interface KeyRow {
  id: string;
  name: string;
  hint: string;
  role: Role;
  allowedIps: string;
  expiresAt: number | null;
  createdAt: number;
  lastUsedAt: number | null;
  lastUsedIp: string | null;
  userId: string;
  login: string;
  userName: string;
  userRole: Role;
  /** Whether the account can sign in. */
  active: number;
}

const SELECT = `SELECT k.id, k.name, k.hint, k.role, k.allowed_ips AS allowedIps, k.expires_at AS expiresAt,
    k.created_at AS createdAt, k.last_used_at AS lastUsedAt, k.last_used_ip AS lastUsedIp,
    u.id AS userId, u.login, u.name AS userName, u.role AS userRole,
    u.disabled = 0 AND u.password IS NOT NULL AS active
  FROM api_keys k JOIN users u ON u.id = k.user_id`;

const badRequest = (message: string) => new HttpError(400, 'bad_request', message);

/** One answer for every key that does not work, so that nobody learns which ones exist. */
export const wrongKey = () =>
  new HttpError(401, 'unauthorized', 'This API key does not work. It may be wrong, expired or revoked.');

export function createApiKeys(db: Db): ApiKeys {
  const minute = new SlidingWindow(MINUTE_MS);
  /** Until when no further entry about a refused address is made for a key. */
  const noted = new Map<string, number>();

  const byHash = db.prepare(`${SELECT} WHERE k.key_hash = ?`);
  const byId = db.prepare(`${SELECT} WHERE k.id = ?`);

  function get(id: string): ApiKey {
    const row = byId.get(id) as KeyRow | undefined;
    if (!row) throw new HttpError(404, 'not_found', 'This API key does not exist');
    return toKey(row);
  }

  function find(secret: string): KeyRow | null {
    if (!SECRET.test(secret)) return null;
    const row = byHash.get(sha256Hex(secret)) as KeyRow | undefined;
    return row && problemOf(row) === null ? row : null;
  }

  /** Counts a request that was not let in. Right keys are not held up by it, so nobody can lock them out. */
  function countRefused(ip: string): void {
    const network = networkOf(ip);
    const counters: [key: string, limit: number][] = [
      [`refused ${ip}`, REFUSED.perAddress],
      ...(network ? [[`refused ${network}`, REFUSED.perNetwork] satisfies [string, number]] : []),
    ];
    const wait = Math.max(...counters.map(([key, limit]) => minute.retryAfter(key, limit)));
    if (wait > 0) throw tooMany(wait);
    for (const [key] of counters) minute.hit(key);
  }

  function noteRefused(row: KeyRow, address: string | null): void {
    const now = Date.now();
    if ((noted.get(row.id) ?? 0) > now) return;
    try {
      record(db, null, 'key.refused', `${row.name} (${address ?? '?'})`);
      noted.set(row.id, now + HOUR_MS);
    } catch {
      // The key is refused all the same, and the next attempt tries to record it again.
    }
  }

  function noteUse(row: KeyRow, address: string | null): void {
    const now = Date.now();
    if (row.lastUsedAt !== null && now - row.lastUsedAt < MINUTE_MS) return;
    try {
      db.prepare('UPDATE api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ?').run(
        now,
        address,
        row.id,
      );
    } catch {
      // On a full disk a key can still read, as somebody who is signed in can.
    }
  }

  return {
    list: () =>
      (db.prepare(`${SELECT} ORDER BY k.created_at DESC, k.rowid DESC`).all() as unknown as KeyRow[]).map(
        toKey,
      ),
    get,

    create({ name, role, allowedIps, days }, by) {
      const { n } = db.prepare('SELECT count(*) AS n FROM api_keys').get() as { n: number };
      if (n >= MAX_KEYS) {
        throw new HttpError(
          409,
          'conflict',
          `There can be at most ${MAX_KEYS} API keys. Delete one that is not needed any more.`,
        );
      }
      const id = newId('key');
      const secret = newId('popbell', SECRET_CHARS);
      const now = Date.now();
      db.prepare(
        `INSERT INTO api_keys (id, name, key_hash, hint, role, user_id, allowed_ips, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        name,
        sha256Hex(secret),
        secret.slice(-HINT_CHARS),
        role,
        by.id,
        JSON.stringify(allowedIps),
        days === null ? null : now + days * DAY_MS,
        now,
      );
      return { key: get(id), secret };
    },

    update(id, change) {
      const before = get(id);
      const { name, allowedIps } = { ...before, ...change };
      db.prepare('UPDATE api_keys SET name = ?, allowed_ips = ? WHERE id = ?').run(
        name,
        JSON.stringify(allowedIps),
        id,
      );
      return get(id);
    },

    remove(id) {
      db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
      noted.delete(id);
    },

    admit(secret, { ip, address }) {
      const row = find(secret);
      if (!row) {
        countRefused(ip);
        throw wrongKey();
      }
      // Only now, or the answer would tell a stranger that a key exists. Before the limit of the key, so that a
      // stolen key does not hold up its owner from elsewhere.
      if (!mayComeFrom(row, address)) {
        countRefused(ip);
        noteRefused(row, address);
        throw wrongAddress(address);
      }
      const wait = minute.retryAfter(row.id, PER_MINUTE);
      if (wait > 0) throw tooMany(wait);
      minute.hit(row.id);
      noteUse(row, address);
      return holderOf(row);
    },

    check(secret, address) {
      const row = find(secret);
      if (!row) throw wrongKey();
      if (!mayComeFrom(row, address)) throw wrongAddress(address);
      return holderOf(row);
    },
  };
}

// ------------------------------------------------------------- what people send

export function cleanKeyInput(body: Record<string, unknown>): KeyInput {
  const { days } = body;
  // Never left out by accident: without an end a key works until somebody thinks of it.
  if (days !== null && !(Number.isInteger(days) && (days as number) >= 1 && (days as number) <= MAX_DAYS)) {
    throw badRequest(`days must be a whole number from 1 to ${MAX_DAYS}, or null for a key without an end`);
  }
  return {
    name: cleanKeyName(body.name),
    role: cleanRole(body.role),
    allowedIps: cleanNetworks(body.allowedIps),
    days: days as number | null,
  };
}

export function cleanKeyChange(body: Record<string, unknown>): KeyChange {
  if (body.role !== undefined || body.days !== undefined) {
    throw badRequest('The role and the end of an API key cannot be changed. Make a new key.');
  }
  return {
    ...(body.name !== undefined && { name: cleanKeyName(body.name) }),
    ...(body.allowedIps !== undefined && { allowedIps: cleanNetworks(body.allowedIps) }),
  };
}

function cleanKeyName(value: unknown): string {
  const name = cleanName(value);
  if (!name) throw badRequest('name is required');
  return name;
}

/** Refuses the whole list for one bad entry: a key that lets in fewer or more than its owner thinks is no good. */
function cleanNetworks(value: unknown): string[] {
  if (!Array.isArray(value)) throw badRequest('allowedIps must be a list of texts');
  if (value.length > MAX_NETWORKS) throw badRequest(`allowedIps can have at most ${MAX_NETWORKS} entries`);
  const networks = value.map((entry: unknown) => {
    const network = typeof entry === 'string' ? cleanNetwork(entry) : null;
    if (network) return network;
    const shown = typeof entry === 'string' ? entry.slice(0, 60) : String(JSON.stringify(entry)).slice(0, 60);
    throw badRequest(`"${shown}" is not an IP address or a network such as 203.0.113.0/24 or 2001:db8::/32`);
  });
  return [...new Set(networks)];
}

// ------------------------------------------------------------- rows

function problemOf({ expiresAt, active }: KeyRow): ApiKey['problem'] {
  if (expiresAt !== null && expiresAt <= Date.now()) return 'expired';
  return active ? null : 'creator';
}

function mayComeFrom(row: KeyRow, address: string | null): boolean {
  const networks = JSON.parse(row.allowedIps) as string[];
  if (networks.length === 0) return true;
  return address !== null && networks.some((network) => isInNetwork(address, network));
}

const toKey = (row: KeyRow): ApiKey => ({
  id: row.id,
  name: row.name,
  hint: row.hint,
  role: row.role,
  allowedIps: JSON.parse(row.allowedIps) as string[],
  createdBy: { id: row.userId, login: row.login, name: row.userName },
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  lastUsedAt: row.lastUsedAt,
  lastUsedIp: row.lastUsedIp,
  problem: problemOf(row),
});

const holderOf = ({ id, name, role, expiresAt, userId, login, userName, userRole }: KeyRow): KeyHolder => ({
  key: { id, name, role, expiresAt },
  user: { id: userId, login, name: userName, role: RANK[role] < RANK[userRole] ? role : userRole },
});

const tooMany = (retryAfter: number) =>
  new HttpError(429, 'rate_limited', 'Too many requests. Try again later.', { retryAfter });

const wrongAddress = (address: string | null) =>
  new HttpError(
    403,
    'address_not_allowed',
    address
      ? `This API key may not be used from the address ${address}`
      : 'This API key may only be used from certain addresses, and the address of this request is not known. POPBELL_TRUST_PROXY has to be the number of reverse proxies in front of Popbell, and the request has to come through them.',
  );
