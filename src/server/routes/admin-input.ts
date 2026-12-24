import type { Context, MiddlewareHandler } from 'hono';
import { HttpError, type Services, type Site, type StaffUser } from '../contracts.ts';
import type { KeyHolder } from '../security/api-keys.ts';

export interface AdminEnv {
  Variables: {
    /** Empty with an API key, so whatever asks for the session of a person finds none. */
    cookie: string;
    /** With an API key: who made it, with the role that counts. */
    user: StaffUser;
    /** The API key that this request came with, or null. */
    key: KeyHolder['key'] | null;
    /** Only with an API key: who it stands for now. Throws HttpError once it does not work any more. */
    holder?: () => KeyHolder;
    /**
     * Whether this session or key may still make this request. The checks before a route run once, so a response that stays
     * open, such as an event stream, asks again every few seconds and ends when the answer is no. One indexed read.
     */
    stillAllowed: () => boolean;
  };
}
export type AdminContext = Context<AdminEnv>;
type Json = Record<string, unknown>;

export const badRequest = (message: string) => new HttpError(400, 'bad_request', message);

/**
 * Rejects a request body above the limit. A body without a declared length is counted while the handler reads it, so
 * nothing is buffered for a request that is refused before that, for example without a session.
 */
export function limitBody(maxSize: number): MiddlewareHandler {
  const limit =
    maxSize < 2 ** 20 ? `${Math.round(maxSize / 1024)} KB` : `${Math.floor(maxSize / 2 ** 20)} MB`;
  const tooLarge = () => new HttpError(413, 'too_long', `The request is larger than ${limit}`);
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    const { body, headers } = c.req.raw;
    if (!body) return next();
    // Node never delivers more than the declared length.
    if (headers.has('content-length') && !headers.has('transfer-encoding')) {
      if (Number(headers.get('content-length')) > maxSize) throw tooLarge();
      return next();
    }
    let size = 0;
    let exceeded = false;
    const counted = body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size <= maxSize) controller.enqueue(chunk);
          else {
            exceeded = true;
            controller.error(tooLarge());
          }
        },
      }),
    );
    c.req.raw = new Request(c.req.raw, { body: counted, duplex: 'half' } as RequestInit);
    await next();
    // The handler only saw an unreadable body and may have called that a bad request.
    if (exceeded) throw tooLarge();
  };
}

/** Reads the whole body. Everyone who asks for it afterwards gets what is kept here, without waiting. */
export async function receiveBody(c: Context): Promise<void> {
  try {
    await c.req.arrayBuffer();
  } catch (err) {
    throw err instanceof HttpError ? err : badRequest('The request did not arrive completely');
  }
}

/** A JSON object. The content type is checked because browsers send application/json across sites only after asking. */
export async function readJson(c: Context): Promise<Json> {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
    throw badRequest('Send JSON with content type application/json');
  }
  const body: unknown = await c.req.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw badRequest('The body must be a JSON object');
  }
  return body as Json;
}

/** Required text, trimmed. */
export function textField(body: Json, name: string, max: number): string {
  const value = body[name];
  if (typeof value !== 'string' || value.trim() === '') throw badRequest(`${name} is required`);
  if (value.length > max) throw badRequest(`${name} is longer than ${max} characters`);
  return value.trim();
}

export function listField(body: Json, name: string, maxItems: number, maxLength: number): string[] {
  const value = body[name];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw badRequest(`${name} must be a list of texts`);
  }
  const items = value.map((item: string) => item.trim().slice(0, maxLength)).filter(Boolean);
  return [...new Set(items)].slice(0, maxItems);
}

export function flagField(body: Json, name: string): boolean {
  const value = body[name];
  if (typeof value !== 'boolean') throw badRequest(`${name} must be true or false`);
  return value;
}

export function choice<T extends string>(value: unknown, name: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw badRequest(`${name} must be one of ${allowed.join(', ')}`);
  return value as T;
}

/** A number from the query string, kept within the range. */
export function numberQuery(c: Context, name: string, fallback: number, min: number, max: number): number {
  const value = Number.parseInt(c.req.query(name) ?? '', 10);
  return Number.isNaN(value) ? fallback : Math.min(max, Math.max(min, value));
}

/**
 * For lists that came whole before they could be read in pages: only a request with `limit` or `offset` gets a page
 * with the total. Null without them.
 */
export function pageQuery(c: Context): { limit: number; offset: number } | null {
  if (c.req.query('limit') === undefined && c.req.query('offset') === undefined) return null;
  return { limit: numberQuery(c, 'limit', 50, 1, 200), offset: numberQuery(c, 'offset', 0, 0, 1e9) };
}

/** Midnight UTC of a YYYY-MM-DD parameter, null without one. */
export function dayQuery(c: Context, name: string): number | null {
  const day = c.req.query(name);
  if (!day) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  // Date.parse turns 30 February into March.
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day) {
    throw badRequest(`${name} must be a day, like 2026-01-31`);
  }
  return at;
}

/**
 * The parameters `from` and `to`, two UTC days that are both included. `until` is the first moment after them. Without
 * one of them, that side is open.
 */
export function daysQuery(c: Context): { since: number; until: number } {
  const from = dayQuery(c, 'from');
  const to = dayQuery(c, 'to');
  if (from !== null && to !== null && from > to) throw badRequest('from must not be later than to');
  return { since: from ?? 0, until: to === null ? Number.MAX_SAFE_INTEGER : to + 86_400_000 };
}

/** The `q` parameter as a LIKE pattern, to be used with ESCAPE '\'. Null without a search. */
export function searchPattern(c: Context): string | null {
  const q = c.req.query('q')?.trim().slice(0, 200);
  return q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;
}

export function siteParam(c: Context, services: Services): Site {
  const site = services.sites.get(c.req.param('id') ?? '');
  if (!site) throw new HttpError(404, 'unknown_site', 'This site does not exist');
  return site;
}

export function notFound(what: string): HttpError {
  return new HttpError(404, 'not_found', `This ${what} does not exist`);
}
