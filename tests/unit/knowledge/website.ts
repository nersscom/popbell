import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Knowledge } from '../../../src/server/contracts.ts';
import type { CrawlJob } from '../../../src/shared/api.ts';
import { setup, until } from './helpers.ts';

type Reply = string | { status?: number; headers?: Record<string, string>; body?: string | Uint8Array };
export type Routes = Record<string, Reply | ((req: IncomingMessage) => Reply)>;

const open: { server?: Server; knowledge?: Knowledge }[] = [];

/** Call it after each test. */
export async function closeWebsites(): Promise<void> {
  for (const { server, knowledge } of open.splice(0)) {
    await knowledge?.close();
    server?.closeAllConnections();
    server?.close();
  }
}

/** A website on this machine. Paths without a route are 404. */
export async function website(routes: Routes) {
  const requests: string[] = [];
  let running = 0;
  const load = { most: 0 };
  const server = createServer((req, res) => {
    requests.push(req.url!);
    load.most = Math.max(load.most, ++running);
    res.on('close', () => running--);
    const route = routes[req.url!];
    const reply = typeof route === 'function' ? route(req) : route;
    const {
      status = 200,
      headers = {},
      body = '',
    } = reply === undefined ? { status: 404 } : typeof reply === 'string' ? { body: reply } : reply;
    setTimeout(() => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
      res.end(body);
    }, 5);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  open.push({ server });
  return { base, requests, load, routes };
}

export function html(title: string, body = '', head = ''): string {
  return `<html><head><title>${title}</title>${head}</head><body><main><h1>${title}</h1><p>${title}的正文内容。</p>${body}</main></body></html>`;
}
export const link = (path: string) => `<a href="${path}"></a>`;

export function crawlSetup(base: string, options: Parameters<typeof setup>[0] = {}) {
  const all = setup({ ...options, site: { baseUrl: base, ...options.site } });
  open.push({ knowledge: all.knowledge });
  const crawl = async (
    opts?: { startUrl?: string; maxPages?: number },
    site = all.site,
  ): Promise<CrawlJob> => {
    const { id } = all.knowledge.startCrawl(site, opts);
    const job = () => all.knowledge.jobs(site.id).find((j) => j.id === id)!;
    const limit = options.chromePath ? 100_000 : 20_000;
    await until(() => job().status !== 'running', 'the crawl to end', limit);
    return job();
  };
  const urls = () =>
    (all.db.prepare('SELECT url FROM documents ORDER BY url').all() as { url: string }[]).map((row) =>
      row.url.replace(base, ''),
    );
  return { ...all, crawl, urls };
}
