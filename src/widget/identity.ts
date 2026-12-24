import type { IdentifyRequest, IdentifyResponse } from '../shared/api.ts';
import type { Client, RequestError } from './client.ts';
import type { Session } from './session.ts';
import { prefixHasher } from './sha256.ts';
import type { Store } from './storage.ts';

export interface IdentityOptions {
  client: Client;
  session: Session;
  store: Store;
  prefix: string;
  /** The conversation here belongs to someone who is no longer signed in. */
  forget(): void;
  /** The conversation belongs to the user now. It may be another one than before. */
  bound(): Promise<void> | void;
  /** Our server does not accept the identity, so nobody is signed in. */
  refused(): void;
}

/** Connects the conversation with the user who has signed in on the website. */
export interface Identity {
  /**
   * What the website's server has signed, or null when nobody is signed in. `isTrusted`: the website itself says so. In
   * the address it can be a link from anybody, who could read later whatever the visitor has said here so far.
   */
  set(jwt: string | null, isTrusted?: boolean): void;
  /** A hash of the user whom the conversation belongs to, or will as soon as there is one. */
  readonly owner: string | null;
  /** The name of that user, if this page has been told. */
  readonly name: string;
  /**
   * Another tab has put the conversation away, because the user has signed out or wants a new one. A link has signed in
   * to the old one only: what the visitor says from now on is not for whoever has sent it.
   */
  putAway(signedOut: boolean): void;
  /** Tells our server who it is, if it does not know. `begin`: even if there is no conversation yet. */
  settle(begin?: boolean): Promise<void>;
  /** The visitor wants a new conversation, so do not bring back an old one. */
  startOver(): void;
}

const NAME_LENGTH = 40;

export function createIdentity(opts: IdentityOptions): Identity {
  const { client, session, store } = opts;
  /** Hashes: the user, the token that is theirs, the name. Without the key the conversation is anonymous. */
  const key = `${opts.prefix}user`;
  let jwt: string | null = null;
  let fromLink = false;
  let user = '';
  let name = '';
  let settling: Promise<void> | null = null;
  const part = (token: string | null) => (token ? digest(token) : 'new');
  const mark = (token: string | null) => `${user} ${part(token)} ${digest(name)}`;
  const known = () => store.get(key)?.split(' ') ?? [];
  const isTheirs = () => known()[1] === part(session.token);

  async function bind(begin: boolean): Promise<void> {
    const identity = jwt;
    const stored = store.get(key);
    const isSettled = stored === mark(session.token);
    if (!identity || isSettled || !(session.token || begin)) return;
    let old = '';
    try {
      const token = await session.exchange(async (given) => {
        old = given;
        // While the conversation was being created, the visitor may have signed out or started over.
        if (identity !== jwt || store.get(key) !== stored) return null;
        const body: IdentifyRequest = { token: given, identity, ...(fromLink && { fromLink }) };
        return (await client.post<IdentifyResponse>('identify', body)).token;
      });
      if (token && identity === jwt) {
        store.set(key, mark(token));
        await opts.bound();
      }
    } catch (err) {
      const { code, message } = err as RequestError;
      if (code === 'invalid_token') session.drop(old);
      else if (code === 'unauthorized' && identity === jwt) {
        jwt = null;
        opts.refused();
        console.warn(`[Popbell] ${message}`);
      }
    }
    if (identity !== jwt) await bind(begin);
  }

  return {
    set(next, isTrusted = true) {
      const before = jwt && user;
      // Nothing is stored yet while the server is being told that the conversation belongs to the user.
      const owner = known()[0] || (settling && user);
      const claims = next === null ? null : readClaims(next);
      jwt = claims && next;
      fromLink = !isTrusted;
      user = claims ? digest(String(claims.sub)) : '';
      name = typeof claims?.name === 'string' ? claims.name : '';
      const isWelcome = isTrusted || !user || user === before || isTheirs();
      if ((!owner || owner === user) && isWelcome) return;
      store.set(key, null);
      opts.forget();
    },
    get owner() {
      if (jwt) return user;
      return session.token && isTheirs() ? known()[0]! : null;
    },
    get name() {
      const text = Array.from(name.replace(/[\p{C}\s]+/gu, ' ').trim());
      return text.slice(0, NAME_LENGTH).join('') + (text.length > NAME_LENGTH ? '…' : '');
    },
    putAway(signedOut) {
      if (!signedOut && !fromLink) return;
      jwt = null;
      user = '';
    },
    settle(begin = false) {
      settling ??= bind(begin).finally(() => {
        settling = null;
      });
      return settling;
    },
    startOver() {
      if (user) store.set(key, mark(null));
    },
  };
}

/** Only to notice a change. Our server reads the token itself and checks it. */
function readClaims(jwt: string): { sub?: unknown; name?: unknown } | null {
  try {
    const bytes = atob(jwt.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))));
  } catch {
    console.warn('[Popbell] The identity is not a JWT');
    return null;
  }
}

/** Storage need not hold who has signed in here. */
const digest = (text: string) => prefixHasher(new TextEncoder().encode(text))('').slice(0, 2).join('');
