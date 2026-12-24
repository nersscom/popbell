import type {
  Lang,
  PageContext,
  PowChallenge,
  PowSolution,
  SessionRequest,
  SessionResponse,
} from '../shared/api.ts';
import type { Client } from './client.ts';
import { solve } from './pow.ts';
import type { Store } from './storage.ts';

const LOCK_MS = 15_000;
/**
 * Chrome shows a localStorage write to other tabs a few milliseconds late (15 at most when measured), so a tab that gets
 * the lock right after this one could miss the token and create a second conversation. The lock is kept until then.
 */
const SETTLE_MS = 250;

export interface SessionOptions {
  client: Client;
  store: Store;
  /** Storage key prefix, unique per site. */
  prefix: string;
  site(): string;
  describe(): { page: PageContext; lang: Lang };
  /** A new token exists, created here (`mine`) or found in storage. */
  onToken(token: string, mine: boolean): void;
}

export interface Session {
  readonly token: string | null;
  /** Reads the token again: another tab may have changed it. */
  refresh(): string | null;
  set(token: string | null): void;
  /** Forgets a token that the server has refused, unless another one has taken its place already. */
  drop(token: string): void;
  setChallenge(challenge: PowChallenge | null | undefined): void;
  /** Starts the proof of work early, so that asking does not have to wait for it. */
  prepare(): void;
  /** Creates the conversation on first use. Concurrent calls, also from other tabs, share one. */
  ensure(): Promise<string>;
  /**
   * Gives the token away for a new one. Whoever needs a token waits until that is done. Returns null when the
   * conversation has ended or changed in the meantime, or when `trade` has thought better of it.
   */
  exchange(trade: (token: string) => Promise<string | null>): Promise<string | null>;
}

export function createSession(opts: SessionOptions): Session {
  const key = `${opts.prefix}token`;
  let token = opts.store.get(key);
  let challenge: PowChallenge | null = null;
  let solving: Promise<PowSolution> | null = null;
  let creating: Promise<string> | null = null;
  let trading: Promise<string | null> | null = null;

  const prepare = () => {
    if (!token && challenge && !solving) solving = solve(challenge);
  };

  const setChallenge = (next: PowChallenge | null | undefined) => {
    challenge = next ?? null;
    solving = null;
  };

  const set = (next: string | null) => {
    token = next;
    opts.store.set(key, next);
  };

  const refresh = () => {
    token = opts.store.get(key);
    return token;
  };

  async function create(): Promise<string> {
    // Solved before taking the lock: other tabs should not wait for this one's arithmetic.
    prepare();
    await solving;
    return new Promise((resolve, reject) => {
      exclusive(opts, async () => {
        const existing = opts.store.get(key);
        if (existing) {
          token = existing;
          opts.onToken(existing, false);
          return resolve(existing);
        }
        resolve(await request());
        await wait(SETTLE_MS);
      }).catch(reject);
    });
  }

  async function request(): Promise<string> {
    prepare();
    const body: SessionRequest = { site: opts.site(), ...opts.describe() };
    if (solving) body.pow = await solving;
    // The challenge from boot expires while a page stays open. The refusal carries a new one, which the client solves.
    const res = await opts.client.post<SessionResponse>('session', body);
    setChallenge(null);
    set(res.token);
    opts.onToken(res.token, true);
    return res.token;
  }

  const obtain = (): Promise<string> => {
    if (token) return Promise.resolve(token);
    creating ??= create().finally(() => {
      creating = null;
    });
    return creating;
  };

  return {
    get token() {
      return token;
    },
    refresh,
    set,
    drop(refused) {
      if (refresh() === refused) set(null);
    },
    setChallenge,
    prepare,
    async ensure() {
      await trading?.catch(() => {});
      return obtain();
    },
    exchange(trade) {
      const run = async () => {
        const given = await obtain();
        const next = await trade(given);
        if (!next || token !== given) return null;
        set(next);
        return next;
      };
      trading = run().finally(() => {
        trading = null;
      });
      return trading;
    },
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Web Locks need a secure context, so plain http pages use a lease in localStorage instead. A sandboxed frame has no
 * origin that could hold a lock, and no storage either, so its lease is good for this page only.
 */
async function exclusive<T>({ store, prefix }: SessionOptions, fn: () => Promise<T>): Promise<T> {
  const key = `${prefix}lock`;
  if (navigator.locks && origin !== 'null') return navigator.locks.request(key, fn) as Promise<T>;
  const me = Math.random().toString(36).slice(2);
  for (;;) {
    const [holder, until] = (store.get(key) ?? '').split(' ');
    if (!holder || Number(until) < Date.now()) {
      store.set(key, `${me} ${Date.now() + LOCK_MS}`);
      // Whoever wrote last wins; give a simultaneous writer time to show up.
      await wait(40);
      if (store.get(key)?.startsWith(me)) break;
    }
    await wait(60);
  }
  try {
    return await fn();
  } finally {
    store.set(key, null);
  }
}
