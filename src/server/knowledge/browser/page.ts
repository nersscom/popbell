import { setTimeout as sleep } from 'node:timers/promises';
import type { SafeFetchResult } from '../../security/ssrf.ts';
import type { CdpEvent } from './cdp.ts';
import type { Chrome } from './chrome.ts';
import { createNetwork, type NetworkOptions } from './network.ts';
import { type Snapshot, takeSnapshot } from './snapshot.ts';

/** Memory of the whole browser, looked at several times a second. */
const MAX_MEMORY = 1_000_000_000;
const MEMORY_EVERY = 250;
const MAX_HTML = 3_000_000;
/** Messages about one page. A script can cause them without end, and each one costs this process time. */
const MAX_EVENTS = 10_000;
/** A page that has not even answered this long after its deadline is stuck in a script. */
const GRACE = 1500;

const LOOK_EVERY = 200;
/** Fewer characters than this may be a "Loading" notice or only the menu. */
const ENOUGH = 200;
/** How long nothing may change until the page counts as finished. */
const SETTLED = 700;
const SETTLED_BUT_BUSY = 3000;
const SETTLED_WITHOUT_TEXT = 4000;

const STUCK = 'The page keeps the browser busy without end';

export interface Visit {
  url: string;
  /** For pages that ask the browser which language to show. Empty: its own. */
  lang: string;
  /**
   * Called for the page itself, for every redirect and for each address that its scripts move on to. An error ends the
   * visit and becomes its result.
   */
  open(url: string): Promise<SafeFetchResult>;
}

/** Shows one page in a context of its own, which is empty before and gone afterwards. */
export async function showPage(
  visit: Visit,
  opts: {
    chrome: Chrome;
    network: NetworkOptions;
    userAgent: string;
    listen(listener: (event: CdpEvent) => void): void;
    signal: AbortSignal;
    pageMs: number;
  },
): Promise<Snapshot> {
  const { chrome, userAgent, signal, pageMs } = opts;
  const { cdp } = chrome;
  const until = Date.now() + pageMs;
  const visiting = new AbortController();
  const failed = new Promise<never>((_, reject) => {
    visiting.signal.addEventListener('abort', () => reject(visiting.signal.reason), { once: true });
  });
  failed.catch(() => {});
  const fail = (reason: string) => visiting.abort(new Error(reason));
  const cancel = () => fail('Cancelled');
  signal.addEventListener('abort', cancel, { once: true });
  // It may have fired while the browser was starting.
  if (signal.aborted) cancel();
  void chrome.ended.then(() => fail('The browser crashed on this page'));
  const deadline = setTimeout(() => fail(STUCK), pageMs + GRACE);
  const watch = setInterval(async () => {
    const used = await chrome.memory().catch(() => null);
    if (used && used > MAX_MEMORY) fail('The page needs too much memory');
  }, MEMORY_EVERY);

  async function show(): Promise<Snapshot> {
    const { browserContextId } = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId });
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const tell = <T>(method: string, params?: object) => cdp.send<T>(method, params, sessionId);
    const network = createNetwork({
      ...opts.network,
      cdp,
      mainFrame: targetId,
      userAgent,
      open: visit.open,
      onStop: (err) => visiting.abort(err),
      signal: visiting.signal,
    });
    let events = 0;
    opts.listen(({ method, params, sessionId }) => {
      if (++events > MAX_EVENTS) fail(STUCK);
      else if (method === 'Fetch.requestPaused') network.handle(params);
      else if (method === 'Target.targetCrashed') fail('The page crashed');
      else if (method === 'Page.javascriptDialogOpening') {
        const accept = params.type === 'beforeunload';
        cdp.send('Page.handleJavaScriptDialog', { accept }, sessionId).catch(() => {});
      }
    });
    await tell('Page.enable');
    await tell('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: visit.lang });
    // High enough for most content that waits until it is scrolled to.
    const size = { width: 1280, height: 6000, deviceScaleFactor: 1, mobile: false };
    await tell('Emulation.setDeviceMetricsOverride', size);
    const { errorText } = await tell<{ errorText?: string }>('Page.navigate', { url: visit.url });
    if (errorText) throw new Error(`The browser could not open the page (${errorText})`);
    const snapshot = await settle((withHtml) => look(targetId, sessionId, withHtml), network.quietFor);
    await cdp.send('Target.disposeBrowserContext', { browserContextId });
    return snapshot;
  }

  /** Null, or an error, while the page moves on to another document. */
  async function look(frameId: string, sessionId: string, withHtml: boolean): Promise<Snapshot | null> {
    // This world is gone after every navigation, so each look asks for the current one.
    const world = await cdp.send<{ executionContextId: number }>(
      'Page.createIsolatedWorld',
      { frameId, worldName: 'popbell' },
      sessionId,
    );
    const { result } = await cdp.send<{ result: { value?: Snapshot } }>(
      'Runtime.evaluate',
      {
        expression: `(${takeSnapshot})(${withHtml}, ${MAX_HTML})`,
        contextId: world.executionContextId,
        returnByValue: true,
      },
      sessionId,
    );
    const seen = result.value;
    // The browser's own error page is no text of the website.
    return seen && /^https?:/.test(seen.location) ? seen : null;
  }

  /** Waits until no request is under way and the text no longer changes, at most until the deadline. */
  async function settle(
    take: (withHtml: boolean) => Promise<Snapshot | null>,
    quietFor: () => number,
  ): Promise<Snapshot> {
    let length = -1;
    let since = Date.now();
    for (;;) {
      const started = Date.now();
      const seen = await take(false).catch(() => null);
      const now = Date.now();
      // Counters and slideshows change a little all the time.
      if (!seen || Math.abs(seen.length - length) > Math.max(20, length * 0.02)) {
        length = seen?.length ?? -1;
        since = now;
      }
      const still = now - since;
      const quiet = Math.min(still, quietFor());
      const isReady = seen?.isLoaded && length >= ENOUGH && (quiet >= SETTLED || still >= SETTLED_BUT_BUSY);
      if (isReady || quiet >= SETTLED_WITHOUT_TEXT || now >= until) {
        const last = await take(true).catch(() => null);
        if (last) return last;
        if (now >= until) throw new Error('The page never finished loading');
      }
      await sleep(Math.max(LOOK_EVERY, (now - started) * 3), undefined, { signal: visiting.signal });
    }
  }

  try {
    return await Promise.race([show(), failed]);
  } finally {
    clearTimeout(deadline);
    clearInterval(watch);
    signal.removeEventListener('abort', cancel);
    visiting.abort(new Error('The visit is over'));
  }
}
