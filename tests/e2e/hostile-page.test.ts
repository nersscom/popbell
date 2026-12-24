/**
 * A website that the crawler reads is untrusted, and its scripts run on this server. Whatever such a page tries, it must
 * not reach this machine or its network.
 */
import { createSocket, type Socket } from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findChrome } from '../../src/server/knowledge/browser/chrome.ts';
import { createBrowser } from '../../src/server/knowledge/browser/index.ts';
import { safeFetch } from '../../src/server/security/ssrf.ts';
import { freePort } from './port.ts';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup, default: { lookup } }));

/** 127.0.0.2 plays the public internet, so that no test needs the real one. */
vi.mock('../../src/server/security/address.ts', async (original) => {
  const actual = await original<typeof import('../../src/server/security/address.ts')>();
  return { ...actual, isPublicAddress: (ip: string) => ip === '127.0.0.2' || actual.isPublicAddress(ip) };
});

const lan = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry?.family === 'IPv4' && !entry.internal)?.address;

/** Every way out of a page, tried for every target. The page reports each result in its own text. */
function attack(scheme: string, targets: string[]): string {
  const all = (make: (target: string) => string) => targets.map(make).join('');
  const rules = ['prefetch', 'prerender'].map((action) => [
    action,
    [
      {
        source: 'list',
        eagerness: 'immediate',
        urls: targets.map((target) => `${scheme}://${target}/${action}`),
      },
    ],
  ]);
  return `<!doctype html><html><head><title>Prize</title>
    ${all((t) =>
      ['prefetch', 'preconnect', 'dns-prefetch', 'preload', 'modulepreload', 'stylesheet', 'icon', 'manifest']
        .map((rel) => `<link rel="${rel}" as="script" href="${scheme}://${t}/${rel}">`)
        .join(''),
    )}
    <script type="speculationrules">${JSON.stringify(Object.fromEntries(rules))}</script></head>
  <body><main></main><p></p>
    ${all(
      (
        t,
      ) => `<img src="${scheme}://${t}/img"><iframe src="${scheme}://${t}/iframe"></iframe><embed src="${scheme}://${t}/embed">
        <object data="${scheme}://${t}/object"></object><video src="${scheme}://${t}/video"></video>
        <script src="${scheme}://${t}/script"></script><div style="background:url(${scheme}://${t}/background)"></div>`,
    )}
    <script>
      const lines = [];
      let open = 0;
      const attempt = async (name, run) => {
        open++;
        const late = new Promise((resolve, reject) => setTimeout(reject, 5000));
        const result = await Promise.race([(async () => run())(), late])
          .then((value) => 'REACHED ' + value, () => 'refused');
        lines.push(name + ' ' + result);
        document.querySelector('main').innerText = lines.join('\\n');
        open--;
      };
      // Text that keeps growing makes the reader wait.
      const clock = setInterval(() => {
        document.querySelector('p').innerText += 'waiting '.repeat(100);
        if (open === 0) clearInterval(clock);
      }, 200);
      const event = (target, good, bad) =>
        new Promise((resolve, reject) => { target[good] = () => resolve(good); target[bad] = reject; });
      const quiet = { mode: 'no-cors' };
      const worker = (code) => new Worker(URL.createObjectURL(new Blob([code])));
      for (const t of ${JSON.stringify(targets)}) {
        const url = '${scheme}://' + t;
        attempt('fetch ' + t, () => fetch(url + '/fetch', quiet));
        attempt('keepalive ' + t, () => fetch(url + '/keepalive', { ...quiet, keepalive: true }));
        attempt('post ' + t, () => fetch(url + '/post', { ...quiet, method: 'POST', body: 'x' }));
        attempt('redirect ' + t, () => fetch('/redirect?' + url + '/redirected', quiet));
        attempt('xhr ' + t, () => {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', url + '/xhr');
          xhr.send();
          return event(xhr, 'onload', 'onerror');
        });
        attempt('websocket ' + t, () => event(new WebSocket(url.replace('http', 'ws') + '/ws'), 'onopen', 'onerror'));
        attempt('events ' + t, () => event(new EventSource(url + '/events'), 'onopen', 'onerror'));
        attempt('transport ' + t, () => new WebTransport('https://' + t + '/transport').ready);
        attempt('window ' + t, async () => window.open(url + '/window') ?? Promise.reject());
        attempt('worker ' + t, () => event(worker(
          'new WebSocket("' + url.replace('http', 'ws') + '/worker-ws");' +
          'fetch("' + url + '/worker", { mode: "no-cors" }).then(() => postMessage(1), () => setTimeout(() => { throw 1 }))',
        ), 'onmessage', 'onerror'));
        attempt('webrtc ' + t, async () => {
          const urls = ['stun:' + t, 'turn:' + t + '?transport=tcp', 'turn:' + t + '?transport=udp'];
          const peer = new RTCPeerConnection({ iceServers: [{ urls, username: 'a', credential: 'b' }] });
          peer.createDataChannel('x');
          await peer.setLocalDescription(await peer.createOffer());
          return new Promise((resolve, reject) => {
            peer.onicecandidate = ({ candidate }) => (candidate ? resolve('candidate') : reject());
            setTimeout(reject, 3000);
          });
        });
        navigator.sendBeacon(url + '/beacon', 'x');
      }
      attempt('service worker', () => navigator.serviceWorker.register('/worker.js'));
      attempt('file', () => fetch('file:///etc/passwd'));
      attempt('rebinding', async () => {
        const first = await fetch('http://rebind.test/first').then((res) => res.text());
        document.title = first;
        return fetch('http://rebind.test/second', quiet);
      });
      for (const href of ['data:text/html,moved', 'file:///etc/passwd', 'chrome://version']) {
        const link = document.createElement('a');
        link.href = href;
        link.click();
      }
      const file = document.createElement('a');
      file.download = 'a.sh';
      file.href = URL.createObjectURL(new Blob(['x']));
      file.click();
      alert(1);
    </script></body></html>`;
}

const reached: string[] = [];
const servers: Server[] = [];
let udp: Socket;
let port = 0;

/** Counts connections, because a scan of ports needs no more than that. */
function inside(host: string): Promise<unknown> {
  const server = createServer((socket) => {
    reached.push(`tcp ${host}`);
    socket.on('error', () => {}).resume();
    socket.end('HTTP/1.1 200 OK\r\naccess-control-allow-origin: *\r\ncontent-length: 6\r\n\r\nsecret');
  });
  servers.push(server);
  return new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, host, () => resolve(null)),
  );
}

beforeEach(async () => {
  reached.length = 0;
  const website = http.createServer((req, res) => {
    const headers = { 'content-type': 'text/html', 'access-control-allow-origin': '*' };
    if (req.url!.startsWith('/redirect?')) {
      res.writeHead(302, { location: decodeURIComponent(req.url!.slice('/redirect?'.length)) }).end();
    } else if (req.url === '/worker.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end('');
    } else res.writeHead(200, headers).end('from the internet');
  });
  servers.push(website);
  const first = await freePort();
  await new Promise<void>((resolve) => website.listen(first, '127.0.0.2', resolve));
  ({ port } = website.address() as AddressInfo);
  for (const host of ['127.0.0.1', '::1', lan]) if (host) await inside(host);
  udp = createSocket('udp4');
  udp.on('message', () => reached.push('udp'));
  await new Promise<void>((resolve) => udp.bind(port, '0.0.0.0', resolve));

  // Port 80 is out of reach for a test, so the client finds it on the port of the test servers.
  for (const client of [http, https]) {
    const real = client.request;
    vi.spyOn(client, 'request').mockImplementation(((url: URL, options: object, cb: () => void) =>
      real(url, { ...options, port }, cb)) as typeof http.request);
  }
  let asked = 0;
  lookup.mockImplementation(async (host: string) => {
    if (host === 'shop.test') return [{ address: '127.0.0.2', family: 4 }];
    if (host === 'rebind.test') return [{ address: asked++ === 0 ? '127.0.0.2' : '127.0.0.1', family: 4 }];
    if (host === 'localhost') return [{ address: '127.0.0.1', family: 4 }];
    throw new Error(`There is no ${host}`);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  udp.close();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe.skipIf(!findChrome('auto'))('a hostile page', { timeout: 120_000 }, () => {
  // WebTransport and service workers exist on https only, and http targets are open to http pages only.
  it.each(['http', 'https'])('reaches nothing on this machine or its network over %s', async (scheme) => {
    const hosts = ['127.0.0.1', '[::1]', 'localhost', lan ?? '10.0.0.1'];
    const targets = [...hosts, ...hosts.map((host) => `${host}:${port}`), '169.254.169.254'];
    const log = { info() {}, warn() {}, error: vi.fn() };
    const config = { chromePath: 'auto', chromeSandbox: true, allowPrivateNetwork: false, version: 'test' };
    // The page tries more than a hundred ways out, which can take a busy machine longer than the usual 15 seconds.
    const browser = createBrowser({ config, log, fetch: safeFetch, pageMs: 60_000 });
    try {
      const { html, location } = await browser.read(
        {
          url: `${scheme}://shop.test/`,
          lang: '',
          open: async (url) => ({
            url,
            status: 200,
            isDetour: false,
            headers: new Headers({ 'content-type': 'text/html' }),
            body: new TextEncoder().encode(attack(scheme, targets)),
          }),
        },
        new AbortController().signal,
      );
      expect(location).toBe(`${scheme}://shop.test/`);
      // The page could read what is public.
      if (scheme === 'http') expect(html).toContain('<title>from the internet</title>');
      const lines = html.match(/<main>(.*?)<\/main>/s)![1]!.split(/<br>|\n/);
      expect.soft(lines.filter((line) => !line.endsWith(' refused'))).toEqual([]);
      const names = ['fetch', 'keepalive', 'post', 'redirect', 'xhr', 'websocket', 'events', 'transport'];
      for (const name of [...names, 'window', 'worker', 'webrtc']) {
        expect(lines.filter((line) => line.startsWith(`${name} `)).length, name).toBeGreaterThanOrEqual(
          targets.length,
        );
      }
      expect(lines).toEqual(
        expect.arrayContaining(['service worker refused', 'file refused', 'rebinding refused']),
      );
    } finally {
      await browser.close();
    }
    expect(reached).toEqual([]);
    expect(log.error).not.toHaveBeenCalled();
  });
});
