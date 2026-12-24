import { createHash, randomBytes } from 'node:crypto';
import type { PowChallenge, PowSolution } from '../../shared/api.ts';
import { hmac, safeEqual } from './crypto.ts';

const TTL_MS = 2 * 60_000;

/** A challenge is valid for one site and one visitor address, for two minutes, once. */
export class ProofOfWork {
  /**
   * New at every start. Which challenges were already used is only known in memory, so after a restart the old
   * ones must stop working.
   */
  private readonly key = randomBytes(32);
  /** Nonce → expiry, in order of use. */
  private readonly used = new Map<string, number>();
  private readonly maxUsed: number;

  constructor(maxUsed = 100_000) {
    this.maxUsed = maxUsed;
  }

  get usedCount(): number {
    return this.used.size;
  }

  issue(siteId: string, ipHash: string, bits: number): PowChallenge {
    const head = `${bits}.${(Date.now() + TTL_MS).toString(36)}.${randomBytes(9).toString('base64url')}`;
    return { c: `${head}.${this.sign(head, siteId, ipHash)}`, bits };
  }

  /** Accepts a solution at most once. */
  redeem(siteId: string, ipHash: string, solution: PowSolution | undefined): boolean {
    if (!solution || typeof solution.c !== 'string' || solution.c.length > 200) return false;
    if (!Number.isSafeInteger(solution.n) || solution.n < 0) return false;
    const [bits = '', expiry = '', nonce = '', signature = '', extra] = solution.c.split('.');
    if (extra !== undefined) return false;
    if (!safeEqual(signature, this.sign(`${bits}.${expiry}.${nonce}`, siteId, ipHash))) return false;
    const expiresAt = Number.parseInt(expiry, 36);
    if (expiresAt <= Date.now() || this.used.has(nonce)) return false;
    if (leadingZeroBits(`${solution.c}.${solution.n}`) < Number(bits)) return false;
    this.remember(nonce, expiresAt);
    return true;
  }

  private sign(head: string, siteId: string, ipHash: string): string {
    return hmac(this.key, `${head}|${siteId}|${ipHash}`).toString('base64url');
  }

  private remember(nonce: string, expiresAt: number): void {
    this.used.set(nonce, expiresAt);
    if (this.used.size <= this.maxUsed) return;
    // Oldest first: at worst, a flood lets a challenge from the start of its two minutes be used twice.
    let excess = this.maxUsed / 10;
    for (const [old, expiry] of this.used) {
      if (excess-- <= 0 && expiry > Date.now()) break;
      this.used.delete(old);
    }
  }
}

function leadingZeroBits(text: string): number {
  const digest = createHash('sha256').update(text).digest();
  let bits = 0;
  for (const byte of digest) {
    if (byte !== 0) return bits + Math.clz32(byte) - 24;
    bits += 8;
  }
  return bits;
}
