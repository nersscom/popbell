import type { LookupAddress } from 'node:dns';
import { EventEmitter } from 'node:events';
import http, { type RequestListener } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SafeFetchError, safeFetch } from '../../../src/server/security/ssrf.ts';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup, default: { lookup } }));

/** 127.0.0.2 plays the public internet, so that no test needs the real one. */
vi.mock('../../../src/server/security/address.ts', async (original) => {
  const actual = await original<typeof import('../../../src/server/security/address.ts')>();
  return { ...actual, isPublicAddress: (ip: string) => ip === '127.0.0.2' || actual.isPublicAddress(ip) };
});

const servers: http.Server[] = [];

async function serve(host: string, handler: RequestListener): Promise<number> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as AddressInfo).port;
}

/** Sends connections for port 80 to a test server, because tests cannot listen on port 80. */
function mapPort80(port: number) {
  const real = http.request;
  return vi
    .spyOn(http, 'request')
    .mockImplementation(((url: URL, options: http.RequestOptions, cb: (res: http.IncomingMessage) => void) =>
      real(url, { ...options, port }, cb)) as typeof http.request);
}

const reason = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (err: SafeFetchError) => err.reason ?? String(err),
  );
const answer = (...addresses: string[]): LookupAddress[] =>
  addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

beforeEach(() => {
  lookup.mockReset().mockImplementation((host: string) => {
    throw new Error(`unexpected lookup of ${host}`);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('safeFetch refuses private targets', () => {
  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://017700000001/',
    'http://0x7f000001/',
    'http://0x7f.0.0.1/',
    'http://127.1/',
    'http://0/',
    'http://１２７.０.０.１/',
    'http://127.0.0.1./',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[0:0:0:0:0:ffff:a9fe:a9fe]/',
    'http://[64:ff9b::127.0.0.1]/',
    'http://[2002:7f00:1::]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
  ])('%s', async (url) => {
    expect(await reason(safeFetch(url))).toBe('blocked');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('refuses a host name when any of its addresses is private', async () => {
    lookup.mockResolvedValue(answer('93.184.216.34', '10.0.0.5'));
    expect(await reason(safeFetch('http://mixed.test/'))).toBe('blocked');
  });

  it('refuses other schemes, ports and passwords in the URL', async () => {
    expect(await reason(safeFetch('file:///etc/passwd'))).toBe('bad_url');
    expect(await reason(safeFetch('gopher://example.com/'))).toBe('bad_url');
    expect(await reason(safeFetch('http://user:pass@example.com/'))).toBe('bad_url');
    expect(await reason(safeFetch('not a url'))).toBe('bad_url');
    expect(await reason(safeFetch('http://example.com:6379/'))).toBe('blocked');
  });

  it('checks the target of every redirect', async () => {
    let privateHits = 0;
    const secret = await serve('127.0.0.1', (_req, res) => {
      privateHits++;
      res.end('secret');
    });
    const port = await serve('127.0.0.2', (req, res) => {
      const target = {
        '/ip': `http://127.0.0.1:${secret}/`,
        '/ip80': 'http://127.0.0.1/',
        '/name': 'http://internal.test/',
        '/scheme': 'file:///etc/passwd',
      }[req.url!];
      res.writeHead(302, { location: target }).end();
    });
    mapPort80(port);
    lookup.mockResolvedValue(answer('127.0.0.1'));
    expect(await reason(safeFetch('http://127.0.0.2/ip'))).toBe('blocked');
    expect(await reason(safeFetch('http://127.0.0.2/ip80'))).toBe('blocked');
    expect(await reason(safeFetch('http://127.0.0.2/name'))).toBe('blocked');
    expect(await reason(safeFetch('http://127.0.0.2/scheme'))).toBe('bad_url');
    expect(privateHits).toBe(0);
  });

  it('hands a redirect to the caller when asked to, without following it', async () => {
    let hits = 0;
    const port = await serve('127.0.0.1', (_req, res) => {
      hits++;
      res.writeHead(302, { location: '/next' }).end();
    });
    const url = `http://127.0.0.1:${port}/`;
    const res = await safeFetch(url, { allowPrivate: true, redirect: 'manual' });
    expect([res.status, res.url, res.headers.get('location'), hits]).toEqual([302, url, '/next', 1]);
  });

  it('connects to the address it checked, even when DNS changes its answer', async () => {
    let privateHits = 0;
    const inside = http.createServer((_req, res) => {
      privateHits++;
      res.end('secret');
    });
    servers.push(inside);
    // Both need the same port, and somebody else may have it on the second address.
    let port = 0;
    for (let attempt = 0; !inside.listening && attempt < 20; attempt++) {
      port = await serve('127.0.0.2', (req, res) => res.end(`public, for ${req.headers.host}`));
      await new Promise((resolve) => {
        inside.once('error', resolve).listen(port, '127.0.0.1', () => resolve(null));
      });
    }
    mapPort80(port);
    lookup.mockResolvedValueOnce(answer('127.0.0.2')).mockResolvedValue(answer('127.0.0.1'));

    const res = await safeFetch('http://rebind.test/');
    expect(new TextDecoder().decode(res.body)).toMatch(/^public, for rebind\.test/);
    expect(lookup).toHaveBeenCalledTimes(1);
    // The next request checks again and is refused.
    expect(await reason(safeFetch('http://rebind.test/'))).toBe('blocked');
    expect(privateHits).toBe(0);
  });
});

describe('safeFetch transfers', () => {
  const allowPrivate = true;

  it.each([
    ['gzip', gzipSync],
    ['br', brotliCompressSync],
  ])('decodes %s and stops a decompression bomb', async (encoding, compress) => {
    const port = await serve('127.0.0.1', (req, res) => {
      res.writeHead(200, { 'content-encoding': encoding, 'content-type': 'text/html' });
      res.end(compress(req.url === '/bomb' ? Buffer.alloc(20_000_000) : Buffer.from('你好')));
    });
    const res = await safeFetch(`http://127.0.0.1:${port}/`, { allowPrivate });
    expect(new TextDecoder().decode(res.body)).toBe('你好');
    expect(res.headers.get('content-type')).toBe('text/html');
    expect(
      await reason(safeFetch(`http://127.0.0.1:${port}/bomb`, { allowPrivate, maxBytes: 100_000 })),
    ).toBe('too_large');
  });

  it('gives up on a server that never finishes', async () => {
    const port = await serve('127.0.0.1', (_req, res) => {
      const timer = setInterval(() => res.write('x'), 20);
      res.on('close', () => clearInterval(timer));
    });
    const started = Date.now();
    expect(await reason(safeFetch(`http://127.0.0.1:${port}/`, { allowPrivate, timeoutMs: 200 }))).toBe(
      'timeout',
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('does not wait for a server that switches protocols', async () => {
    const server = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => {
        socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    expect(await reason(safeFetch(`http://127.0.0.1:${port}/`, { allowPrivate, timeoutMs: 3000 }))).toBe(
      'network',
    );
    server.close();
  });

  it('keeps the deadline even when the connection reports nothing at all', async () => {
    const dead = Object.assign(new EventEmitter(), { end() {}, destroy() {} });
    vi.spyOn(http, 'request').mockReturnValue(dead as unknown as http.ClientRequest);
    expect(await reason(safeFetch('http://127.0.0.1/', { allowPrivate, timeoutMs: 100 }))).toBe('timeout');
  });

  it('gives up on a DNS server that never answers', async () => {
    lookup.mockReturnValue(new Promise(() => {}));
    expect(await reason(safeFetch('http://slow.test/', { timeoutMs: 100 }))).toBe('timeout');
  });

  it('reports a cancelled request, a broken body and a redirect loop', async () => {
    const port = await serve('127.0.0.1', (req, res) => {
      if (req.url === '/loop') res.writeHead(302, { location: '/loop' }).end();
      else if (req.url === '/broken') res.writeHead(200, { 'content-encoding': 'gzip' }).end('not gzip');
    });
    const base = `http://127.0.0.1:${port}`;
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    expect(await reason(safeFetch(`${base}/hang`, { allowPrivate, signal: abort.signal }))).toBe('aborted');
    expect(await reason(safeFetch(`${base}/broken`, { allowPrivate }))).toBe('network');
    expect(await reason(safeFetch(`${base}/loop`, { allowPrivate }))).toBe('too_many_redirects');
  });

  it('does not carry credentials or a POST body to another origin', async () => {
    const seen: { method?: string; auth?: string; body: string }[] = [];
    const record: RequestListener = async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      seen.push({ method: req.method, auth: req.headers.authorization, body });
      res.end('ok');
    };
    const other = await serve('127.0.0.1', record);
    const port = await serve('127.0.0.1', (_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${other}/` }).end();
    });
    const res = await safeFetch(`http://127.0.0.1:${port}/`, {
      allowPrivate,
      method: 'POST',
      body: 'hello',
      headers: { Authorization: 'Bearer secret' },
    });
    expect(res.url).toBe(`http://127.0.0.1:${other}/`);
    expect(seen).toEqual([{ method: 'GET', auth: undefined, body: '' }]);
  });
});
