import type { Context } from 'hono';
import type { ChatMessage, PageContext, PowSolution, Source } from '../../shared/api.ts';
import { languageOfTag } from '../../shared/languages.ts';
import { isPrivateParam } from '../../shared/private-params.ts';
import { redactPii } from '../../shared/redact.ts';
import type { Origin } from '../channels/seen.ts';
import { cleanPage } from '../chat/page.ts';
import { HttpError, type Services, type Site, type VisitorSession } from '../contracts.ts';
import { clientIp } from '../security/client-ip.ts';
import { appIdOf, isOwnOrigin, visitorOrigin } from '../security/origin.ts';

export const MAX_BODY = 32 * 1024;

type Json = Record<string, unknown>;

/** Who sends a request inside a conversation. */
interface Visitor {
  site: Site;
  session: VisitorSession;
  blocked: boolean;
  signedIn: boolean;
}

export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);

/** Reads what a widget sends: who asks, for which site, from which page. Nothing in it is trusted. */
export function createVisitorInput(services: Services) {
  const { config, db, sites, guard, knowledge } = services;

  const originError = () =>
    new HttpError(403, 'origin_not_allowed', 'This website is not on the list of allowed origins');
  const allows = (c: Context, site: Site, origin: string) =>
    origin !== '' && (isOwnOrigin(c, config, origin) || sites.isOriginAllowed(site, origin));
  const ipHash = (c: Context) => guard.hashIp(clientIp(c, config));

  /**
   * Pages served by this server itself are indexed under one address, but visitors may use another one, such as
   * 127.0.0.1 or the LAN address. Null when there is nothing to translate; other websites are never translated.
   */
  function aliasOf(c: Context, site: Site): Alias | null {
    const visited = visitorOrigin(c);
    const indexed = originOf(site.baseUrl);
    const own = config.publicUrl || `http://localhost:${config.port}`;
    const isAlias = indexed === originOf(own) && visited !== indexed && isOwnOrigin(c, config, visited);
    return isAlias ? { visited, indexed } : null;
  }

  /**
   * How the visitor reaches the assistant. Null when staff try it in the console, which never says where a request
   * comes from.
   */
  function channelOf(c: Context): Origin | null {
    const origin = visitorOrigin(c);
    const appId = appIdOf(origin);
    if (appId) return { channel: 'wechat', source: appId };
    if (!isOwnOrigin(c, config, origin)) return { channel: 'web', source: origin };
    const from = c.req.header('referer') ?? '';
    if (originOf(from) !== origin) return null;
    const { pathname } = new URL(from);
    if (pathname.startsWith('/chat/')) return { channel: 'page', source: '' };
    return pathname.startsWith('/admin') ? null : { channel: 'web', source: origin };
  }

  /** For requests without a conversation. */
  function siteOf(c: Context, body: Json): Site {
    const origin = visitorOrigin(c);
    const site = sites.resolve(text(body.site, 64) || undefined, origin);
    if (!site) throw new HttpError(404, 'unknown_site', 'Unknown site id');
    if (!allows(c, site, origin)) throw originError();
    return site;
  }

  /** For requests inside a conversation. The token decides which one, never an id in the body. */
  function visitorOf(c: Context, body: Json): Visitor {
    const found = findVisitor(text(body.token, 300));
    if (!found) throw new HttpError(401, 'invalid_token', 'This conversation has ended');
    if (!allows(c, found.site, visitorOrigin(c))) throw originError();
    return found;
  }

  function findVisitor(token: string, siteId?: string) {
    const session = token ? guard.verifyToken(token, siteId) : null;
    const site = session && sites.get(session.siteId);
    if (!site) return null;
    const row = db
      .prepare('SELECT blocked, user_id AS userId FROM sessions WHERE id = ? AND site_id = ?')
      .get(session.id, site.id) as { blocked: number; userId: string | null } | undefined;
    if (!row || guard.userMark(row.userId) !== session.user) return null;
    return { site, session, blocked: row.blocked === 1, signedIn: row.userId !== null };
  }

  /**
   * Staff get to see and open this address, so it has to be the website's. That the request seems to come from this
   * server itself is not enough: whoever writes the Host header decides that.
   */
  function addressOf(c: Context, site: Site, url: URL): string {
    if (url.origin === originOf(site.baseUrl) || sites.isOriginAllowed(site, url.origin)) return url.href;
    const alias = aliasOf(c, site);
    return alias?.visited === url.origin ? move(url.href, alias.visited, alias.indexed) : '';
  }

  function pageOf(c: Context, site: Site, value: unknown): PageContext {
    const page = isObject(value) ? value : {};
    const url = cleanUrl(text(page.url, 2000));
    const vars = isObject(page.vars) ? Object.entries(page.vars) : [];
    return {
      url: url ? addressOf(c, site, url) : '',
      title: line(page.title, 200),
      headings: Array.isArray(page.headings)
        ? page.headings.slice(0, 12).flatMap((heading) => line(heading, 120) || [])
        : [],
      excerpt: text(page.excerpt, 4000),
      selection: text(page.selection, 1000),
      vars: Object.fromEntries(
        vars
          .slice(0, 20)
          .map(([key, entry]) => [line(key, 40), line(typeof entry === 'number' ? `${entry}` : entry, 200)])
          .filter(([key, entry]) => key && entry),
      ),
    };
  }

  /** The page as it may be stored: without personal data in its address and title. */
  function storedPage(c: Context, site: Site, value: unknown): PageContext {
    const page = pageOf(c, site, value);
    return cleanPage(site, page.url ? knowledge.getPage(site.id, page.url) : null, page);
  }

  /** Not invalid_token: the widget would open a new conversation. */
  function refuseBlocked(blocked: boolean): void {
    if (blocked) throw new HttpError(429, 'rate_limited', 'Please try again later', { retryAfter: 3600 });
  }

  /** The client's own id for a message, so that a retry never counts or sends twice. */
  function clientIdOf(body: Json): string {
    const clientId = text(body.clientId, 64);
    if (!/^[\w-]{8,64}$/.test(clientId)) throw badRequest('clientId must be a UUID');
    return clientId;
  }

  return {
    allows,
    originError,
    ipHash,
    aliasOf,
    channelOf,
    siteOf,
    visitorOf,
    findVisitor,
    pageOf,
    storedPage,
    refuseBlocked,
    clientIdOf,
  };
}
export type VisitorInput = ReturnType<typeof createVisitorInput>;

export interface Alias {
  /** The origin the visitor uses, and the one in the knowledge base. */
  visited: string;
  indexed: string;
}

const originOf = (url: string) => (URL.canParse(url) ? new URL(url).origin : '');

/** Swaps the origin of an address that has the first one. */
function move<T extends string | null | undefined>(url: T, from = '', to = ''): T | string {
  return from && url && (url === from || url.startsWith(`${from}/`)) ? to + url.slice(from.length) : url;
}

export function sourcesFor(alias: Alias, sources: Source[]): Source[] {
  return sources.map((source) => ({ ...source, url: move(source.url, alias.indexed, alias.visited) }));
}

export function messageFor(alias: Alias | null, message: ChatMessage): ChatMessage {
  if (!alias) return message;
  return {
    ...message,
    pageUrl: move(message.pageUrl, alias.indexed, alias.visited),
    ...(message.sources && { sources: sourcesFor(alias, message.sources) }),
  };
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export async function readBody(c: Context): Promise<Json> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {}
  if (!isObject(body)) throw badRequest('The body must be a JSON object');
  return body;
}

/** Control characters and halves of surrogate pairs, which some JSON parsers reject. */
const UNWANTED = /(?![\n\t])[\p{Cc}\p{Cs}]/gu;

/** Text without control characters, cut to the limit. Anything that is not text counts as empty. */
export function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const clean = value
    .slice(0, max * 2)
    .replace(UNWANTED, '')
    .trim();
  return clean.length <= max ? clean : clean.slice(0, max).replace(UNWANTED, '');
}

export const line = (value: unknown, max: number) => text(value, max).replace(/\s+/g, ' ');

/** The language of the window as a code from LANGUAGES, or empty. Nothing else that a request says here gets any further. */
export const tagOf = (body: Json): string => languageOfTag(body.lang)?.code ?? '';

export function powOf(body: Json): PowSolution | undefined {
  const pow = body.pow;
  if (!isObject(pow) || typeof pow.c !== 'string' || !Number.isSafeInteger(pow.n)) return undefined;
  return { c: pow.c, n: pow.n as number };
}

export function cleanUrl(value: string): URL | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.username = '';
  url.password = '';
  url.hash = '';
  for (const [key, entry] of [...url.searchParams]) {
    if (isPrivateParam(key, entry) || redactPii(entry) !== entry) url.searchParams.delete(key);
  }
  return url;
}
