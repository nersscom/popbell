import { lookup as dnsLookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isPublicAddress } from './address.ts';

export type FetchFailure =
  'bad_url' | 'blocked' | 'dns' | 'network' | 'timeout' | 'aborted' | 'too_large' | 'too_many_redirects';

export class SafeFetchError extends Error {
  constructor(
    readonly reason: FetchFailure,
    message: string,
  ) {
    super(message);
    this.name = 'SafeFetchError';
  }
}

export interface SafeFetchOptions {
  /** Development only: allows private addresses and any port. */
  allowPrivate?: boolean;
  /** Cap on the body after decompression. */
  maxBytes?: number;
  /** For the whole exchange: DNS, redirects and body. */
  timeoutMs?: number;
  headers?: Record<string, string>;
  method?: string;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  maxRedirects?: number;
  /** "manual": returns a redirect as it is, for a caller that follows it by itself. */
  redirect?: 'follow' | 'manual';
}

export interface SafeFetchResult {
  status: number;
  headers: Headers;
  /** The final URL, after redirects. */
  url: string;
  /** A redirect on the way was a temporary one, so the first address may answer by itself again. */
  isDetour: boolean;
  body: Uint8Array;
}

interface Address {
  address: string;
  family: number;
}

/**
 * HTTP client for URLs that someone else controls. It resolves the host once, refuses it when any address is not
 * public, and connects to exactly the addresses it checked, so a second DNS answer cannot redirect the connection.
 * Every redirect goes through the same checks.
 */
export async function safeFetch(url: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const { allowPrivate = false, maxBytes = 5_000_000, timeoutMs = 15_000, maxRedirects = 5 } = options;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  let method = (options.method ?? 'GET').toUpperCase();
  let body = options.body;
  let headers = lowerCaseKeys(options.headers);
  let target = parseTarget(url, allowPrivate);

  async function exchange(): Promise<SafeFetchResult> {
    let isDetour = false;
    for (let redirects = 0; ; redirects++) {
      const addresses = await resolvePublic(target, allowPrivate);
      const res = await send(target, addresses, { method, headers, body, signal });
      const location = res.headers.location;
      const isRedirect = location !== undefined && [301, 302, 303, 307, 308].includes(res.statusCode!);
      if (!isRedirect || options.redirect === 'manual') {
        return {
          status: res.statusCode!,
          headers: toHeaders(res),
          url: target.href,
          isDetour,
          body: await readBody(res, maxBytes, signal),
        };
      }
      res.destroy();
      isDetour ||= res.statusCode !== 301 && res.statusCode !== 308;
      if (redirects >= maxRedirects) throw new SafeFetchError('too_many_redirects', 'Too many redirects');
      const next = parseTarget(location, allowPrivate, target);
      if (next.origin !== target.origin) {
        const { authorization: _a, cookie: _c, 'x-api-key': _k, ...rest } = headers;
        headers = rest;
      }
      if (res.statusCode === 303 || (res.statusCode! < 303 && method === 'POST')) {
        method = method === 'HEAD' ? 'HEAD' : 'GET';
        body = undefined;
        const { 'content-type': _t, ...rest } = headers;
        headers = rest;
      }
      target = next;
    }
  }

  try {
    // The caller gets an answer at the deadline even if a socket or the resolver never reports anything.
    return await abortable(exchange(), signal);
  } catch (err) {
    if (err instanceof SafeFetchError) throw err;
    if (deadline.aborted) throw new SafeFetchError('timeout', `No complete response within ${timeoutMs} ms`);
    if (options.signal?.aborted) throw new SafeFetchError('aborted', 'Cancelled');
    throw new SafeFetchError('network', describe(err));
  }
}

function parseTarget(input: string, allowPrivate: boolean, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw new SafeFetchError('bad_url', 'Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SafeFetchError('bad_url', 'Only http and https URLs are allowed');
  }
  if (url.username || url.password)
    throw new SafeFetchError('bad_url', 'URLs with a password are not allowed');
  if (url.port && url.port !== '80' && url.port !== '443' && !allowPrivate) {
    throw new SafeFetchError('blocked', `Port ${url.port} is not allowed`);
  }
  url.hash = '';
  return url;
}

async function resolvePublic(url: URL, allowPrivate: boolean): Promise<Address[]> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  let addresses: Address[];
  if (family) addresses = [{ address: host, family }];
  else {
    try {
      addresses = await dnsLookup(host, { all: true, order: 'ipv4first' });
    } catch {
      throw new SafeFetchError('dns', `Cannot resolve ${host}`);
    }
  }
  if (addresses.length === 0) throw new SafeFetchError('dns', `Cannot resolve ${host}`);
  // One private answer among public ones is already an attack or a misconfiguration.
  if (!allowPrivate && !addresses.every((a) => isPublicAddress(a.address))) {
    throw new SafeFetchError('blocked', `${host} is not a public address`);
  }
  return addresses;
}

interface SendOptions {
  method: string;
  headers: Record<string, string>;
  body: string | Uint8Array | undefined;
  signal: AbortSignal;
}

function send(url: URL, addresses: Address[], options: SendOptions): Promise<IncomingMessage> {
  const pinned: LookupFunction = (_host, opts, callback) => {
    if (opts.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  };
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: options.method,
        headers: { 'accept-encoding': 'gzip, br', ...options.headers },
        lookup: pinned,
        signal: options.signal,
        // A shared agent could hand out a connection that was opened for another check.
        agent: false,
      },
      resolve,
    );
    req.on('error', reject);
    // After "101 Switching Protocols" there is neither a response nor an error, only this.
    req.on('close', () => reject(new SafeFetchError('network', 'The connection closed without a response')));
    req.end(options.body);
  });
}

async function readBody(res: IncomingMessage, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const tooLarge = () => new SafeFetchError('too_large', `The response is larger than ${maxBytes} bytes`);
  if (Number(res.headers['content-length']) > maxBytes) {
    res.destroy();
    throw tooLarge();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const stream = decoded(res);
  const stop = () => stream.destroy(new Error('aborted'));
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) stop();
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBytes) throw tooLarge();
      chunks.push(chunk);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    res.destroy();
  }
  return Buffer.concat(chunks);
}

function decoded(res: IncomingMessage): Readable {
  const encoding = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
  if (encoding === '' || encoding === 'identity') return res;
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'br'
        ? createBrotliDecompress()
        : encoding === 'deflate'
          ? createInflate()
          : null;
  if (!decoder) throw new SafeFetchError('network', 'Unsupported content encoding');
  // pipeline forwards errors to the decoder, where the reading loop sees them.
  return pipeline(res, decoder, () => {});
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

function lowerCaseKeys(headers: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
}

function toHeaders(res: IncomingMessage): Headers {
  const headers = new Headers();
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    try {
      headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
    } catch {
      // Header values that fetch does not accept are of no use to callers either.
    }
  }
  return headers;
}

function describe(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code ? `Connection failed (${code})` : 'Connection failed';
}
