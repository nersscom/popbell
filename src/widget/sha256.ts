/**
 * Synchronous SHA-256. crypto.subtle is missing on plain http pages and its promise overhead
 * dominates when hashing thousands of tiny inputs, which is exactly what the proof of work does.
 */

const K = new Int32Array(64);
const INIT = new Int32Array(8);
for (let n = 2, i = 0; i < 64; n++) {
  let prime = true;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
  if (!prime) continue;
  if (i < 8) INIT[i] = (n ** 0.5 * 2 ** 32) | 0;
  K[i++] = (n ** (1 / 3) * 2 ** 32) | 0;
}

const W = new Int32Array(64);

/** Mixes the 64-byte block at `offset` into `state`. */
export function compress(state: Int32Array, bytes: Uint8Array, offset: number): void {
  for (let i = 0; i < 16; i++) {
    const p = offset + i * 4;
    W[i] = (bytes[p]! << 24) | (bytes[p + 1]! << 16) | (bytes[p + 2]! << 8) | bytes[p + 3]!;
  }
  for (let i = 16; i < 64; i++) {
    const x = W[i - 15]!;
    const y = W[i - 2]!;
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) | 0;
  }
  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  let e = state[4]!;
  let f = state[5]!;
  let g = state[6]!;
  let h = state[7]!;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i]! + W[i]!) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  state[0]! += a;
  state[1]! += b;
  state[2]! += c;
  state[3]! += d;
  state[4]! += e;
  state[5]! += f;
  state[6]! += g;
  state[7]! += h;
}

/**
 * Hashes many messages that share a prefix. The full blocks of the prefix are compressed once.
 * The returned state is reused by the next call.
 */
export function prefixHasher(prefix: Uint8Array): (suffix: string) => Int32Array {
  const whole = prefix.length - (prefix.length % 64);
  const base = INIT.slice();
  for (let i = 0; i < whole; i += 64) compress(base, prefix, i);
  const rest = prefix.subarray(whole);
  const buf = new Uint8Array(192);
  const state = new Int32Array(8);
  return (suffix) => {
    buf.fill(0);
    buf.set(rest);
    let len = rest.length;
    for (let i = 0; i < suffix.length; i++) buf[len++] = suffix.charCodeAt(i);
    buf[len] = 0x80;
    const end = len + 9 <= 64 ? 64 : len + 9 <= 128 ? 128 : 192;
    const bits = (whole + len) * 8;
    buf[end - 4] = bits >>> 24;
    buf[end - 3] = bits >>> 16;
    buf[end - 2] = bits >>> 8;
    buf[end - 1] = bits;
    state.set(base);
    for (let i = 0; i < end; i += 64) compress(state, buf, i);
    return state;
  };
}

export function leadingZeroBits(state: Int32Array): number {
  let bits = 0;
  for (const word of state) {
    bits += Math.clz32(word);
    if (word !== 0) break;
  }
  return bits;
}
