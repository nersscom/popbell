import type { CrawlJob } from '../../shared/api.ts';
import { HttpError, type Logger, type Site } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { isPassing, Retries } from '../db/retries.ts';
import { noteEvent } from '../events.ts';
import { newId } from '../security/crypto.ts';
import type { Fetcher, PageResult } from './fetcher.ts';
import type { Pages } from './pages.ts';
import { normalizeUrl } from './url.ts';

const DEFAULT_PAGES = 500;
const MAX_PAGES = 5000;
const CONCURRENCY = 4;
const MAX_ERRORS = 20;
const MAX_FOUND = 20_000;
const SAVE_EVERY_MS = 400;
const KEEP_JOBS = 20;
/** When this share of the known pages of a host would go at once, the website is more likely to be broken. */
const NEARLY_ALL = 0.8;

interface Running {
  siteId: string;
  job: CrawlJob;
  abort: AbortController;
  done: Promise<void>;
}

export function createCrawler(deps: {
  db: Db;
  log: Logger;
  fetcher: Fetcher;
  pages: Pages;
  retryWriteMs?: number;
}) {
  const { db, log, fetcher, pages } = deps;
  const running = new Map<string, Running>();
  const retries = new Retries(log, deps.retryWriteMs);
  const insert = db.prepare('INSERT INTO crawl_jobs (id, site_id, data, started_at) VALUES (?, ?, ?, ?)');
  const update = db.prepare('UPDATE crawl_jobs SET data = ? WHERE id = ?');
  const recent = db.prepare(
    `SELECT data FROM crawl_jobs WHERE site_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ${KEEP_JOBS}`,
  );
  const prune = db.prepare(`
    DELETE FROM crawl_jobs WHERE site_id = ?1 AND id NOT IN (
      SELECT id FROM crawl_jobs WHERE site_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT ${KEEP_JOBS})`);
  const pageUrls = db.prepare(
    "SELECT url FROM documents WHERE site_id = ? AND kind = 'page' ORDER BY updated_at",
  );

  failInterrupted();

  /** A crawl cannot outlive the process, so what still says "running" was cut off by a restart. */
  function failInterrupted(): void {
    const rows = db
      .prepare(`SELECT id, site_id AS siteId, data FROM crawl_jobs WHERE data LIKE '%"status":"running"%'`)
      .all();
    for (const { id, siteId, data } of rows as { id: string; siteId: string; data: string }[]) {
      const job = JSON.parse(data) as CrawlJob;
      if (job.status !== 'running') continue;
      note(job, job.startUrl, 'The server was restarted');
      tx(db, () => {
        update.run(JSON.stringify({ ...job, status: 'failed', finishedAt: Date.now() }), id);
        noteEvent(db, 'crawl.failed', { siteId, ref: id });
      });
    }
  }

  function note(job: CrawlJob, url: string, reason: string): void {
    job.errors = [{ url, reason }, ...job.errors].slice(0, MAX_ERRORS);
  }

  function start(site: Site, opts: { startUrl?: string; maxPages?: number } = {}): CrawlJob {
    const active = [...running.values()].find(
      (run) => run.siteId === site.id && run.job.status === 'running' && !run.abort.signal.aborted,
    );
    if (active) return structuredClone(active.job);

    const { urls } = site.settings.behavior.reading;
    // Chosen single pages are read by themselves: no sitemap, and none of the sources.
    const single = opts.startUrl === undefined && urls.length > 0 ? urls : null;
    const first = fetcher.pageUrl(site, opts.startUrl ?? single?.[0] ?? site.baseUrl);
    if (!first) throw new HttpError(400, 'bad_request', 'The start address is not on an allowed website');
    const limit = Math.min(Math.max(Math.floor(opts.maxPages ?? DEFAULT_PAGES), 1), MAX_PAGES);
    const job: CrawlJob = {
      id: newId('crawl'),
      status: 'running',
      startUrl: first.href,
      found: 0,
      fetched: 0,
      indexed: 0,
      unchanged: 0,
      failed: 0,
      needBrowser: 0,
      kept: 0,
      left: 0,
      errors: [],
      startedAt: Date.now(),
      finishedAt: null,
    };
    insert.run(job.id, site.id, JSON.stringify(job), job.startedAt);
    prune.run(site.id);
    const abort = new AbortController();
    // Whatever a page still waits for, a cancelled job ends now.
    const cancelled = new Promise<void>((resolve) => {
      abort.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const { sources } = site.settings.behavior;
    // From the website's own start page, the accepted sources are read as well. Any other start page stands for itself.
    const isWhole = normalizeUrl(first.href) === normalizeUrl(site.baseUrl);
    const starts = single
      ? single
      : isWhole
        ? [first.href, ...sources.filter((url) => !url.includes('*'))]
        : [first.href];
    const done = Promise.race([crawl(site, job, starts, !single, limit, abort.signal), cancelled])
      .then(() => {
        job.status = abort.signal.aborted ? 'cancelled' : job.indexed + job.unchanged > 0 ? 'done' : 'failed';
      })
      .catch((err) => {
        job.status = abort.signal.aborted ? 'cancelled' : 'failed';
        note(job, job.startUrl, 'The crawl stopped because of an internal error');
        log.error('crawl failed', { site: site.id, error: String(err) });
      })
      .finally(() => {
        job.finishedAt = Date.now();
        try {
          // Until then the database still says "running", so the job stays here to say how it ended.
          retries.run(
            'the end of a crawl',
            () =>
              tx(db, () => {
                update.run(JSON.stringify(job), job.id);
                if (job.status === 'failed') noteEvent(db, 'crawl.failed', { siteId: site.id, ref: job.id });
              }),
            () => running.delete(job.id),
          );
        } catch (err) {
          log.error('the end of a crawl could not be saved', { id: job.id, error: String(err) });
        }
        const { id, status, fetched, indexed, unchanged, failed } = job;
        log.info('crawl finished', { id, site: site.id, status, fetched, indexed, unchanged, failed });
      });
    running.set(job.id, { siteId: site.id, job, abort, done });
    return structuredClone(job);
  }

  async function crawl(
    site: Site,
    job: CrawlJob,
    starts: string[],
    withSitemap: boolean,
    maxPages: number,
    signal: AbortSignal,
  ): Promise<void> {
    /** `isOwn`: stored under its own address, whatever the page names as canonical. */
    let queue: { address: string; isOwn: boolean }[] = [];
    const seen = new Set<string>();
    /** Keys of pages that were read or are being read. */
    const visited = new Set<string>();
    /** Pages that name another address as the original. */
    const copies: { address: string; original: string }[] = [];
    const known = (pageUrls.all(site.id) as { url: string }[]).map(({ url }) => normalizeUrl(url));
    /** Keys of pages whose text was read. */
    const found = new Set<string>();
    /** Known pages that the website has taken back, with the page that their address shows now. */
    const leaving = new Map<string, string | null>();
    /** Known pages whose address leads elsewhere for now. */
    const closed = new Set<string>();
    let limit = maxPages;
    let saved = 0;
    let started = 0;

    const isChosen = (address: string) => fetcher.isChosen(site, address);
    const isSingle = site.settings.behavior.reading.urls.length > 0;

    /** `isStart`: a start page is read for its links, even when it is not among the chosen pages. */
    const enqueue = (address: string, isNext = false, isStart = false) => {
      const url = seen.size < MAX_FOUND ? fetcher.pageUrl(site, address) : null;
      const key = url ? normalizeUrl(url.href) : '';
      if (!url || !key || seen.has(key) || !(isStart || isChosen(url.href))) return;
      seen.add(key);
      queue[isNext ? 'unshift' : 'push']({ address: url.href, isOwn: false });
      job.found = seen.size;
    };

    const drop = (key: string, shows: string | null) => {
      pages.drop(site.id, key);
      if (shows) pages.alias(site.id, key, shows);
    };
    /** What is known goes at the end, when it is clear how much would go. */
    const leave = (key: string, shows: string | null) => {
      if (pages.isStored(site.id, key)) leaving.set(key, shows);
      else drop(key, shows);
    };

    const apply = async (address: string, isOwn: boolean, result: PageResult): Promise<void> => {
      // A failure may be temporary. Everything else says that this address is not a page of its own any more.
      if (result.type === 'failed') return;
      const requested = normalizeUrl(address);
      if (result.isClosed && pages.isStored(site.id, requested)) {
        // During maintenance every address may lead to the same notice, so this has to last.
        if (!pages.noteClosed(site.id, requested)) return void closed.add(requested);
      }
      if (result.type !== 'page') return leave(requested, null);
      if (result.canonical && !isOwn) {
        // The original is read from its own address: one page must not write the text of another.
        copies.push({ address, original: result.canonical });
        enqueue(result.canonical, true);
        return;
      }
      const key = normalizeUrl(result.url);
      if (key !== requested) {
        leave(requested, key);
        // Two addresses of one page: reading it once is enough.
        if (visited.has(key)) return;
        visited.add(key);
      }
      // A chosen path may lead out of the choice. A single page that was asked for is kept wherever it leads.
      if (!isSingle && !isChosen(result.url)) return;
      const isChanged = await pages.save(site, result, { generate: true });
      found.add(key);
      leaving.delete(key);
      if (signal.aborted) return;
      if (isChanged) job.indexed++;
      else job.unchanged++;
    };

    const visit = async (address: string, isOwn: boolean): Promise<void> => {
      const result = await fetcher.read(site, address, signal);
      if (signal.aborted) return;
      job.fetched++;
      let problem = result.type === 'page' ? '' : result.type === 'gone' ? 'HTTP 404' : result.reason;
      try {
        // A page outside the choice is neither stored nor removed.
        if (isChosen(address)) await apply(address, isOwn, result);
      } catch (err) {
        // One page that cannot be stored does not end the crawl.
        problem = 'Could not be stored';
        log.warn('a crawled page could not be stored', { url: address, error: String(err) });
      }
      if (signal.aborted) return;
      if (result.type === 'page') for (const link of result.page.links) enqueue(link.url);
      const isAway = closed.has(normalizeUrl(address));
      if (isAway && result.type === 'page') problem = `Redirects to ${result.url}`;
      if (problem) note(job, address, problem);
      if (problem && (isAway || result.type !== 'skipped')) job.failed++;
      if (result.needsBrowser) job.needBrowser++;
      if (Date.now() - saved >= SAVE_EVERY_MS) {
        saved = Date.now();
        try {
          update.run(JSON.stringify(job), job.id);
        } catch (err) {
          // Only the progress: the end of the crawl is saved in any case.
          if (!isPassing(err)) throw err;
        }
      }
    };

    const drain = async () => {
      const active = new Set<Promise<void>>();
      while (!signal.aborted && (active.size > 0 || (queue.length > 0 && started < limit))) {
        while (queue.length > 0 && active.size < CONCURRENCY && started < limit) {
          const { address, isOwn } = queue.shift()!;
          const key = normalizeUrl(address);
          if (visited.has(key) && !isOwn) continue;
          visited.add(key);
          started++;
          const task: Promise<void> = visit(address, isOwn).finally(() => active.delete(task));
          active.add(task);
        }
        // Empty when the rest of the queue had been read under other addresses.
        if (active.size > 0) await Promise.race(active);
      }
      await Promise.all(active);
    };

    // Short addresses first, so that a page limit keeps the main pages.
    const depth = (url: string) => url.split('/').length;
    for (const start of starts) {
      enqueue(start, false, true);
      if (!withSitemap) continue;
      const listed = await fetcher.sitemap(site, new URL(start).origin, signal);
      for (const url of listed.sort((a, b) => depth(a) - depth(b))) enqueue(url);
    }
    await drain();
    // Known pages that nothing links to any more: this is how deleted ones are noticed.
    for (const { url } of pageUrls.all(site.id) as { url: string }[]) enqueue(url);
    await drain();
    if (signal.aborted) return;
    job.left = queue.filter(({ address }) => !visited.has(normalizeUrl(address))).length;

    // Now it is known which originals exist. A page whose original cannot be read stands for itself.
    queue = [];
    for (const { address, original } of copies) {
      const from = normalizeUrl(address);
      const to = leaving.get(normalizeUrl(original)) ?? pages.keyOf(site.id, original);
      if (to !== from && pages.isStored(site.id, to) && !leaving.has(to)) leave(from, to);
      else queue.push({ address, isOwn: true });
    }
    limit = started + queue.length;
    await drain();
    if (signal.aborted) return;

    for (const host of new Set([...leaving.keys()].map(hostOf))) {
      const here = (keys: Iterable<string>) => [...keys].filter((key) => hostOf(key) === host);
      const away = here(leaving.keys()).length + here(closed).length;
      const asked = here(known).filter((key) => visited.has(key)).length;
      // A website that was built anew has other pages instead. One that is broken has none, or one notice for all.
      const isBroken = away >= asked * NEARLY_ALL && here(found).length <= away / 2;
      for (const key of here(leaving.keys())) {
        if (isBroken && !pages.noteClosed(site.id, key)) closed.add(key);
        else drop(key, leaving.get(key)!);
      }
    }
    job.kept = closed.size;
  }

  return {
    start,
    cancel(jobId: string): void {
      running.get(jobId)?.abort.abort();
    },
    jobs(siteId: string): CrawlJob[] {
      const live = new Map([...running.values()].map((run) => [run.job.id, run.job]));
      return (recent.all(siteId) as { data: string }[]).map(({ data }) => {
        const job = JSON.parse(data) as CrawlJob;
        return structuredClone(live.get(job.id) ?? job);
      });
    },
    async close(): Promise<void> {
      for (const run of running.values()) run.abort.abort();
      await Promise.all([...running.values()].map((run) => run.done));
      retries.close();
    },
  };
}

const hostOf = (key: string) => key.split('/')[2];
