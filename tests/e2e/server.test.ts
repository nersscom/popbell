/** The built server as an operator starts it by hand: no POPBELL_HOST, no model. Needs `npm run build` first. */
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readMarkup } from '../../src/server/knowledge/fetcher.ts';
import type { AdminDocument, CrawlJob } from '../../src/shared/api.ts';
import { freePort } from './port.ts';

const PASSWORD = 'correct horse battery';
/** 1.5 MB, which is read in a thread of its own. */
const LARGE = `<html><head><title>Price list</title></head><body><main><h1>Price list</h1>${Array.from(
  { length: 15_000 },
  (_, i) =>
    `<p>Part ${i} costs <b>${i} euros</b> and is <i>in stock</i>, see <a href="#p${i}">below</a>.</p>`,
).join('\n')}</main></body></html>`;

let child: ChildProcess;
let dataDir: string;
let base: string;
let website: Server;
let output = '';

beforeAll(async () => {
  const port = await freePort();
  dataDir = mkdtempSync(join(tmpdir(), 'popbell-server-'));
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/server.js'], {
    env: {
      PATH: process.env.PATH,
      POPBELL_PORT: String(port),
      POPBELL_DATA_DIR: dataDir,
      POPBELL_ADMIN_PASSWORD: PASSWORD,
      POPBELL_ALLOW_PRIVATE_NETWORK: '1',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  child.stdout!.on('data', (data) => {
    output += data;
  });
  const isUp = () =>
    fetch(`${base}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
  while (!(await isUp())) await new Promise((resolve) => setTimeout(resolve, 100));
  website = createServer((req, res) => {
    res.writeHead(req.url === '/' ? 200 : 404, { 'content-type': 'text/html' });
    res.end(req.url === '/' ? LARGE : '');
  });
  await new Promise<void>((resolve) => website.listen(0, '127.0.0.1', resolve));
});

afterAll(() => {
  child?.kill('SIGKILL');
  website?.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

it('lets only this machine connect, and says how to change that', async () => {
  await expect.poll(() => output).toContain('Set POPBELL_HOST=0.0.0.0');
});

it('reads a large page in a thread as it would read it by itself', async () => {
  const markup = { html: LARGE, url: 'http://shop.example/' };
  const thread = new Worker(join(process.cwd(), 'dist/server.js'), { workerData: markup });
  const [read] = await once(thread, 'message');
  await thread.terminate();
  expect(read).toEqual(readMarkup(markup));

  const call = async (path: string, body?: object, headers: Record<string, string> = {}) =>
    fetch(`${base}/admin/api/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body && { 'content-type': 'application/json' }), ...headers },
      ...(body && { body: JSON.stringify(body) }),
    });
  const login = await call('login', { password: PASSWORD });
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const { csrf } = (await login.json()) as { csrf: string };
  const signedIn = { cookie, 'x-popbell-csrf': csrf };
  const { port } = website.address() as AddressInfo;
  const created = await call('sites', { name: 'Shop', baseUrl: `http://127.0.0.1:${port}/` }, signedIn);
  const { id } = (await created.json()) as { id: string };
  expect((await call(`sites/${id}/crawl`, {}, signedIn)).ok).toBe(true);
  const crawl = async () =>
    ((await (await call(`sites/${id}/crawls`, undefined, signedIn)).json()) as CrawlJob[])[0];
  await expect.poll(async () => (await crawl())?.status, { timeout: 40_000 }).toBe('done');
  const { items } = (await (await call(`sites/${id}/documents`, undefined, signedIn)).json()) as {
    items: AdminDocument[];
  };
  expect(items.map(({ title }) => title)).toEqual(['Price list']);
});

it('ends by itself when it is told to', async () => {
  child.kill('SIGTERM');
  expect(await once(child, 'exit')).toEqual([0, null]);
  expect(output).toContain('Shutting down');
});
