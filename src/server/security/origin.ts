import type { Context } from 'hono';
import type { Config } from '../contracts.ts';

type OriginConfig = Pick<Config, 'publicUrl' | 'trustProxy'>;

const firstOf = (header: string | undefined) => header?.split(',')[0]?.trim();

function requestHost(c: Context, config: OriginConfig): string {
  const forwarded = config.trustProxy > 0 ? firstOf(c.req.header('x-forwarded-host')) : undefined;
  return (forwarded || c.req.header('host') || new URL(c.req.url).host).toLowerCase();
}

/** True when the visitor's connection is encrypted, as far as this server can tell. */
export function isHttps(c: Context, config: OriginConfig): boolean {
  const forwarded = config.trustProxy > 0 ? firstOf(c.req.header('x-forwarded-proto')) : undefined;
  if (forwarded) return forwarded === 'https';
  return config.publicUrl.startsWith('https:') && new URL(config.publicUrl).host === requestHost(c, config);
}

/** The origin this request was sent to, as far as this server can tell. */
export function requestOrigin(c: Context, config: OriginConfig): string {
  return `${isHttps(c, config) ? 'https' : 'http'}://${requestHost(c, config)}`;
}

/** The origin this server is reached at: POPBELL_PUBLIC_URL, or else what the request says. */
export function publicOrigin(c: Context, config: OriginConfig): string {
  return config.publicUrl || requestOrigin(c, config);
}

/**
 * True when a page served by this server (admin preview, demo) sent the request. Without POPBELL_PUBLIC_URL the Host header
 * has to do. Only hosts are compared then, because a TLS proxy that does not announce itself makes an https page look
 * like http from here.
 */
export function isOwnOrigin(c: Context, config: OriginConfig, origin: string): boolean {
  if (config.publicUrl) return origin === config.publicUrl;
  return URL.canParse(origin) && new URL(origin).host === requestHost(c, config);
}

/** Requests of a WeChat mini program carry no Origin, but always this Referer. Its code cannot change it. */
const MINI_PROGRAM = /^https:\/\/servicewechat\.com\/(wx[0-9a-f]{16})\//i;

/** What stands for the origin of a mini program. No website can have it, because of the path. */
export const miniProgramOrigin = (appId: string) => `https://servicewechat.com/${appId.toLowerCase()}`;

/** The AppID in what miniProgramOrigin() makes. */
export const appIdOf = (origin: string) => MINI_PROGRAM.exec(`${origin}/`)?.[1] ?? null;

/**
 * Where a visitor's request comes from: a website, or a mini program. Empty when it does not say. A script can claim
 * anything here, so limits and proof of work apply to everyone.
 */
export function visitorOrigin(c: Context): string {
  const origin = c.req.header('origin');
  if (origin !== undefined) return origin;
  const [, appId] = MINI_PROGRAM.exec(c.req.header('referer') ?? '') ?? [];
  return appId ? miniProgramOrigin(appId) : '';
}
