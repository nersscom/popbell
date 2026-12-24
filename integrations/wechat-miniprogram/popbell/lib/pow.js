/** Proof of work: find n so that sha256(`${c}.${n}`) starts with `bits` zero bits. There is no crypto.subtle here. */

const SLICE_MS = 10;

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
function compress(state, bytes, offset) {
  for (let i = 0; i < 16; i++) {
    const p = offset + i * 4;
    W[i] = (bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
  }
  for (let i = 16; i < 64; i++) {
    const x = W[i - 15];
    const y = W[i - 2];
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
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
  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
  state[4] += e;
  state[5] += f;
  state[6] += g;
  state[7] += h;
}

/** Hashes ASCII texts that share a prefix. The full blocks of the prefix are compressed once. */
function prefixHasher(prefix) {
  const whole = prefix.length - (prefix.length % 64);
  const buf = new Uint8Array(192);
  const base = INIT.slice();
  for (let i = 0; i < whole; i += 64) {
    for (let k = 0; k < 64; k++) buf[k] = prefix.charCodeAt(i + k);
    compress(base, buf, 0);
  }
  const rest = prefix.slice(whole);
  const state = new Int32Array(8);
  return (suffix) => {
    const text = rest + suffix;
    buf.fill(0);
    for (let i = 0; i < text.length; i++) buf[i] = text.charCodeAt(i);
    buf[text.length] = 0x80;
    const end = Math.ceil((text.length + 9) / 64) * 64;
    const bits = (whole + text.length) * 8;
    buf[end - 4] = bits >>> 24;
    buf[end - 3] = bits >>> 16;
    buf[end - 2] = bits >>> 8;
    buf[end - 1] = bits;
    state.set(base);
    for (let i = 0; i < end; i += 64) compress(state, buf, i);
    return state;
  };
}

function leadingZeroBits(state) {
  let bits = 0;
  for (const word of state) {
    bits += Math.clz32(word);
    if (word !== 0) break;
  }
  return bits;
}

/** Works in short slices. In between, taps and incoming data get their turn, so nothing on the screen waits. */
function solve({ c, bits }) {
  const hash = prefixHasher(`${c}.`);
  return new Promise((resolve) => {
    let n = 0;
    const slice = () => {
      const until = Date.now() + SLICE_MS;
      do {
        for (const end = n + 32; n < end; n++) {
          if (leadingZeroBits(hash(String(n))) >= bits) return resolve({ c, n });
        }
      } while (Date.now() < until);
      setTimeout(slice, 0);
    };
    slice();
  });
}

module.exports = { solve, prefixHasher };
