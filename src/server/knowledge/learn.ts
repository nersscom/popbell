import type { Logger, Site } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import type { Fetcher, FoundPage } from './fetcher.ts';
import type { Pages } from './pages.ts';
import { normalizeUrl } from './url.ts';

/** Anyone can report any address, so these limits bound what a stranger can make the server fetch and store. */
const PER_HOUR = 60;
/** Of those, pages that may be read in the browser. One can keep it busy for many seconds. */
const BROWSER_PER_HOUR = 10;
const MAX_PAGES = 500;
/** Per site. */
const MAX_WAITING = 50;
const HOUR = 60 * 60_000;
const FORGET_FAILURE = 6 * HOUR;
/** A known page is read again when somebody opens it after this time. */
const REFRESH = 24 * HOUR;
/** For an address that no stored page links to, the sitemap and the start page are read again after this time. */
const LOOK_AGAIN = 10 * 60_000;
/** The wait doubles up to this while the lists stay the same. */
const LOOK_AGAIN_MAX = 80 * 60_000;
/** Sitemap files read per look: strangers can trigger it, and a large website may have hundreds. */
const SITEMAPS_PER_LOOK = 5;
const MAX_REMEMBERED = 20_000;
const MAX_SITES = 200;

interface Visit {
  site: Site;
  key: string;
  origin: string;
}

/**
 * Learns pages that visitors open. The visit only names the address: the content always comes from our own fetch, and
 * only addresses that the website itself makes public are fetched. A private link that somebody opens stays unknown.
 */
export function createLearner(deps: { db: Db; log: Logger; fetcher: Fetcher; pages: Pages }) {
  const { db, log, fetcher, pages } = deps;
  const pageCount = db.prepare("SELECT count(*) AS n FROM documents WHERE site_id = ? AND kind = 'page'");
  const storedPage = db.prepare(
    'SELECT url, updated_at AS at FROM documents WHERE site_id = ? AND url_key = ?',
  );
  const link = db.prepare('SELECT 1 FROM page_links WHERE site_id = ? AND url_key = ? LIMIT 1');
  const forgotten = db.prepare('SELECT 1 FROM forgotten_pages WHERE site_id = ? AND url_key = ?');
  /** "site key" → time until which this address is left alone. */
  const settled = new Map<string, number>();
  const budgets = new Map<string, { hour: number; used: number; browser: number }>();
  /** Addresses in the sitemap and on the start page of a site. */
  const listed = new Map<string, { at: number; wait: number; keys: Set<string> }>();
  /** One queue per site, so that a slow website only holds up itself. */
  const queues = new Map<string, Visit[]>();
  const workers = new Map<string, Promise<void>>();
  const queued = new Set<string>();
  const stop = new AbortController();
  const { signal } = stop;

  const idOf = (site: Site, key: string) => `${site.id} ${key}`;
  const stored = (site: Site, key: string) =>
    storedPage.get(site.id, key) as { url: string; at: number } | undefined;
  const isForgotten = (site: Site, key: string) => forgotten.get(site.id, key) !== undefined;
  const isPublic = (site: Site, key: string) =>
    listed.get(site.id)?.keys.has(key) || link.get(site.id, key) !== undefined;
  const hasRoom = (site: Site) => (pageCount.get(site.id) as { n: number }).n < MAX_PAGES;
  const mayKeep = (site: Site, key: string) =>
    fetcher.isChosen(site, key) &&
    (stored(site, key) !== undefined || (isPublic(site, key) && !isForgotten(site, key) && hasRoom(site)));
  const lookedRecently = (site: Site) => {
    const last = listed.get(site.id);
    return last !== undefined && Date.now() - last.at < last.wait;
  };

  function settle(id: string, duration: number): void {
    settled.delete(id);
    settled.set(id, Date.now() + duration);
    if (settled.size > MAX_REMEMBERED) settled.delete(settled.keys().next().value!);
  }

  function takeBudget(site: Site): boolean {
    const hour = Math.floor(Date.now() / HOUR);
    const budget = budgets.get(site.id);
    if (budget?.hour !== hour) budgets.set(site.id, { hour, used: 1, browser: 0 });
    else if (budget.used >= PER_HOUR) return false;
    else budget.used++;
    return true;
  }

  const mayUseBrowser = (site: Site) => {
    const budget = budgets.get(site.id);
    return budget !== undefined && ++budget.browser <= BROWSER_PER_HOUR;
  };
  const read = (site: Site, address: string) =>
    fetcher.read(site, address, signal, { mayUseBrowser: () => mayUseBrowser(site) });

  function consider(site: Site, key: string, origin: string): void {
    const id = idOf(site, key);
    if (queued.has(id) || (settled.get(id) ?? 0) > Date.now() || !fetcher.isChosen(site, key)) return;
    const known = stored(site, key);
    if (known && Date.now() - known.at < REFRESH) return;
    const isOpen = mayKeep(site, key);
    if (!isOpen && (lookedRecently(site) || isForgotten(site, key) || !hasRoom(site))) return;
    const waiting = queues.get(site.id) ?? [];
    // Invented addresses must not take the places of real ones.
    if (waiting.length >= (isOpen ? MAX_WAITING : MAX_WAITING / 2)) return;
    queued.add(id);
    waiting.push({ site, key, origin });
    queues.set(site.id, waiting);
    if (workers.has(site.id)) return;
    const worker = run(waiting).finally(() => workers.delete(site.id));
    workers.set(site.id, worker);
  }

  async function run(waiting: Visit[]): Promise<void> {
    for (let next = waiting.shift(); next && !signal.aborted; next = waiting.shift()) {
      const { site, key } = next;
      const id = idOf(site, key);
      try {
        if ((await isAllowed(site, key)) && takeBudget(site)) await learn(next, id);
      } catch (err) {
        if (signal.aborted) return;
        settle(id, FORGET_FAILURE);
        log.warn('a visited page could not be learned', { url: key, error: String(err) });
      }
      queued.delete(id);
    }
  }

  async function isAllowed(site: Site, key: string): Promise<boolean> {
    if (mayKeep(site, key)) return true;
    if (!isForgotten(site, key)) await look(site);
    return mayKeep(site, key);
  }

  /** Reads which addresses the website lists. Visits that come in meanwhile wait in the queue. */
  async function look(site: Site): Promise<void> {
    if (lookedRecently(site)) return;
    const found = new Set((await readLists(site).catch(() => [])).map(normalizeUrl));
    const last = listed.get(site.id);
    // A shorter list may only mean that a sitemap could not be read just now.
    const isSame =
      found.size > 0 && found.size === last?.keys.size && [...found].every((key) => last.keys.has(key));
    const wait = isSame ? Math.min(last!.wait * 2, LOOK_AGAIN_MAX) : LOOK_AGAIN;
    // A website that is down for a moment does not lose its list.
    const keys = found.size > 0 ? found : (last?.keys ?? found);
    listed.delete(site.id);
    listed.set(site.id, { at: Date.now(), wait, keys });
    if (listed.size > MAX_SITES) listed.delete(listed.keys().next().value!);
  }

  async function readLists(site: Site): Promise<string[]> {
    const start = fetcher.pageUrl(site, site.baseUrl);
    if (!start) return [];
    const sitemap = await fetcher.sitemap(site, start.origin, signal, { files: SITEMAPS_PER_LOOK });
    const result = await read(site, start.href);
    if (result.type !== 'page') return sitemap;
    return [start.href, result.url, ...result.page.links.map((link) => link.url), ...sitemap];
  }

  async function learn({ site, key, origin }: Visit, id: string): Promise<void> {
    const known = stored(site, key);
    const address = known?.url ?? addressOf(site, key, origin);
    let result = await read(site, address);
    // Some servers insist on the final slash, which keys leave out.
    if (!known && result.type === 'gone' && !key.includes('?')) {
      result = await read(site, `${address}/`);
    }
    if (signal.aborted) return;
    // During maintenance every address may lead to the same notice, so this has to last.
    if (known && result.isClosed) {
      pages.noteClosed(site.id, key);
      return settle(id, FORGET_FAILURE);
    }
    const hasMoved = result.type === 'page' && normalizeUrl(result.url) !== key;
    // The website took the page back: deleted, closed to search engines, or replaced by a redirect.
    if (known && (result.type === 'gone' || result.type === 'skipped' || hasMoved)) {
      settle(id, pages.withdraw(site.id, key) ? FORGET_FAILURE : HOUR);
    } else {
      // The limit on the use of the browser starts again every hour.
      settle(id, result.needsBrowser ? HOUR : result.type === 'page' ? REFRESH : FORGET_FAILURE);
      if (result.type === 'page') pages.confirm(site.id, key);
    }
    if (result.type !== 'page') return;

    const page = await follow(site, key, origin, result);
    if (!page || signal.aborted) return;
    const target = normalizeUrl(page.url);
    // The owner may have deleted the page in the meantime.
    if (!mayKeep(site, target)) return;
    if (target !== key && !known) pages.alias(site.id, key, target);
    await pages.save(site, page, { generate: false });
  }

  /**
   * The page that an answer stands for: itself, or the page it names as canonical, which is then read from its own
   * address. Otherwise one page could write the text of another. Null when that page may not be learned.
   */
  async function follow(site: Site, key: string, origin: string, page: FoundPage): Promise<FoundPage | null> {
    const own = normalizeUrl(page.url);
    if (own !== key && !(await isAllowed(site, own))) return null;
    if (!page.canonical) return page;
    const main = normalizeUrl(page.canonical);
    if (isForgotten(site, main)) return null;
    if (!(await isAllowed(site, main)) || !takeBudget(site)) return page;
    const known = stored(site, main);
    const result = await read(site, known?.url ?? addressOf(site, main, origin));
    if (result.type === 'page' && normalizeUrl(result.url) === main) return result;
    return known ? null : page;
  }

  return {
    /** Cheap, and never throws. */
    noteVisit(site: Site, address: string): void {
      if (signal.aborted || !site.settings.behavior.autoLearn) return;
      try {
        const url = fetcher.pageUrl(site, address);
        if (!url) return;
        const key = normalizeUrl(url.href);
        consider(site, key, url.origin);
        // Query strings are usually filters or campaign codes: the plain address is a page as well.
        if (key.includes('?')) consider(site, key.split('?')[0]!, url.origin);
      } catch (err) {
        log.warn('a visit could not be recorded', { error: String(err) });
      }
    },
    async close(): Promise<void> {
      stop.abort();
      queues.clear();
      await Promise.all(workers.values());
    },
  };
}

/** The address as the website writes it. Another spelling that a visitor sends may be answered with a 404. */
function addressOf(site: Site, key: string, visited: string): string {
  const hostOf = (url: string) => normalizeUrl(url).split(/[/?]/)[2];
  const { sources } = site.settings.behavior;
  const own = [site.baseUrl, ...site.allowedOrigins, ...sources].find((url) => hostOf(url) === hostOf(key));
  return (own ? new URL(own).origin : visited) + key.slice(`https://${hostOf(key)}`.length);
}
