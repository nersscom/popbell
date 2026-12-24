import { afterEach, describe, expect, it } from 'vitest';
import type { Cdp } from '../../../src/server/knowledge/browser/cdp.ts';
import { createFileCache, createNetwork } from '../../../src/server/knowledge/browser/network.ts';
import { SafeFetchError, type SafeFetchOptions } from '../../../src/server/security/ssrf.ts';
import { until } from './helpers.ts';

type Sent = { method: string; params: Record<string, unknown> };

let id = 0;
const stops: AbortController[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort();
});

/** The network of one page, with a browser that only takes notes. */
function network(
  fetch: (url: string, options: SafeFetchOptions) => Promise<unknown> = async () => reply('ok'),
) {
  const sent: Sent[] = [];
  const asked: { url: string; options: SafeFetchOptions }[] = [];
  const stop = new AbortController();
  stops.push(stop);
  const cdp = {
    send: async (method: string, params: Record<string, unknown>) => void sent.push({ method, params }),
  } as unknown as Cdp;
  const net = createNetwork({
    cdp,
    mainFrame: 'main',
    allowPrivate: false,
    userAgent: 'Agent',
    cache: createFileCache(),
    fetch: (async (url: string, options: SafeFetchOptions) => {
      asked.push({ url, options });
      return fetch(url, options);
    }) as never,
    open: async (url) => reply(`page ${url}`, { 'content-type': 'text/html' }),
    onStop: (err) => stop.abort(err),
    signal: stop.signal,
  });
  /** Lets the page ask, and returns how the browser was told to answer. */
  const ask = async (url: string, resourceType: string, over: object = {}, frameId = 'main') => {
    const requestId = `r${++id}`;
    net.handle({
      requestId,
      frameId,
      resourceType,
      request: { url, method: 'GET', headers: {}, ...over },
    });
    const answer = () => sent.find((command) => command.params.requestId === requestId);
    await until(() => answer() !== undefined, `an answer to ${url}`);
    return answer()!;
  };
  return { ask, asked, stop, net };
}

const reply = (body: string, headers: Record<string, string> = {}, status = 200) => ({
  status,
  headers: new Headers(headers),
  url: '',
  isDetour: false,
  body: new TextEncoder().encode(body),
});
const bodyOf = (sent: Sent) => Buffer.from(String(sent.params.body), 'base64').toString();
const REFUSED = { method: 'Fetch.failRequest', params: { errorReason: 'BlockedByClient' } };

describe('requests of a page in the browser', () => {
  it('fetches scripts, styles and data by itself, and hands redirects back', async () => {
    const { ask, asked } = network(async (url) =>
      url.endsWith('/old') ? reply('', { location: 'http://10.0.0.1/' }, 302) : reply(`body of ${url}`),
    );
    expect(bodyOf(await ask('https://a.example/app.js', 'Script'))).toBe('body of https://a.example/app.js');
    expect(await ask('https://a.example/old', 'XHR')).toMatchObject({
      method: 'Fetch.fulfillRequest',
      params: { responseCode: 302, responseHeaders: [{ name: 'location', value: 'http://10.0.0.1/' }] },
    });
    for (const { options } of asked)
      expect(options).toMatchObject({ allowPrivate: false, redirect: 'manual' });
  });

  it('refuses everything that could change something or keep a connection open', async () => {
    const { ask, asked } = network();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      expect(await ask('https://a.example/order', 'Fetch', { method })).toMatchObject(REFUSED);
    }
    for (const type of ['EventSource', 'WebSocket', 'Ping', 'Prefetch', 'Manifest', 'CSPViolationReport']) {
      expect(await ask('https://a.example/x', type), type).toMatchObject(REFUSED);
    }
    expect(await ask('https://ads.example/', 'Document', {}, 'child')).toMatchObject(REFUSED);
    expect(
      await ask('https://a.example/sw.js', 'Other', { headers: { 'Service-Worker': 'script' } }),
    ).toMatchObject(REFUSED);
    expect(await ask('file:///etc/passwd', 'Fetch')).toMatchObject(REFUSED);
    expect(await ask('data:text/html,x', 'Document', {}, 'child')).toMatchObject(REFUSED);
    expect(asked).toEqual([]);
  });

  it('answers images, media and fonts without asking anybody', async () => {
    const { ask, asked } = network();
    for (const type of ['Image', 'Media', 'Font']) {
      const answer = await ask('https://a.example/big', type);
      expect(answer).toMatchObject({ method: 'Fetch.fulfillRequest', params: { responseCode: 200 } });
    }
    expect(asked).toEqual([]);
  });

  it('keeps the page where it is when it sends a form', async () => {
    const { ask } = network();
    expect(bodyOf(await ask('https://a.example/', 'Document'))).toBe('page https://a.example/');
    const answer = await ask('https://a.example/buy', 'Document', { method: 'POST' });
    expect(answer).toMatchObject({ method: 'Fetch.fulfillRequest', params: { responseCode: 204 } });
  });

  it('passes on what the page asks for, without cookies and with its own name', async () => {
    const { ask, asked } = network();
    const headers = { 'X-Api-Key': 'public', Cookie: 'a=b', Host: 'evil', 'User-Agent': 'Chrome' };
    await ask('https://a.example/api', 'Fetch', { headers });
    expect(asked[0]?.options.headers).toEqual({ 'x-api-key': 'public', 'user-agent': 'Agent' });
  });

  it('does not pass on headers that would make the browser act by itself', async () => {
    const { ask } = network(async () =>
      reply('x', {
        'content-type': 'text/css',
        'content-encoding': 'gzip',
        'alt-svc': 'h3=":443"',
        link: '</a>',
      }),
    );
    const { params } = await ask('https://a.example/a.css', 'Stylesheet');
    expect(params.responseHeaders).toEqual([{ name: 'content-type', value: 'text/css' }]);
  });

  it('asks for a shared script once per website', async () => {
    const { ask, asked } = network();
    const from = (referer: string) => ({ headers: { Referer: referer } });
    await ask('https://cdn.example/vue.js', 'Script', from('https://a.example/one'));
    await ask('https://cdn.example/vue.js', 'Script', from('https://a.example/two'));
    expect(asked).toHaveLength(1);
    await ask('https://cdn.example/vue.js', 'Script', from('https://b.example/'));
    expect(asked).toHaveLength(2);
  });

  it('turns a failed or refused address into a failed request', async () => {
    const { ask } = network(async () => {
      throw new SafeFetchError('blocked', 'not a public address');
    });
    expect(await ask('http://169.254.169.254/latest/meta-data', 'Fetch')).toMatchObject(REFUSED);
  });

  it('stops answering a page that asks without end', async () => {
    const { ask, asked, net } = network();
    for (let i = 0; i < 250; i++) await ask(`https://a.example/${i}`, 'Fetch');
    expect(await ask('https://a.example/one-more', 'Fetch')).toMatchObject(REFUSED);
    expect(asked).toHaveLength(250);
    expect(net.quietFor()).toBeLessThan(1000);
  });

  it('sends no more than a real page needs to', async () => {
    const { ask, asked } = network();
    const long = 'x'.repeat(20_000);
    expect((await ask(`https://a.example/?q=${long}`, 'Fetch')).method).toBe('Fetch.failRequest');
    expect((await ask('https://a.example/', 'Fetch', { headers: { 'X-Data': long } })).method).toBe(
      'Fetch.failRequest',
    );
    expect(asked).toEqual([]);
    expect((await ask('https://a.example/', 'Fetch', { headers: { 'X-Data': 'x' } })).method).toBe(
      'Fetch.fulfillRequest',
    );
  });

  it('never has more than six requests under way', async () => {
    let running = 0;
    let most = 0;
    const { ask } = network(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
      return reply('x');
    });
    await Promise.all(Array.from({ length: 40 }, (_, i) => ask(`https://a.example/${i}`, 'Fetch')));
    expect(most).toBe(6);
  });
});
