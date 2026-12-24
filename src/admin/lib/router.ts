import { signal } from '@preact/signals';

export const SITE_PAGES = [
  'overview',
  'live',
  'prep',
  'knowledge',
  'gaps',
  'conversations',
  'leads',
  'messages',
  'appearance',
  'channels',
  'settings',
  /** The last step of the first run. Not part of the navigation. */
  'setup',
] as const;
export type SitePage = (typeof SITE_PAGES)[number];

/** Pages that belong to no website. */
const GLOBAL_PAGES = ['new-site', 'model', 'team', 'keys', 'account'] as const;

export type Route =
  | { page: SitePage; siteId: string; rest: string[] }
  /** With a token: the link that the server prints when it starts for the first time. */
  | { page: 'home'; setupToken?: string }
  | { page: (typeof GLOBAL_PAGES)[number] }
  /** An invitation. The code stays behind the "#", so it never reaches a server log. */
  | { page: 'join'; code: string }
  /** A page of an add-on. */
  | { page: 'extension'; name: string };

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export function parseRoute(hash: string): Route {
  const parts = hash
    .replace(/^#?\/?/, '')
    .split('/')
    .filter(Boolean)
    .map(decode);
  const [first, siteId, page, ...rest] = parts;
  if (first === 'sites' && siteId) {
    const known = SITE_PAGES.find((name) => name === page);
    return { page: known ?? 'overview', siteId, rest: known ? rest : [] };
  }
  if (first === 'join' && siteId) return { page: 'join', code: siteId };
  if (first === 'extension' && siteId) return { page: 'extension', name: siteId };
  if (first === 'setup' && siteId) return { page: 'home', setupToken: siteId };
  const known = GLOBAL_PAGES.find((name) => name === first);
  if (known) return { page: known };
  return { page: 'home' };
}

export function sitePath(siteId: string, page: SitePage, ...rest: string[]): string {
  return `#/${['sites', siteId, page, ...rest].map(encodeURIComponent).join('/')}`;
}

export const route = signal<Route>({ page: 'home' });

let current = '';
/** Where the page on screen stands in the history of this tab. Every entry carries its number, see `mark`. */
let at = 0;
type Guard = (next: Route) => true | Promise<boolean>;
let mayLeave: Guard = () => true;

const mark = () => history.replaceState({ at }, '');
/** The number of the entry in the address bar, or null for one that a followed link has just added. */
const place = (): number | null => (history.state as { at?: number } | null)?.at ?? null;

/** Changes the route at once, so that code after it does not run against the old one. */
export async function navigate(next: string, how: 'push' | 'replace' = 'push'): Promise<void> {
  // Set when "back" or "forward" has brought us here: the browser is there already, or will be once more.
  const gone = location.hash === current ? null : place();
  const allowed = mayLeave(parseRoute(next));
  if (allowed !== true) {
    // While the question is open, the address is again the one of the page on screen.
    if (gone !== null) history.go(at - gone);
    else if (location.hash !== current) {
      at += 1;
      history.replaceState({ at }, '', current || '#/');
      how = 'replace';
    }
    if (!(await allowed)) return;
  }
  current = next;
  if (gone !== null) {
    const steps = gone - at;
    at = gone;
    if (allowed !== true) history.go(steps);
  } else if (how === 'replace') history.replaceState({ at }, '', next);
  else {
    // A followed link has changed the address itself.
    if (location.hash !== next) location.hash = next;
    if (place() === null) {
      at += 1;
      mark();
    }
  }
  route.value = parseRoute(next);
  scrollTo(0, 0);
}

/** `guard` lets a form with unsaved changes hold the visitor back. */
export function startRouter(guard: Guard): void {
  mayLeave = guard;
  current = location.hash;
  at = place() ?? 0;
  mark();
  route.value = parseRoute(current);
  addEventListener('hashchange', () => {
    if (location.hash !== current) navigate(location.hash);
  });
}
