import { baseRoutePath, matchedRoutes } from 'hono/route';
import { DUTIES, type Duty, type Role } from '../../shared/api.ts';
import { HttpError } from '../contracts.ts';
import type { AddedDuty } from '../extension/index.ts';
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
    // Shows each role only what it may see: see events.ts.
    'GET /events',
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
    'POST /sites/:id/try',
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
    // People only, see `needsPerson`.
    'GET /keys',
    'POST /keys',
    'PATCH /keys/:id',
    'DELETE /keys/:id',
    'GET /backup',
    'GET /system/deployment',
    'GET /system/stream-test',
  ],
};

/**
 * What no API key may do, whatever its role: make or widen keys, and what belongs to a person's own sign-in. Owner
 * accounts are guarded in admin-users.ts, because the path does not tell whose account it is.
 */
const PEOPLE_ONLY = [
  'POST /setup',
  'POST /login',
  'POST /invitation',
  'POST /join',
  'POST /logout',
  'POST /password',
  'PATCH /me',
];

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

/** The routes of an add-on as "METHOD /path", with the duty that each takes. None of them can stand for a route of ours. */
export type AddedRoutes = ReadonlyMap<string, AddedDuty>;
const NONE_ADDED: AddedRoutes = new Map();
const DUTY_OF: Record<AddedDuty, Duty | 'any'> = {
  read: 'any',
  live: 'inbox',
  knowledge: 'knowledge',
  manage: 'manage',
  owner: 'manage',
};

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

/** Whether there is anything at this address. A handler for all methods counts, which `apiRoutes` leaves out. */
function isRoute(c: AdminContext): boolean {
  const base = baseRoutePath(c);
  return matchedRoutes(c).some(
    ({ method, path }) => path.startsWith(`${base}/`) && !(method === 'ALL' && path.endsWith('/*')),
  );
}

/** Whether only somebody who is signed in may do this. */
export const needsPerson = (c: AdminContext, added = NONE_ADDED): boolean =>
  apiRoutes(c).some(
    ({ method, path }) =>
      PEOPLE_ONLY.includes(`${method} ${path}`) ||
      /^\/keys(\/|$)/.test(path) ||
      added.get(`${method} ${path}`) === 'owner',
  );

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
export async function requirePermission(
  c: AdminContext,
  role: Role,
  added = NONE_ADDED,
): Promise<(role: Role) => boolean> {
  const routes = apiRoutes(c);
  const dutyOf = ({ method, path }: ApiRoute) => {
    const own = added.get(`${method} ${path}`);
    return own ? DUTY_OF[own] : (dutyFor(method, path) ?? 'manage');
  };
  // More than one can match; then the strictest decides.
  const duties = routes.length ? routes.map(dutyOf) : ['manage' as const];
  const allows = (r: Role) =>
    duties.every((duty) => r === 'owner' || duty === 'any' || DUTIES[r].includes(duty));
  if (allows(role)) return allows;
  const edits = (r: Role) => DUTIES[r].includes('knowledge');
  if (edits(role) && routes.length > 0 && (await switchesAutoPrep(c, routes))) return edits;
  if (!isRoute(c)) throw new HttpError(404, 'not_found', 'Not found');
  throw notAllowed();
}

export const personOnly = () =>
  new HttpError(
    403,
    'person_only',
    'Only somebody who is signed in to the console can do this, not an API key',
  );

export const notAllowed = () => new HttpError(403, 'unauthorized', 'Your role does not allow this');
