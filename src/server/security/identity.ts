import type { VisitorUser } from '../../shared/api.ts';
import type { Config } from '../contracts.ts';
import { HttpError } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { deriveKey, hmac, safeEqual } from './crypto.ts';

const MAX_TOKEN = 4096;
const MAX_ID = 128;
const MAX_NAME = 80;
const DAY_S = 86_400;
/** Clocks differ. */
const LEEWAY_S = 300;

/** The website's developer reads this in the browser's console. */
const refuse = (reason: string) => new HttpError(401, 'unauthorized', `The identity is not valid: ${reason}`);

/**
 * What the owner's server signs with. Derived, so nothing secret is stored, and a new `identity_version` makes a new
 * one. Printable, because libraries take the characters themselves as the key.
 */
export function identitySecret(db: Db, { secret }: Pick<Config, 'secret'>, siteId: string): string {
  const row = db.prepare('SELECT identity_version AS version FROM sites WHERE id = ?').get(siteId);
  return deriveKey(secret, `identity|${siteId}|${row?.version}`).toString('hex');
}

/** The user in a JWT of the owner's server. Throws HttpError(unauthorized) unless every part of it is as agreed. */
export function readIdentity(jwt: unknown, secret: string, now = Date.now()): VisitorUser {
  if (typeof jwt !== 'string' || jwt === '') throw refuse('it is missing');
  if (jwt.length > MAX_TOKEN) throw refuse(`it is longer than ${MAX_TOKEN} characters`);
  const parts = jwt.split('.');
  if (parts.length !== 3) throw refuse('it is not a signed JWT');
  const [header, payload, signature] = parts as [string, string, string];
  // The token must not choose how it is checked: anything but this one algorithm is refused, above all "none".
  const { alg, crit } = decode(header);
  if (alg !== 'HS256' || crit !== undefined) throw refuse('it must be signed with HS256');
  const expected = hmac(Buffer.from(secret, 'utf8'), `${header}.${payload}`).toString('base64url');
  if (!safeEqual(signature, expected)) throw refuse('the signature does not match the secret of this site');

  // From here on it is the owner's server that speaks, so the reasons may be exact.
  const { sub, name, exp, nbf } = decode(payload);
  const seconds = now / 1000;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) throw refuse('exp is missing');
  if (exp <= seconds) throw refuse('it has expired');
  if (exp > seconds + DAY_S + LEEWAY_S) throw refuse('exp must be in seconds and at most 24 hours ahead');
  if (nbf !== undefined && !(typeof nbf === 'number' && nbf <= seconds + LEEWAY_S)) {
    throw refuse('it is not valid yet');
  }
  const id = Number.isSafeInteger(sub) ? String(sub) : sub;
  // Not shortened or cleaned, because two users could become one.
  if (typeof id !== 'string' || !id.trim() || id.length > MAX_ID || /[\p{Cc}\p{Cs}]/u.test(id)) {
    throw refuse(`sub must be the user's id, 1 to ${MAX_ID} characters`);
  }
  const label = typeof name === 'string' ? name.replace(/[\p{Cc}\p{Cs}\s]+/gu, ' ').trim() : '';
  return { id, name: [...label].slice(0, MAX_NAME).join('') };
}

function decode(part: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  } catch {}
  throw refuse('it cannot be read');
}
