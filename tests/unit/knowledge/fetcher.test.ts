import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Site } from '../../../src/server/contracts.ts';
import { createFetcher, type Fetch } from '../../../src/server/knowledge/fetcher.ts';

const SHOP = 'https://shop.example';
const signal = new AbortController().signal;

/** A fetcher for one website that is made of these files. */
function reader(files: Record<string, string>) {
  const requests: string[] = [];
  let asked = 0;
  const isOwn = (origin: string) => {
    asked++;
    return origin === SHOP;
  };
  const fetcher = createFetcher({
    fetch: (async (url: string) => {
      requests.push(url);
      const body = files[url.slice(SHOP.length)];
      return {
        status: body === undefined ? 404 : 200,
        url,
        headers: new Headers(),
        body: gzipSync(body ?? ''),
        isDetour: false,
      };
    }) as unknown as Fetch,
    sites: { isOriginAllowed: (_, origin) => isOwn(origin), isOriginReadable: (_, origin) => isOwn(origin) },
    config: { allowPrivateNetwork: false, version: 'test' },
    browser: { isUsable: () => false, read: () => Promise.reject(new Error('not used')) },
    delayMs: 0,
  });
  return {
    requests,
    /** How often an address was compared with those of the site. */
    asked: () => asked,
    sitemap: (opts?: { limit?: number; files?: number }) => fetcher.sitemap({} as Site, SHOP, signal, opts),
  };
}

describe('sitemaps made to do harm', () => {
  it('stops at the number of files it may read, however many an index names', async () => {
    const index = `<sitemapindex>${'<loc>/x.xml'.repeat(200_000)}`;
    const { asked, requests, sitemap } = reader({ '/sitemap.xml': index });
    expect(await sitemap({ files: 5 })).toEqual([]);
    expect(requests).toEqual([
      `${SHOP}/robots.txt`,
      `${SHOP}/sitemap.xml`,
      ...Array(4).fill(`${SHOP}/x.xml`),
    ]);
    expect(asked()).toBeLessThan(100);
  });

  it('looks at no more entries than the format allows', async () => {
    const list = (repeated: number) => `<urlset>${'<loc>/a'.repeat(repeated)}<loc>/last`;
    expect(await reader({ '/sitemap.xml': list(49_000) }).sitemap()).toEqual([`${SHOP}/a`, `${SHOP}/last`]);
    expect(await reader({ '/sitemap.xml': list(200_000) }).sitemap()).toEqual([`${SHOP}/a`]);
  });

  it('leaves out addresses that are too long once they are escaped', async () => {
    const list = `<urlset><loc>/${'价'.repeat(2000)}</loc><loc>/${'价'.repeat(200)}</loc></urlset>`;
    expect(await reader({ '/sitemap.xml': list }).sitemap()).toEqual([
      `${SHOP}/${encodeURIComponent('价'.repeat(200))}`,
    ]);
  });
});
