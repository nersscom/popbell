import { Hono } from 'hono';
import { record } from '../audit.ts';
import type { Services } from '../contracts.ts';
import type { AdminEnv } from '../routes/admin-input.ts';
import type { AddedRoutes } from '../routes/permissions.ts';
import type { AddedDuty } from './index.ts';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const DUTIES: readonly string[] = ['read', 'live', 'knowledge', 'manage', 'owner'] satisfies AddedDuty[];
const PLAIN_PATH = /^(\/:?[\w-]+)+$/;

/** Whether there is an address that both paths answer for. */
function overlap(a: string, b: string): boolean {
  const [left, right] = [a.split('/'), b.split('/')];
  // What is not plain in a path of ours, such as "*", may stand for anything.
  if (/[*?{]/.test(b)) return true;
  return (
    left.length === right.length &&
    left.every((part, i) => part === right[i] || part.startsWith(':') || right[i]!.startsWith(':'))
  );
}

/**
 * Registers the routes of the add-on after all of ours. The checks before a route run for these as well, with the duties that this
 * function writes into `added`.
 */
export function addRoutes(
  app: Hono<AdminEnv>,
  { db, extension, log }: Services,
  added: Map<string, AddedDuty> & AddedRoutes,
): void {
  if (!extension?.routes) return;
  const own = new Hono();
  extension.routes(own);
  const ours = app.routes.filter(({ method }) => method !== 'ALL');
  for (const { method, path, handler } of own.routes) {
    const route = `${method} ${path}`;
    const duty = extension.duties && Object.hasOwn(extension.duties, route) && extension.duties[route];
    const problem = !(METHODS.has(method) && PLAIN_PATH.test(path))
      ? 'it is no plain route'
      : !(duty && DUTIES.includes(duty))
        ? 'it has no duty'
        : ours.some((other) => other.method === method && overlap(path, other.path))
          ? 'the server has a route there'
          : null;
    if (problem || !duty) {
      log.error('a route of the add-on is refused', { extension: extension.name, route, problem });
      continue;
    }
    // Two handlers of one route count once.
    if (!added.has(route) && method !== 'GET') {
      app.on(method, path, async (c, next) => {
        await next();
        // The address says what it was done to, and never what a visitor wrote.
        const target = `${extension.name}: ${method} ${c.req.path.split('/admin/api')[1] ?? path}`;
        if (c.res.ok) record(db, c.get('user'), 'extension.change', target, c.get('key'));
      });
    }
    added.set(route, duty);
    app.on(method, path, handler);
  }
}
