import type { InstallCheck } from '../../shared/api.ts';
import { type Config, HttpError, type Site, type SiteStore } from '../contracts.ts';
import { decodeText } from '../knowledge/decode.ts';
import { readTag } from '../knowledge/dom.ts';
import { safeFetch } from '../security/ssrf.ts';
import { blocksRequest, blocksScript, type Policy, parsePolicies, parsePolicy } from './csp.ts';

type Verdict = Pick<InstallCheck, 'result' | 'detail'>;

const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 5;
const MAX_DETAIL = 400;
/** Of each, scripts named like ours and policies in the page. All policies are held against every script. */
const MAX_FOUND = 20;

/** What a check has to know about this server. */
export interface Installation {
  site: Pick<Site, 'id'>;
  /** This server's address as the console sees it. */
  server: string;
  isServer(origin: string): boolean;
  /** Which site a script without data-site gets on this page. */
  siteAt(origin: string): string | null;
}

/** Reads one page of the website as any visitor's browser would, and looks for the script. */
export async function checkInstall(
  { config, sites }: { config: Config; sites: SiteStore },
  site: Site,
  address: string,
  installation: Omit<Installation, 'site' | 'siteAt'>,
): Promise<InstallCheck> {
  let url = pageAddress(address || site.baseUrl);
  const answer = (verdict: Verdict): InstallCheck => ({
    url: url.href,
    ...verdict,
    detail: verdict.detail.slice(0, MAX_DETAIL),
  });
  let from = '';
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    // Also after a redirect: visitors end up there, and the assistant would refuse to work.
    if (!sites.isOriginAllowed(site, url.origin)) {
      const how = from && `The page redirects from ${from}. `;
      return answer({
        result: 'origin',
        detail: `${how}${url.origin} is not on the list of allowed websites.`,
      });
    }
    let res: Awaited<ReturnType<typeof safeFetch>>;
    try {
      res = await safeFetch(url.href, {
        allowPrivate: config.allowPrivateNetwork || isThisServer(url, config),
        maxBytes: MAX_BYTES,
        timeoutMs: TIMEOUT_MS,
        redirect: 'manual',
        headers: {
          'user-agent': `Mozilla/5.0 (compatible; Popbell/${config.version}; website assistant)`,
          accept: 'text/html,application/xhtml+xml',
        },
      });
    } catch (err) {
      return answer({
        result: 'unreachable',
        detail: err instanceof Error ? err.message : 'Connection failed',
      });
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location && URL.canParse(location, url)) {
      from = url.href;
      url = new URL(location, url);
      url.hash = '';
      continue;
    }
    if (res.status !== 200) return answer({ result: 'unreachable', detail: `HTTP ${res.status}` });
    const type = res.headers.get('content-type') ?? '';
    if (type && !/html/i.test(type)) {
      return answer({ result: 'unreachable', detail: `This is not an HTML page, but ${type}` });
    }
    const policies = parsePolicies(res.headers.get('content-security-policy') ?? '');
    const siteAt = (origin: string) => sites.resolve(undefined, origin)?.id ?? null;
    return answer(judge(decodeText(res.body, type), url, policies, { ...installation, site, siteAt }));
  }
  return answer({ result: 'unreachable', detail: 'Too many redirects' });
}

/**
 * A page of this server, mostly the demo website. What the request says about our address does not count: it could name
 * a neighbour.
 */
function isThisServer(url: URL, { publicUrl, port }: Config): boolean {
  const own = [publicUrl, `http://localhost:${port}`, `http://127.0.0.1:${port}`];
  return own.some((address) => address !== '' && url.origin === new URL(address).origin);
}

function pageAddress(input: string): URL {
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new HttpError(400, 'bad_request', 'url must be the address of a page');
  }
  url.hash = '';
  return url;
}

/** Tools that add scripts to a page after it has loaded. */
const TAG_MANAGERS: [name: string, trace: RegExp][] = [
  ['Google Tag Manager', /googletagmanager\.com\/(gtm\.js|ns\.html)|\bGTM-[A-Z0-9]{4,}/],
  ['Adobe Experience Platform Tags', /assets\.adobedtm\.com/],
  ['Tealium', /tags\.tiqcdn\.com/],
  ['Matomo Tag Manager', /\/js\/container_\w+\.js/],
  ['Segment', /cdn\.segment\.com/],
];

/** What the HTML of a page says about the script. */
export function judge(html: string, page: URL, header: Policy[], installation: Installation): Verdict {
  const { scripts, policies, base, manager, loaders } = readPage(html, page);
  let first: Verdict | null = null;
  for (const { attrs, policiesBefore } of scripts) {
    const src = attrs.src?.trim();
    if (!src || !URL.canParse(src, base)) continue;
    const url = new URL(src, base);
    if (!url.pathname.endsWith('/popbell.js')) continue;
    const verdict = judgeScript(attrs, url, page, {
      ...installation,
      loading: [...header, ...policies.slice(0, policiesBefore)],
      asking: [...header, ...policies],
    });
    first ??= verdict;
    // The first copy that runs is the one that visitors get.
    if (verdict.result !== 'csp' && verdict.result !== 'later') return verdict;
  }
  if (first) return first;
  // Next.js keeps the line in the data of the page, and plugins that speed up a website rewrite the tag.
  if (loaders.some((text) => text.includes('popbell.js') && text.includes(installation.site.id))) {
    return {
      result: 'later',
      detail:
        'Another script on the page names /popbell.js and this site, and will load it in the browser. This check runs no scripts: open the page to find out.',
    };
  }
  const later = manager
    ? `The page loads ${manager}, which may add it later.`
    : 'JavaScript on the page may still add it later.';
  return {
    result: 'missing',
    detail: `There is no <script> tag for /popbell.js in the HTML. ${later} This check cannot see that: open the page to find out.`,
  };
}

const JAVASCRIPT = /^(|module|(text|application)\/(x-)?(java|ecma)script.*)$/i;

function judgeScript(
  attrs: Record<string, string>,
  url: URL,
  page: URL,
  { site, server, isServer, siteAt, loading, asking }: Installation & { loading: Policy[]; asking: Policy[] },
): Verdict {
  const type = attrs.type?.trim() ?? '';
  if (!JAVASCRIPT.test(type)) {
    return {
      result: 'later',
      detail: `The script tag has type="${type}", so browsers do not run it until something changes that, such as a consent tool.`,
    };
  }
  if (!isServer(url.origin)) {
    return {
      result: 'wrong_server',
      detail: `The script comes from ${url.origin}, but this server is ${server}. If both are the same server, set POPBELL_PUBLIC_URL to the address that visitors use.`,
    };
  }
  const named = attrs['data-site']?.trim();
  if ((named || siteAt(page.origin)) !== site.id) {
    const detail = named
      ? `data-site is "${named}"`
      : 'There is no data-site, and this server has several sites';
    return { result: 'wrong_site', detail: `${detail}. It has to be "${site.id}".` };
  }
  const isLocal = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);
  if (page.protocol === 'https:' && url.protocol === 'http:' && !isLocal) {
    return {
      result: 'csp',
      detail: `The page uses https, but the script is loaded from ${url.origin}. Browsers block that: this server needs https as well.`,
    };
  }
  const { nonce = '', integrity = '' } = attrs;
  const script = { url, nonce, integrity };
  const keepsOut = loading.map((policy) => blocksScript(policy, script, page)).find(Boolean);
  if (keepsOut) {
    return {
      result: 'csp',
      detail: `Content-Security-Policy: ${keepsOut} does not allow ${url.origin}${url.pathname}`,
    };
  }
  const requests = new URL('/v1/boot', url);
  const silences = asking.map((policy) => blocksRequest(policy, requests, page)).find(Boolean);
  if (silences) {
    return { result: 'csp', detail: `Content-Security-Policy: ${silences} does not allow ${url.origin}` };
  }
  return { result: 'ok', detail: `${url.href}, data-site="${named ?? ''}"` };
}

interface FoundScript {
  attrs: Record<string, string>;
  /** A policy in a <meta> tag holds for what comes after it. */
  policiesBefore: number;
}

/** What stands in these is no part of the page, or not for browsers that run scripts. */
const OPAQUE = /^(script|style|textarea|title|template|noscript|iframe|xmp|noembed|noframes)$/;
const ATTRIBUTES = /^(src|type|nonce|integrity|data-site|http-equiv|content|href)$/;

function readPage(html: string, page: URL) {
  const scripts: FoundScript[] = [];
  const policies: Policy[] = [];
  /** Script tags as they are written, with what stands in them. */
  const loaders: string[] = [];
  let base = page.href;
  let hasBase = false;
  let manager = '';
  const findManager = (text: string) => {
    manager ||= TAG_MANAGERS.find(([, trace]) => trace.test(text))?.[0] ?? '';
  };
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at)) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 2);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    if (!/[a-z]/i.test(html[at + 1] ?? '')) {
      at++;
      continue;
    }
    const { tag, attrs, end } = readTag(html, at + 1, ATTRIBUTES, 20_000);
    const start = at;
    at = end;
    if (
      tag === 'meta' &&
      policies.length < MAX_FOUND &&
      /^content-security-policy$/i.test(attrs['http-equiv']?.trim() ?? '')
    ) {
      policies.push(parsePolicy(attrs.content ?? ''));
    } else if (tag === 'base' && attrs.href && !hasBase) {
      hasBase = true;
      if (URL.canParse(attrs.href, page)) base = new URL(attrs.href, page).href;
    }
    if (tag === 'script') {
      if (scripts.length < MAX_FOUND && attrs.src?.includes('popbell.js')) {
        scripts.push({ attrs, policiesBefore: policies.length });
      }
      findManager(attrs.src ?? '');
    }
    if (!OPAQUE.test(tag)) continue;
    const closing = new RegExp(`</${tag}\\b`, 'gi');
    closing.lastIndex = at;
    const stop = closing.exec(html)?.index ?? html.length;
    if (tag === 'script') {
      findManager(html.slice(at, Math.min(stop, at + 20_000)));
      loaders.push(html.slice(start, stop));
    }
    at = stop;
  }
  return { scripts, policies, base, manager, loaders };
}
