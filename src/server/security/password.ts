import { randomBytes, type ScryptOptions, scrypt, scryptSync } from 'node:crypto';
import { promisify } from 'node:util';
import { MIN_PASSWORD_LENGTH } from '../config.ts';
import { HttpError } from '../contracts.ts';
import { safeEqual } from './crypto.ts';

const KEY_BYTES = 32;
const SCRYPT: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 2 ** 20 };
const scryptAsync = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);

/** Checks a password that someone chooses. */
export function newPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
    throw new HttpError(400, 'bad_request', `The password needs ${MIN_PASSWORD_LENGTH} to 200 characters`);
  }
  return password;
}

/** The cost is stored with the hash, so it can be raised later without locking anyone out. */
function formatHash(salt: Buffer, key: Buffer): string {
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

function parseHash(stored: string) {
  const [, N, r, p, salt = '', key = ''] = stored.split('$');
  return {
    salt: Buffer.from(salt, 'base64'),
    key: Buffer.from(key, 'base64'),
    options: { ...SCRYPT, N: Number(N), r: Number(r), p: Number(p) },
  };
}

/** A hash that no password has. Checking against it takes as long as checking a real one. */
export const decoyHash = (): string => formatHash(randomBytes(16), randomBytes(KEY_BYTES));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return formatHash(salt, await scryptAsync(password, salt, KEY_BYTES, SCRYPT));
}

export async function checkPassword(password: unknown, hash: string): Promise<boolean> {
  if (typeof password !== 'string' || password.length > 200) return false;
  const { salt, key, options } = parseHash(hash);
  return safeEqual(await scryptAsync(password, salt, KEY_BYTES, options), key);
}

// The two below block. They are for the start, before the server accepts connections.

export function hashPasswordSync(password: string): string {
  const salt = randomBytes(16);
  return formatHash(salt, scryptSync(password, salt, KEY_BYTES, SCRYPT));
}

export function checkPasswordSync(password: string, hash: string): boolean {
  const { salt, key, options } = parseHash(hash);
  return safeEqual(scryptSync(password, salt, KEY_BYTES, options), key);
}
