import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** Crockford-style alphabet: 32 characters without i, l, o and u, so one byte maps to one without bias. */
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** Random id such as "msg_3k9d…". 20 characters carry 100 bits. */
export function newId(prefix: string, length = 20): string {
  let id = '';
  for (const byte of randomBytes(length)) id += ID_ALPHABET[byte & 31];
  return `${prefix}_${id}`;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** A separate key per purpose, so that a value made for one can never be accepted by another. */
export function deriveKey(secret: Uint8Array, purpose: string): Buffer {
  // Never change this label. With another one, no stored API key could be read any more.
  return Buffer.from(hkdfSync('sha256', secret, 'popbell', purpose, 32));
}

export function hmac(key: Uint8Array, text: string): Buffer {
  return createHmac('sha256', key).update(text).digest();
}

/** Constant-time comparison. Hashing first hides the length as well. */
export function safeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/** AES-256-GCM. The result is printable: "v1.<iv + tag + ciphertext, base64url>". */
export function encryptSecret(secret: Uint8Array, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret, 'stored-secrets'), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`;
}

/** Throws when the blob was tampered with or was encrypted under another POPBELL_SECRET. */
export function decryptSecret(secret: Uint8Array, blob: string): string {
  const raw = blob.startsWith('v1.') ? Buffer.from(blob.slice(3), 'base64url') : null;
  if (!raw || raw.length < 28) throw new Error('Not an encrypted value');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret, 'stored-secrets'), raw.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
