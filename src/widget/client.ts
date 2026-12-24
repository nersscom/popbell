import type { ApiError, ErrorCode, PowChallenge } from '../shared/api.ts';
import { solve } from './pow.ts';
import { sseParser } from './sse.ts';

/** The server sends a ping well within this time, so silence means the connection is dead. */
const STREAM_SILENCE_MS = 45_000;
const REQUEST_TIMEOUT_MS = 20_000;

export class RequestError extends Error {
  declare readonly code: ErrorCode | 'network';
  declare readonly retryAfter?: number;
  declare readonly challenge?: PowChallenge;

  constructor(
    code: ErrorCode | 'network',
    message: string = code,
    retryAfter?: number,
    challenge?: PowChallenge,
  ) {
    super(message);
    Object.assign(this, { code, retryAfter, challenge });
  }
}

/** Whatever else goes wrong counts as a lost connection. */
export const failure = (err: unknown) => (err instanceof RequestError ? err : new RequestError('network'));

export interface Client {
  /** Also solves the challenge when the server wants one: a new conversation, or a pace that looks automated. */
  post<T>(path: string, body: unknown): Promise<T>;
  stream<T>(path: string, body: unknown, signal: AbortSignal): AsyncGenerator<T>;
}

export function createClient(origin: string): Client {
  async function send(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      // A string body is sent as text/plain, which keeps this a CORS simple request without preflight.
      res = await fetch(`${origin}/v1/${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        credentials: 'omit',
        keepalive: /stop|feedback|human/.test(path),
        signal,
      });
    } catch {
      throw new RequestError('network');
    }
    if (res.ok) return res;
    const error = ((await res.json().catch(() => null)) as ApiError | null)?.error;
    // Without a code it comes from something in between, such as a proxy whose server is being restarted.
    throw new RequestError(error?.code ?? 'network', error?.message, error?.retryAfter, error?.challenge);
  }

  return {
    async post<T>(path: string, body: unknown): Promise<T> {
      for (let attempt = 0; ; attempt++) {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
        try {
          const res = await send(path, body, abort.signal);
          return (await res.json().catch(() => {
            throw new RequestError('network');
          })) as T;
        } catch (err) {
          const { challenge } = err as RequestError;
          if (!challenge || attempt === 2) throw err;
          body = { ...(body as object), pow: await solve(challenge) };
        } finally {
          clearTimeout(timer);
        }
      }
    },

    async *stream<T>(path: string, body: unknown, signal: AbortSignal) {
      // The listener below would never hear of it.
      if (signal.aborted) return;
      const abort = new AbortController();
      const cancel = () => abort.abort();
      signal.addEventListener('abort', cancel);
      let timer = setTimeout(cancel, STREAM_SILENCE_MS);
      try {
        const res = await send(path, body, abort.signal);
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        const parse = sseParser();
        for (;;) {
          const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
          if (done) return;
          clearTimeout(timer);
          timer = setTimeout(cancel, STREAM_SILENCE_MS);
          for (const data of parse(decoder.decode(value, { stream: true }))) {
            yield JSON.parse(data) as T;
          }
        }
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        cancel();
      }
    },
  };
}
