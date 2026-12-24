import type { SafeFetchOptions, SafeFetchResult } from '../../security/ssrf.ts';
import type { Cdp } from './cdp.ts';

/** A request that the browser holds back until we answer it. */
interface Paused {
  requestId: string;
  request: { url: string; method: string; headers: Record<string, string> };
  frameId: string;
  resourceType: string;
}

export type Fetch = (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResult>;

const MAX_REQUESTS = 250;
const MAX_FILE = 10_000_000;
const MAX_BYTES = 40_000_000;
/** Address and headers of one request. A script on the page writes them, and could send any amount that way. */
const MAX_SENT = 16_000;
const PARALLEL = 6;
const FILE_TIMEOUT = 10_000;
const MAX_CACHE = 30_000_000;

/** Worth a request, because text can depend on them. Frames, prefetches, beacons and event streams are not. */
const NEEDED = new Set(['Stylesheet', 'Script', 'XHR', 'Fetch', 'Preflight', 'Other']);
/** They only read. Whatever a page would send with POST could change something. */
const READING = new Set(['GET', 'HEAD', 'OPTIONS']);
const nothing = (type: string, body = '') => ({
  headers: new Headers({ 'content-type': type, 'access-control-allow-origin': '*' }),
  body: new Uint8Array(Buffer.from(body, 'base64')),
});
/** Answered with nothing. An image counts as loaded, because some pages wait for that. */
const EMPTY: Record<string, ReturnType<typeof nothing>> = {
  Image: nothing('image/gif', 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
  Media: nothing('application/octet-stream'),
  Font: nothing('font/woff2'),
};
/** Set by the connection, or about it. */
const NOT_SENT = new Set(['host', 'connection', 'content-length', 'cookie', 'accept-encoding', 'user-agent']);
/** They no longer hold for the unpacked body, or would make the browser act by itself later. */
const NOT_PASSED = new Set(
  `content-encoding content-length transfer-encoding connection keep-alive set-cookie alt-svc link refresh
  strict-transport-security clear-site-data report-to reporting-endpoints nel`.split(/\s+/),
);

/** Scripts and styles, so that reading many pages of one website asks for them once. */
export function createFileCache() {
  const files = new Map<string, SafeFetchResult>();
  let size = 0;
  return {
    get: (key: string) => files.get(key),
    set(key: string, file: SafeFetchResult): void {
      if (files.has(key) || file.body.length > MAX_CACHE / 4) return;
      files.set(key, file);
      size += file.body.length;
      for (const [oldest, { body }] of files) {
        if (size <= MAX_CACHE) break;
        files.delete(oldest);
        size -= body.length;
      }
    },
  };
}

export interface NetworkOptions {
  fetch: Fetch;
  allowPrivate: boolean;
  cache: ReturnType<typeof createFileCache>;
}

/**
 * Answers every request of one page. The browser itself never connects to anything: what it may have comes from our own
 * client, which refuses private addresses, connects only to the address it has checked, and leaves redirects to the
 * browser, so that each one is checked like a new request.
 */
export function createNetwork(
  deps: NetworkOptions & {
    cdp: Cdp;
    mainFrame: string;
    userAgent: string;
    /** Called for each document of the page itself. */
    open(url: string): Promise<SafeFetchResult>;
    /** The page cannot go on. */
    onStop(err: Error): void;
    signal: AbortSignal;
  },
) {
  const { cdp, mainFrame, fetch, allowPrivate, userAgent, cache, open, onStop, signal } = deps;
  const queue: (() => void)[] = [];
  let running = 0;
  let requests = 0;
  let bytes = 0;
  let pending = 0;
  let quietSince = Date.now();

  async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (running >= PARALLEL) await new Promise<void>((resolve) => queue.push(resolve));
    else running++;
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  const refuse = (requestId: string) =>
    cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });

  const fulfil = (
    requestId: string,
    status: number,
    headers = new Headers(),
    body: Uint8Array = new Uint8Array(),
  ) =>
    cdp.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: status,
      responseHeaders: [...headers]
        .filter(([name]) => !NOT_PASSED.has(name))
        .map(([name, value]) => ({ name, value })),
      body: Buffer.from(body.buffer, body.byteOffset, body.length).toString('base64'),
    });

  async function load({ request, resourceType }: Paused): Promise<SafeFetchResult> {
    const { url, method } = request;
    const headers = Object.fromEntries(
      Object.entries(request.headers)
        .map(([name, value]) => [name.toLowerCase(), value] as const)
        .filter(([name]) => !NOT_SENT.has(name)),
    );
    if (JSON.stringify([url, headers]).length > MAX_SENT) throw new Error('This request is too long');
    const isShared = method === 'GET' && (resourceType === 'Script' || resourceType === 'Stylesheet');
    // Whether a script may be used can depend on the website that asks.
    const key = `${headers.origin ?? headers.referer?.split('/', 3).join('/')} ${url}`;
    const known = isShared && cache.get(key);
    if (known) return known;
    const file = await inTurn(() =>
      fetch(url, {
        allowPrivate,
        method,
        headers: { ...headers, 'user-agent': userAgent },
        maxBytes: Math.min(MAX_FILE, MAX_BYTES - bytes),
        timeoutMs: FILE_TIMEOUT,
        redirect: 'manual',
        signal,
      }),
    );
    bytes += file.body.length;
    if (isShared && file.status === 200) cache.set(key, file);
    return file;
  }

  async function answer(paused: Paused): Promise<unknown> {
    const { requestId, request, resourceType, frameId } = paused;
    const isPage = resourceType === 'Document' && frameId === mainFrame;
    // These are already inside the browser.
    if (/^(data|blob):/i.test(request.url) && resourceType !== 'Document') {
      return cdp.send('Fetch.continueRequest', { requestId });
    }
    const isAllowed =
      ++requests <= MAX_REQUESTS && /^https?:/i.test(request.url) && READING.has(request.method);
    if (isPage) {
      // "No content" makes the browser stay where it is.
      if (!isAllowed) return fulfil(requestId, 204);
      const res = await open(request.url);
      return fulfil(requestId, res.status, res.headers, res.body);
    }
    if (!isAllowed) return refuse(requestId);
    const empty = EMPTY[resourceType];
    if (empty) return fulfil(requestId, 200, empty.headers, empty.body);
    const isServiceWorker = Object.keys(request.headers).some((name) => /^service-worker$/i.test(name));
    if (!NEEDED.has(resourceType) || isServiceWorker || bytes >= MAX_BYTES) return refuse(requestId);
    const file = await load(paused);
    return fulfil(requestId, file.status, file.headers, file.body);
  }

  return {
    handle(params: object): void {
      const paused = params as Paused;
      pending++;
      answer(paused)
        .catch((err) => {
          if (paused.resourceType === 'Document' && paused.frameId === mainFrame) return onStop(err);
          return refuse(paused.requestId);
        })
        // The page may be gone by now.
        .catch(() => {})
        .finally(() => {
          pending--;
          quietSince = Date.now();
        });
    },
    /** Milliseconds without a request under way. */
    quietFor: () => (pending > 0 ? 0 : Date.now() - quietSince),
  };
}
