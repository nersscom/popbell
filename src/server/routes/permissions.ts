import { baseRoutePath, matchedRoutes } from 'hono/route';
import { DUTIES, type Duty, type Role } from '../../shared/api.ts';
import { HttpError } from '../contracts.ts';
import type { AdminContext } from './admin-input.ts';

/**
 * Who may call what: every route behind the sign-in, grouped by the duty it takes. "any" is everybody who is signed
 * in. A route that is missing here is for owners only, and a test asks for an entry.
 * "*" stands for every method; a path that ends in "/*" also covers the path without it.
 */
const ROUTES: Record<Duty | 'any', string[]> = {
  any: ['POST /logout', 'POST /password', 'PATCH /me'],
  inbox: [
    'GET /system',
    'GET /sites',
    'GET /sites/:id',
    'GET /sites/:id/overview',
    'GET /sites/:id/channels',
    'GET /sites/:id/conversations',
    'GET /conversations/:id',
    'PATCH /conversations/:id',
    '* /conversations/:id/claim',
    '* /conversations/:id/messages',
    '* /conversations/:id/typing',
    '* /conversations/:id/release',
    '* /conversations/:id/draft',
    '* /live/*',
    'GET /sites/:id/contacts',
    'PATCH /contacts/:id',
    'DELETE /contacts/:id',
  ],
  knowledge: [
    'GET /sites/:id/documents',
    'POST /sites/:id/documents',
    'POST /sites/:id/files',
    'GET /documents/:id',
    'PATCH /documents/:id',
    'DELETE /documents/:id',
    'POST /sites/:id/crawl',
    'GET /sites/:id/crawls',
    'POST /crawls/:id/cancel',
    'GET /sites/:id/faqs',
    'POST /sites/:id/faqs',
    'POST /sites/:id/faqs/import',
    'GET /sites/:id/faqs/export',
    'PATCH /faqs/:id',
    'DELETE /faqs/:id',
    'GET /sites/:id/gaps',
    'PATCH /gaps/:id',
    'POST /gaps/:id/answer',
    '* /sites/:id/prep/*',
    '* /prep/items/*',
    'DELETE /conversations/:id',
    'GET /sites/:id/conversations/export',
    'GET /sites/:id/contacts/export',
  ],
  manage: [
    'POST /sites',
    // Editors may switch automatic preparing: see `switchesAutoPrep`.
    'PATCH /sites/:id',
    'DELETE /sites/:id',
    'POST /sites/:id/channels/check',
    'POST /sites/:id/notify/test',
    'GET /sites/:id/identity',
    'POST /sites/:id/identity/rotate',
    'GET /system/verify-files',
    'PUT /system/verify-files',
    'GET /llm',
    'PUT /llm',
    'POST /llm/test',
    'GET /users',
    'POST /users',
    'PATCH /users/:id',
    'DELETE /users/:id',
    'POST /users/:id/invite',
    'GET /audit',
    'GET /backup',
    'GET /system/deployment',
    'GET /system/stream-test',
  ],
};

const EXACT = new Map<string, Duty | 'any'>();
/** The entries that end in "/*", as [method, path without the end, duty]. */
const AREAS: [method: string, path: string, duty: Duty | 'any'][] = [];
for (const duty of ['any', 'inbox', 'knowledge', 'manage'] as const) {
  for (const entry of ROUTES[duty]) {
    const [method, path] = entry.split(' ') as [string, string];
    if (path.endsWith('/*')) AREAS.push([method, path.slice(0, -2), duty]);
    else EXACT.set(entry, duty);
  }
}

/** `path` is the one the route was registered with. Null without an entry. */
export function dutyFor(method: string, path: string): Duty | 'any' | null {
  const exact = EXACT.get(`${method} ${path}`) ?? EXACT.get(`* ${path}`);
  if (exact) return exact;
  const area = AREAS.find(
    ([m, base]) => (m === '*' || m === method) && (path === base || path.startsWith(`${base}/`)),
  );
  return area?.[2] ?? null;
}

interface ApiRoute {
  method: string;
  /** As registered, without "/admin/api". */
  path: string;
}

/**
 * What Hono found for this request, so there is no second path parser that could disagree with it. Middleware is
 * registered for ALL methods and does not count; neither do the static files.
 */
function apiRoutes(c: AdminContext): ApiRoute[] {
  const base = baseRoutePath(c);
  return matchedRoutes(c)
    .filter(({ method, path }) => method !== 'ALL' && path.startsWith(`${base}/`))
    .map(({ method, path }) => ({ method, path: path.slice(base.length) }));
}

/** Nothing but `{settings: {behavior: {autoPrep}}}`. */
async function switchesAutoPrep(c: AdminContext, routes: ApiRoute[]): Promise<boolean> {
  if (!routes.every(({ method, path }) => method === 'PATCH' && path === '/sites/:id')) return false;
  let value: unknown = await c.req.json().catch(() => null);
  for (const key of ['settings', 'behavior', 'autoPrep']) {
    if (typeof value !== 'object' || value === null || Object.keys(value).join() !== key) return false;
    value = (value as Record<string, unknown>)[key];
  }
  return true;
}

/**
 * Throws HttpError(403) unless this role may make the request. The answer is a function that says the same for a role
 * that has changed since.
 */
export async function requirePermission(c: AdminContext, role: Role): Promise<(role: Role) => boolean> {
  const routes = apiRoutes(c);
  // More than one can match; then the strictest decides.
  const duties = routes.length
    ? routes.map(({ method, path }) => dutyFor(method, path) ?? 'manage')
    : ['manage' as const];
  const allows = (r: Role) =>
    duties.every((duty) => r === 'owner' || duty === 'any' || DUTIES[r].includes(duty));
  if (allows(role)) return allows;
  const edits = (r: Role) => DUTIES[r].includes('knowledge');
  if (edits(role) && routes.length > 0 && (await switchesAutoPrep(c, routes))) return edits;
  throw notAllowed();
}

export const notAllowed = () => new HttpError(403, 'unauthorized', 'Your role does not allow this');
