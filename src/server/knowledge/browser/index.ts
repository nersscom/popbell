import type { AdminSystem } from '../../../shared/api.ts';
import type { Config, Logger } from '../../contracts.ts';
import type { CdpEvent } from './cdp.ts';
import { type Chrome, ChromeError, findChrome, startChrome } from './chrome.ts';
import { createFileCache, type Fetch } from './network.ts';
import { showPage, type Visit } from './page.ts';
import type { Snapshot } from './snapshot.ts';

const PAGE_MS = 15_000;
const IDLE_MS = 60_000;
/** After a failed start. */
const RETRY_MS = 5 * 60_000;
const PAGES_PER_BROWSER = 100;

export type Browser = ReturnType<typeof createBrowser>;

/** The browser cannot be used now. The page itself may be fine. */
export class BrowserUnavailable extends Error {}

/** Shows pages in Chrome and returns the document as it is after its scripts have run. One page at a time. */
export function createBrowser(deps: {
  config: Pick<Config, 'chromePath' | 'chromeSandbox' | 'allowPrivateNetwork' | 'version'>;
  log: Logger;
  fetch: Fetch;
  /** For tests. */
  pageMs?: number;
  idleMs?: number;
  startMs?: number;
}) {
  const { config, log, fetch, pageMs = PAGE_MS, idleMs = IDLE_MS, startMs } = deps;
  let chrome: Chrome | null = null;
  let onEvent: (event: CdpEvent) => void = () => {};
  let cache = createFileCache();
  let pages = 0;
  let turn: Promise<unknown> = Promise.resolve();
  /** Ends when the last browser is gone, with its files. */
  let stopping: Promise<void> = Promise.resolve();
  let idle: NodeJS.Timeout | undefined;
  /** Set after a failed start. */
  let retryAt = 0;
  const stopped = new AbortController();
  if (config.chromePath && !findChrome(config.chromePath)) {
    log.warn('There is no browser at POPBELL_CHROME: pages that need JavaScript stay unread', {
      path: config.chromePath,
    });
  }
  const agent = `(compatible; Popbell/${config.version}; website assistant)`;

  async function start(): Promise<Chrome> {
    const path = findChrome(config.chromePath);
    if (!path) throw new BrowserUnavailable('There is no browser');
    if (Date.now() < retryAt) throw new BrowserUnavailable('The browser does not start');
    let started: Chrome | null = null;
    try {
      started = await startChrome(path, {
        sandbox: config.chromeSandbox,
        onEvent: (event) => onEvent(event),
        signal: stopped.signal,
        startMs,
      });
      // On the browser itself, so it covers every frame, worker and window that a page may open.
      await started.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await started.cdp.send('Target.setDiscoverTargets', { discover: true });
    } catch (err) {
      await started?.kill();
      if (stopped.signal.aborted) throw new BrowserUnavailable('The server is stopping');
      retryAt = Date.now() + RETRY_MS;
      log.error(err instanceof ChromeError ? err.message : `The browser is of no use: ${err}`, { path });
      throw new BrowserUnavailable('The browser does not start');
    }
    const { ended } = started;
    void ended.then(() => {
      if (chrome?.ended === ended) return stop();
    });
    retryAt = 0;
    pages = 0;
    cache = createFileCache();
    return started;
  }

  async function stop(): Promise<void> {
    clearTimeout(idle);
    const running = chrome;
    chrome = null;
    // After a crash it may be on its way already.
    if (running) stopping = running.kill();
    await stopping;
  }

  function stopInTurn(): void {
    turn = turn.then(stop);
  }

  async function show(visit: Visit, signal: AbortSignal): Promise<Snapshot> {
    signal.throwIfAborted();
    clearTimeout(idle);
    chrome ??= await start();
    let isHealthy = false;
    try {
      const snapshot = await showPage(visit, {
        chrome,
        network: { fetch, allowPrivate: config.allowPrivateNetwork, cache },
        userAgent: `${chrome.userAgent.replace('HeadlessChrome', 'Chrome')} ${agent}`,
        listen: (listener) => {
          onEvent = listener;
        },
        signal,
        pageMs,
      });
      isHealthy = ++pages < PAGES_PER_BROWSER;
      return snapshot;
    } finally {
      onEvent = () => {};
      // After anything unusual a new browser is the only one that is certainly clean.
      if (!isHealthy || stopped.signal.aborted) await stop();
      else idle = setTimeout(stopInTurn, idleMs).unref();
    }
  }

  return {
    state(): AdminSystem['browser'] {
      if (!config.chromePath) return 'off';
      if (!findChrome(config.chromePath)) return 'missing';
      return retryAt ? 'failed' : 'ready';
    },

    /** Whether it makes sense to ask for a page now. */
    isUsable: () => findChrome(config.chromePath) !== null && Date.now() >= retryAt,

    /** Rejects with BrowserUnavailable, with the error of `visit.open`, or with a sentence about the page. */
    read(visit: Visit, signal: AbortSignal): Promise<Snapshot> {
      const both = AbortSignal.any([signal, stopped.signal]);
      const result = turn.then(() => show(visit, both));
      turn = result.catch(() => {});
      return result;
    },

    async close(): Promise<void> {
      stopped.abort(new Error('The server is stopping'));
      await turn;
      await stop();
    },
  };
}
