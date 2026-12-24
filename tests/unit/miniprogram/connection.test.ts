import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProofOfWork } from '../../../src/server/security/pow.ts';
import { type Answer, type Any, bytes, type Call, frame, startPhone } from './phone.ts';

let answer: Answer;
let phone: ReturnType<typeof startPhone>;
let client: Any;
beforeEach(() => {
  answer = () => {};
  phone = startPhone((call) => answer(call));
  client = phone.require('lib/request').createClient('https://popbell.example.com');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const EVENTS = [
  { type: 'status', stage: 'searching' },
  { type: 'delta', text: '保修 3 年 😀' },
];
const BODY = EVENTS.map(frame).join('');
const refusal = (code: string, more: object = {}) => ({ error: { code, message: code, ...more } });

/** How many numbers do not solve it before one does. */
function triesFor({ c, bits }: { c: string; bits: number }): number {
  for (let n = 0; ; n++) {
    const hash = createHash('sha256').update(`${c}.${n}`).digest();
    if (Math.clz32(hash.readUInt32BE(0)) >= bits) return n;
  }
}

describe('proof of work', () => {
  it('hashes like the real SHA-256, whatever the length', () => {
    const { prefixHasher } = phone.require('lib/pow');
    for (let length = 0; length < 140; length++) {
      const prefix = 'k'.repeat(length);
      const words = new Uint32Array(prefixHasher(prefix)('.42').buffer.slice(0));
      const hex = Array.from(words, (word) => word.toString(16).padStart(8, '0')).join('');
      expect(hex).toBe(createHash('sha256').update(`${prefix}.42`).digest('hex'));
    }
  });

  it('solves what the server asks for, and leaves room for other work meanwhile', async () => {
    const server = new ProofOfWork();
    // The first solution must not come by luck within the first slice, when nothing else could have had its turn.
    let challenge = server.issue('site_1', 'ip', 15);
    while (triesFor(challenge) < 40_000) challenge = server.issue('site_1', 'ip', 15);
    let turns = 0;
    const other = setInterval(() => turns++, 1);
    const solution = await phone.require('lib/pow').solve(challenge);
    clearInterval(other);
    expect(turns).toBeGreaterThan(0);
    expect(server.redeem('site_1', 'ip', solution)).toBe(true);
    expect(server.redeem('site_1', 'ip', solution)).toBe(false);
  });
});

describe('a stream', () => {
  const read = () => {
    const events: Any[] = [];
    const stream = client.stream('ask', { text: 'x' }, (event: Any) => events.push(event));
    return { events, stream };
  };

  it('delivers events while pieces arrive, also when a piece ends inside a character', async () => {
    const raw = new TextEncoder().encode(BODY);
    let seen = 0;
    const { events, stream } = read();
    answer = (call) => {
      for (const byte of raw) call.piece(new Uint8Array([byte]));
      seen = events.length;
      call.success(200, new ArrayBuffer(0));
    };
    await stream.done;
    expect(seen).toBe(2);
    expect(events).toEqual(EVENTS);
    expect(stream.isLive()).toBe(true);
    expect(phone.calls[0]).toMatchObject({
      url: 'https://popbell.example.com/v1/ask',
      enableChunked: true,
      header: { 'content-type': 'text/plain' },
    });
  });

  it('reads the whole body at the end on phones that give no pieces', async () => {
    const { events, stream } = read();
    answer = (call) => call.success(200, bytes(BODY));
    await stream.done;
    expect(events).toEqual(EVENTS);
    expect(stream.isLive()).toBe(false);
  });

  it('does not read a body twice that comes in pieces and once more at the end', async () => {
    const { events, stream } = read();
    answer = (call) => {
      call.piece(BODY);
      call.success(200, bytes(BODY));
    };
    await stream.done;
    expect(events).toHaveLength(2);
  });

  it('says why the server refused', async () => {
    const refused = refusal('rate_limited', { retryAfter: 7 });
    const atOnce = read();
    answer = (call) => call.success(429, refused);
    await expect(atOnce.stream.done).rejects.toMatchObject({ code: 'rate_limited', retryAfter: 7 });
    const inPieces = read();
    answer = (call) => {
      for (const char of JSON.stringify(refused)) call.piece(char);
      call.success(429);
    };
    await expect(inPieces.stream.done).rejects.toMatchObject({ code: 'rate_limited', retryAfter: 7 });
  });

  it('fails when the connection breaks, or is silent for too long', async () => {
    const broken = read();
    answer = (call) => {
      call.piece(frame(EVENTS[0]));
      call.fail('request:fail interrupted');
    };
    await expect(broken.stream.done).rejects.toMatchObject({ code: 'network' });

    vi.useFakeTimers();
    const silent = read();
    answer = (call) => call.piece(frame(EVENTS[0]));
    const result = expect(silent.stream.done).rejects.toMatchObject({ code: 'network' });
    await vi.advanceTimersByTimeAsync(50_000);
    await result;
    expect(phone.calls.at(-1)?.aborted).toBe(true);
  });

  it('says nothing more once it was stopped', async () => {
    const { events, stream } = read();
    let call!: Call;
    answer = (it) => {
      call = it;
      call.piece(frame(EVENTS[0]));
    };
    await vi.waitFor(() => expect(events).toHaveLength(1));
    stream.abort();
    expect(call.aborted).toBe(true);
  });
});

describe('a request', () => {
  it('tells a missing domain from a broken connection', async () => {
    answer = (call) => call.fail('request:fail url not in domain list');
    await expect(client.post('boot', {})).rejects.toMatchObject({ code: 'domain' });
    answer = (call) => call.fail('request:fail timeout');
    await expect(client.post('boot', {})).rejects.toMatchObject({ code: 'network' });
  });

  it('solves a challenge and tries again, but not for ever', async () => {
    const challenge = { c: 'abc', bits: 4 };
    answer = (call) =>
      call.body.pow
        ? call.success(200, { ok: true })
        : call.success(403, refusal('challenge_required', { challenge }));
    await expect(client.post('session', { site: 's' })).resolves.toEqual({ ok: true });
    expect(phone.calls[1]?.body).toMatchObject({ site: 's', pow: { c: 'abc' } });

    phone.calls.length = 0;
    answer = (call) => call.success(403, refusal('challenge_required', { challenge }));
    await expect(client.post('session', {})).rejects.toMatchObject({ code: 'challenge_required' });
    expect(phone.calls).toHaveLength(3);
  });

  it('survives an answer that is not from the server, such as a proxy error page', async () => {
    answer = (call) => call.success(502, '<html>Bad gateway</html>');
    await expect(client.post('boot', {})).rejects.toMatchObject({ code: 'network' });
  });
});
