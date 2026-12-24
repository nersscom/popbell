import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { matchPath } from '../../shared/glob.ts';
import type { Config, Site, SiteStore } from '../contracts.ts';
import type { safeFetch } from '../security/ssrf.ts';
import { pause, workApart } from './apart.ts';
import { type Browser, BrowserUnavailable } from './browser/index.ts';
import { needsBrowser } from './browser/shell.ts';
import { sizeOf } from './chunk.ts';
import { withDeadline } from './deadline.ts';
import { decodeText, kindOf, linkedKind, readLinkedFile } from './decode.ts';
import { type Extracted, extractHtml, type Link, parseRobotsRules } from './extract.ts';
import { parseRobots, type Robots } from './robots.ts';
import { normalizeUrl, parseWebUrl } from './url.ts';

export type Fetch = typeof safeFetch;

export interface FoundPage {
  /** The address that answered, after redirects. */
  url: string;
  /** Another address of this website that the page names as the original. */
  canonical: string | null;
  page: Extracted;
  readBy: 'text' | 'browser';
}

export type PageResult = (
  | ({ type: 'page' } & FoundPage)
  /** 404 or 410. */
  | { type: 'gone' }
  | { type: 'skipped'; reason: string }
  | { type: 'failed'; reason: string }
) & {
  /** A temporary redirect to another address, 401 or 403: maintenance, a check for robots, or a page behind a login. */
  isClosed?: boolean;
  /** The text appears only in a browser, and none could be used. The page then has its description at best. */
  needsBrowser?: boolean;
};

type Response = Awaited<ReturnType<Fetch>>;

/** Thrown to the browser when the page moves on to an address that settles the matter. */
class Ended extends Error {
  readonly result: PageResult;
  constructor(result: PageResult) {
    super('The visit has ended');
    this.result = result;
  }
}

/** A shell without a description holds a "Loading" notice at best. */
const NO_TEXT: PageResult = {
  type: 'failed',
  reason: 'No readable text, maybe the page needs JavaScript',
};

const AGENT = 'Popbell';
const MAX_HTML = 3_000_000;
const MAX_FILE = 10_000_000;
/** From here on, reading a page keeps visitors waiting: three megabytes take one to three seconds. */
const LARGE_HTML = 100_000;
const MAX_SITEMAP = 20_000_000;
/** Of one sitemap. The format allows no more either. */
const MAX_ENTRIES = 50_000;
const TIMEOUT = 15_000;
/** Robots, the wait for a turn, the page and reading a long file together. */
const MAX_READ = 120_000;
/** The browser shows one page at a time and limits each of them, so this only bounds the queue. */
const MAX_BROWSER_QUEUE = 10 * 60_000;
/** Documents that one visit may load. Some pages load themselves again once; others never stop. */
const MAX_DOCUMENTS = 6;
/** How long a host is remembered as one whose pages gain text in the browser, or do not. */
const HOST_TTL = 24 * 60 * 60_000;
const ROBOTS_TTL = 60 * 60_000;
const MAX_CRAWL_DELAY = 10_000;
const MAX_HOSTS = 500;

/** Files that are never worth a request, or that nothing here can read, such as old Office formats. */
const NOT_A_PAGE =
  /\.(jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|css|m?js|json|xml|rss|atom|txt|zip|gz|tgz|rar|7z|exe|dmg|apk|ipa|iso|msi|deb|rpm|mp[34]|m4[av]|mov|avi|webm|wav|ogg|flac|woff2?|ttf|otf|eot|doc|xls|ppt)$/i;

export interface Markup {
  html: string;
  url: string;
}
export interface ReadMarkup {
  page: Extracted;
  /** Without the description that stands in for missing text. */
  text: string;
  need: ReturnType<typeof needsBrowser>;
}

export function readMarkup({ html, url }: Markup): ReadMarkup {
  const page = extractHtml(html, url);
  const { content, description } = page;
  const text =
    description && content.startsWith(description) ? content.slice(description.length).trim() : content;
  return { page, text, need: needsBrowser(html, text) };
}

/** Without delay for visitors, however large the page is. */
function readApart(markup: Markup, signal: AbortSignal): ReadMarkup | Promise<ReadMarkup> {
  const read = () => readMarkup(markup);
  return markup.html.length < LARGE_HTML ? read() : workApart(markup, read, signal);
}

/** Reads pages politely: robots.txt, a pause between requests to one host, and only addresses of the site. */
export function createFetcher(deps: {
  fetch: Fetch;
  sites: Pick<SiteStore, 'isOriginAllowed' | 'isOriginReadable'>;
  config: Pick<Config, 'allowPrivateNetwork' | 'version'>;
  browser: Pick<Browser, 'isUsable' | 'read'>;
  delayMs: number;
  timeoutMs?: number;
}) {
  const { fetch, sites, config, browser, delayMs, timeoutMs = TIMEOUT } = deps;
  const robots = new Map<string, { value: Promise<Robots>; expires: number }>();
  const nextSlot = new Map<string, number>();
  const gains = new Map<string, { value: boolean; expires: number }>();
  const headers = {
    'user-agent': `Mozilla/5.0 (compatible; ${AGENT}/${config.version}; website assistant)`,
    accept: 'text/html,application/xhtml+xml,application/pdf;q=0.8,*/*;q=0.1',
  };

  function request(url: string, maxBytes: number, signal?: AbortSignal, redirect?: 'manual') {
    const options = {
      allowPrivate: config.allowPrivateNetwork,
      maxBytes,
      timeoutMs,
      headers,
      signal,
      redirect,
    };
    return withDeadline(fetch(url, options), timeoutMs + 1000, signal);
  }

  /** http or https and "www." make no difference. */
  const bareHost = (url: URL) => url.host.replace(/^www\./, '');
  const originsOf = (url: URL) =>
    ['https://', 'http://'].flatMap((scheme) => [scheme + bareHost(url), `${scheme}www.${bareHost(url)}`]);

  /** Origins that may be read. */
  const isReadable = (site: Site, url: URL) =>
    originsOf(url).some((origin) => sites.isOriginReadable(site, origin));

  /**
   * Whether an address may be read because this page names it. The website itself may name every source that the owner
   * has accepted. A source belongs to somebody else and speaks only for itself: it could name a search page of the
   * website whose address holds words of its own, and they would be quoted as words of the website.
   */
  function mayLeadTo(site: Site, from: URL, to: URL): boolean {
    if (!isReadable(site, to)) return false;
    return (
      bareHost(from) === bareHost(to) || originsOf(from).some((origin) => sites.isOriginAllowed(site, origin))
    );
  }

  function robotsOf(origin: string): Promise<Robots> {
    const cached = robots.get(origin);
    if (cached && cached.expires > Date.now()) return cached.value;
    const value = request(`${origin}/robots.txt`, 500_000)
      .then((res) => parseRobots(res.status === 200 ? decodeText(res.body) : '', AGENT))
      // An unreachable server fails on the page itself, with a better message.
      .catch(() => parseRobots('', AGENT));
    if (robots.size >= MAX_HOSTS) robots.delete(robots.keys().next().value!);
    robots.set(origin, { value, expires: Date.now() + ROBOTS_TTL });
    return value;
  }

  async function waitForTurn(url: URL, rules: Robots, signal: AbortSignal): Promise<void> {
    const pause = Math.max(delayMs, Math.min((rules.crawlDelay ?? 0) * 1000, MAX_CRAWL_DELAY));
    const now = Date.now();
    const slot = Math.max(nextSlot.get(url.host) ?? 0, now);
    if (nextSlot.size >= MAX_HOSTS) for (const [host, at] of nextSlot) if (at < now) nextSlot.delete(host);
    nextSlot.set(url.host, slot + pause);
    if (slot > now) await sleep(slot - now, undefined, { signal });
  }

  /** Whether the owner's choice of pages, `behavior.reading`, takes in this address. */
  function isChosen(site: Site, address: string): boolean {
    const { include, exclude, urls } = site.settings.behavior.reading;
    if (include.length + exclude.length + urls.length === 0) return true;
    const url = parseWebUrl(address);
    if (!url) return false;
    // The choice is about the website itself. An accepted source on another host is read whole.
    if (!originsOf(url).some((origin) => sites.isOriginAllowed(site, origin))) return true;
    if (urls.length > 0) {
      const key = normalizeUrl(url.href);
      return urls.some((chosen) => normalizeUrl(chosen) === key);
    }
    // A path without a wildcard stands for that page and everything below it.
    const isAt = (pattern: string) =>
      matchPath(pattern.includes('*') ? pattern : `${pattern.replace(/\/+$/, '')}/**`, url.pathname);
    return (include.length === 0 || include.some(isAt)) && !exclude.some(isAt);
  }

  return {
    isReadable,
    isChosen,

    /** Null for addresses outside the site and for files that are not pages. */
    pageUrl(site: Site, input: string): URL | null {
      const url = parseWebUrl(input);
      if (!url || NOT_A_PAGE.test(url.pathname) || !isReadable(site, url)) return null;
      url.hash = '';
      return url;
    },

    /**
     * Never rejects, and returns at once when the signal fires. `mayUseBrowser` is asked right before the browser would
     * be used.
     */
    async read(
      site: Site,
      address: string,
      signal: AbortSignal,
      { mayUseBrowser }: { mayUseBrowser?: () => boolean } = {},
    ): Promise<PageResult> {
      try {
        const ended = AbortSignal.any([signal, AbortSignal.timeout(MAX_READ)]);
        const { result, shell } = await withDeadline(
          readPage(site, new URL(address), ended),
          MAX_READ,
          signal,
        );
        if (!shell) return result;
        const isUsable = browser.isUsable() && (mayUseBrowser?.() ?? true);
        const shown =
          isUsable && (await withDeadline(show(site, result, shell, signal), MAX_BROWSER_QUEUE, signal));
        if (shown || shell.need === 'maybe') return shown || result;
        const isNotice = result.type === 'page' && !result.page.description;
        return { ...(isNotice ? NO_TEXT : result), needsBrowser: true };
      } catch (err) {
        return { type: 'failed', reason: err instanceof Error ? err.message : 'Could not be read' };
      }
    },

    /** Addresses from the sitemaps that robots.txt names, or /sitemap.xml. */
    async sitemap(
      site: Site,
      origin: string,
      signal: AbortSignal,
      { limit = 5000, files = 50 } = {},
    ): Promise<string[]> {
      const start = new URL(origin);
      const named = (await withDeadline(robotsOf(origin), MAX_READ, signal)).sitemaps;
      const queue = named.length > 0 ? named.slice(0, files) : [`${origin}/sitemap.xml`];
      const pages = new Set<string>();
      for (let read = 0; read < queue.length && pages.size < limit; read++) {
        const url = parseWebUrl(queue[read]!, origin);
        if (signal.aborted || !url || !mayLeadTo(site, start, url)) continue;
        const xml = await request(url.href, MAX_SITEMAP, signal)
          .then((res) => (res.status === 200 ? unpack(res.body) : ''))
          .catch(() => '');
        const isIndex = /<sitemapindex[\s>]/i.test(xml.slice(0, 5000));
        let entries = 0;
        for (const [, text] of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]{1,2100})/gi)) {
          if (++entries > MAX_ENTRIES || (isIndex ? queue.length >= files : pages.size >= limit)) break;
          // Tens of thousands of foreign addresses take a while. The pauses let answers to visitors through.
          if (entries % 1000 === 0) await pause();
          const loc = parseWebUrl(text!.trim().replace(/&amp;/g, '&'), url.href);
          if (!loc || !mayLeadTo(site, start, loc)) continue;
          if (isIndex) queue.push(loc.href);
          else pages.add(loc.href);
        }
      }
      return [...pages];
    },
  };

  async function readPage(site: Site, url: URL, signal: AbortSignal): Promise<Draft> {
    const rules = await robotsOf(url.origin);
    if (!rules.allows(url)) return { result: { type: 'skipped', reason: 'robots.txt does not allow it' } };
    await waitForTurn(url, rules, signal);
    const res = await request(url.href, kindOf(url.pathname) ? MAX_FILE : MAX_HTML, signal);
    if (res.status === 404 || res.status === 410) return { result: { type: 'gone' } };
    if (res.status !== 200) {
      const isClosed = res.status === 401 || res.status === 403;
      return { result: { type: 'failed', reason: `HTTP ${res.status}`, isClosed } };
    }
    const isClosed = res.isDetour && normalizeUrl(res.url) !== normalizeUrl(url.href);
    const { result, shell } = await judge(site, res, url, signal);
    return { result: { ...result, isClosed }, shell };
  }

  async function judge(site: Site, res: Response, asked: URL, signal: AbortSignal): Promise<Draft> {
    const final = new URL(res.url);
    if (!mayLeadTo(site, asked, final))
      return { result: { type: 'skipped', reason: `Redirects to ${final.host}` } };
    if (final.href !== asked.href && !(await robotsOf(final.origin)).allows(final)) {
      return { result: { type: 'skipped', reason: 'robots.txt does not allow it' } };
    }
    return interpret(site, res, final, signal);
  }

  async function interpret(site: Site, res: Response, final: URL, signal: AbortSignal): Promise<Draft> {
    const type = res.headers.get('content-type') ?? '';
    if (parseRobotsRules(res.headers.get('x-robots-tag') ?? '').noindex) {
      return { result: { type: 'skipped', reason: 'Marked noindex' } };
    }

    const kind = linkedKind(final.pathname, type, res.body);
    if (kind) {
      const file = await readLinkedFile(kind, res.body, decodeURIComponentSafe(final.pathname), signal);
      const page = { ...file, description: '', canonical: null, lang: '' };
      return {
        result: {
          type: 'page',
          url: final.href,
          canonical: null,
          page: { ...page, noindex: false, nofollow: true, links: [] },
          readBy: 'text',
        },
      };
    }
    if (type && !/html|text\/plain/i.test(type)) {
      return { result: { type: 'skipped', reason: 'Not an HTML page' } };
    }

    const html = decodeText(res.body, type);
    const { page, text, need } = await readApart({ html, url: final.href }, signal);
    const result = resultOf(site, page, res, 'text');
    if (result.type === 'skipped') return { result };
    if (need === 'no' || (need === 'maybe' && gainOf(final.host) === false)) return { result };
    return { result, shell: { res, need, text, lang: page.lang, links: page.links } };
  }

  function resultOf(site: Site, page: Extracted, res: Response, readBy: FoundPage['readBy']): PageResult {
    const final = new URL(res.url);
    const header = parseRobotsRules(res.headers.get('x-robots-tag') ?? '');
    if (header.noindex || page.noindex) return { type: 'skipped', reason: 'Marked noindex' };
    if (header.nofollow || page.nofollow) page.links = [];
    // What nobody has accepted stays: the owner is shown where the pages lead.
    page.links = page.links.filter(({ url }) => {
      const to = new URL(url);
      return mayLeadTo(site, final, to) || !isReadable(site, to);
    });
    if (!page.content) return NO_TEXT;
    return { type: 'page', url: final.href, canonical: canonicalOf(site, page, final), page, readBy };
  }

  function gainOf(host: string): boolean | undefined {
    const known = gains.get(host);
    return known && known.expires > Date.now() ? known.value : undefined;
  }

  function rememberGain(host: string, value: boolean): void {
    gains.delete(host);
    gains.set(host, { value, expires: Date.now() + HOST_TTL });
    if (gains.size > MAX_HOSTS) gains.delete(gains.keys().next().value!);
  }

  /** The page after its scripts have run. Null when the browser cannot be used now, or was of no use. */
  async function show(
    site: Site,
    plain: PageResult,
    shell: Shell,
    signal: AbortSignal,
  ): Promise<PageResult | null> {
    let res = shell.res;
    const { host } = new URL(res.url);
    let documents = 0;
    /** The answer to every address that the page itself opens, under the same rules as any other. */
    const open = async (address: string): Promise<Response> => {
      documents++;
      if (documents === 1) return res;
      if (documents > MAX_DOCUMENTS) {
        throw new Ended({ type: 'failed', reason: 'The page keeps moving to other addresses' });
      }
      const url = new URL(address);
      if (!mayLeadTo(site, new URL(res.url), url)) {
        throw new Ended({ type: 'skipped', reason: `Redirects to ${url.host}` });
      }
      const rules = await robotsOf(url.origin);
      if (!rules.allows(url)) throw new Ended({ type: 'skipped', reason: 'robots.txt does not allow it' });
      await waitForTurn(url, rules, signal);
      const next = await request(url.href, MAX_HTML, signal, 'manual');
      if (next.status >= 300 && next.status < 400) return next;
      if (next.status !== 200) throw new Ended({ type: 'failed', reason: `HTTP ${next.status}` });
      if (!/html/i.test(next.headers.get('content-type') ?? 'text/html')) {
        throw new Ended({ type: 'skipped', reason: 'Not an HTML page' });
      }
      res = next;
      return next;
    };

    try {
      const { html, location } = await browser.read(
        { url: res.url, lang: languageOf(shell.lang), open },
        signal,
      );
      const { page, text } = await readApart({ html, url: res.url }, signal);
      const hasGained = sizeOf(text) > sizeOf(shell.text) * 1.3 + 20;
      if (hasGained || shell.need === 'maybe') rememberGain(host, hasGained);
      const hasMoved = normalizeUrl(res.url) !== normalizeUrl(shell.res.url);
      if (!hasGained && !hasMoved) {
        // What the server sent was all there is.
        if (shell.need === 'maybe' || page.description) return plain;
        return { type: 'failed', reason: 'No readable text, not even in a browser' };
      }
      const known = new Set(page.links.map((link) => link.url));
      page.links.push(...shell.links.filter((link) => !hasMoved && !known.has(link.url)));
      const result = resultOf(site, page, res, 'browser');
      if (result.type === 'page') result.canonical ??= movedTo(site, location, new URL(res.url));
      // A script decides on each visit where it leads, so this is never for good.
      return { ...result, isClosed: plain.isClosed || hasMoved };
    } catch (err) {
      if (err instanceof Ended) return { ...err.result, isClosed: err.result.type === 'skipped' };
      if (err instanceof BrowserUnavailable) return null;
      if (shell.need === 'maybe') return plain;
      throw err;
    }
  }

  /**
   * The address that scripts have put into the address bar, when it is another page. Like a canonical link it is only a
   * hint, and that page is read from its own address.
   */
  function movedTo(site: Site, location: string, final: URL): string | null {
    const url = parseWebUrl(location);
    if (!url || !mayLeadTo(site, final, url)) return null;
    const pathOf = (address: URL) => normalizeUrl(address.href).split('?')[0];
    if (pathOf(url) === pathOf(final)) return null;
    url.hash = '';
    return url.href;
  }

  /** Null when the page is its own original. Many sites point every page at the home page by mistake. */
  function canonicalOf(site: Site, page: Extracted, final: URL): string | null {
    const canonical = page.canonical ? parseWebUrl(page.canonical) : null;
    if (!canonical || !mayLeadTo(site, final, canonical)) return null;
    if (canonical.pathname === '/' && !canonical.search && final.pathname !== '/') return null;
    if (normalizeUrl(canonical.href) === normalizeUrl(final.href)) return null;
    canonical.hash = '';
    return canonical.href;
  }
}

/** A result, and what a browser needs to improve it when there may be more to the page. */
interface Draft {
  result: PageResult;
  shell?: Shell;
}

interface Shell {
  res: Response;
  need: 'yes' | 'maybe';
  text: string;
  lang: string;
  links: Link[];
}

/** As browsers write it, or "" for what is no language. The page decides what stands in its lang attribute. */
function languageOf(lang: string): string {
  try {
    return Intl.getCanonicalLocales(lang)[0] ?? '';
  } catch {
    return '';
  }
}

async function unpack(body: Uint8Array): Promise<string> {
  const zipped = body[0] === 0x1f && body[1] === 0x8b;
  return decodeText(zipped ? await promisify(gunzip)(body, { maxOutputLength: MAX_SITEMAP }) : body);
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export type Fetcher = ReturnType<typeof createFetcher>;
