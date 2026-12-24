import { Hono, type MiddlewareHandler } from 'hono';
import type { ApiError } from '../shared/api.ts';
import { readVerifyFiles } from './channels/verify-files.ts';
import { HttpError, type Logger, type Services } from './contracts.ts';
import { adminRoutes } from './routes/admin.ts';
import { limitBody } from './routes/admin-input.ts';
import { MAX_FILE_BYTES } from './routes/admin-knowledge.ts';
import { chatPage } from './routes/chat-page.ts';
import { staticFiles } from './routes/static.ts';
import { widgetRoutes } from './routes/widget.ts';
import { type AdminAuth, createAdminAuth } from './security/admin-auth.ts';
import type { Trial } from './trial/index.ts';

const KB = 1024;
/** First match wins. They run before every route, so a new route without an entry is still limited. */
const BODY_LIMITS: [path: RegExp, limit: MiddlewareHandler][] = [
  // Open to everyone.
  [/^\/admin\/api\/(login|setup|invitation|join)$/, limitBody(16 * KB)],
  [/^\/admin\/api\/sites\/[^/]+\/files$/, limitBody(MAX_FILE_BYTES + 64 * KB)],
  [/^\/admin\/api\/sites\/[^/]+\/faqs\/import$/, limitBody(5 * KB * KB)],
  [/^\/admin\/api\//, limitBody(2 * KB * KB)],
  [/^/, limitBody(64 * KB)],
];

/** Every failure as JSON, and without internals. */
export function answerErrors(app: Hono, log: Logger): void {
  app.onError((err, c) => {
    const known = err instanceof HttpError ? err : null;
    if (!known) {
      log.error('Request failed', {
        method: c.req.method,
        path: c.req.path,
        error: err.stack ?? String(err),
      });
    }
    const error: ApiError['error'] = known
      ? { code: known.code, message: known.message, ...known.extra }
      : { code: 'internal', message: 'Something went wrong on the server' };
    if (error.retryAfter) c.header('Retry-After', String(error.retryAfter));
    return c.json<ApiError>({ error }, known?.status ?? 500);
  });
  app.notFound((c) => c.json<ApiError>({ error: { code: 'not_found', message: 'Not found' } }, 404));
}

export function createApp(
  services: Services,
  auth: AdminAuth = createAdminAuth(services.db, services.config),
  trial?: Trial,
): Hono {
  const { config, db, log } = services;
  const app = new Hono();

  answerErrors(app, log);

  let proxyChecked = config.trustProxy > 0;
  app.use(async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    if (!proxyChecked && c.req.header('x-forwarded-for')) {
      proxyChecked = true;
      log.warn(
        'A request names a reverse proxy. If there is one in front of this server, set POPBELL_TRUST_PROXY=1, or all visitors share one rate limit. If there is none, leave it: anybody can send such a header.',
      );
    }
    await next();
  });
  app.use((c, next) => BODY_LIMITS.find(([path]) => path.test(c.req.path))![1](c, next));
  if (!config.website) app.get('/', (c) => c.redirect(config.demo ? '/demo/' : '/admin/'));
  // Browsers ask for it on every page that names no icon.
  app.get('/favicon.ico', (c) => c.body(null, 204, { 'Cache-Control': 'public, max-age=86400' }));
  app.get('/healthz', (c) => {
    db.prepare('SELECT 1').get();
    return c.json({ ok: true }, 200, { 'Cache-Control': 'no-store' });
  });

  // WeChat and others look for such a file to see who owns the domain.
  app.get('/:name{[A-Za-z0-9_-]+\\.txt}', (c, next) => {
    const file = readVerifyFiles(db).find(({ name }) => name === c.req.param('name'));
    return file ? c.text(file.content, 200, { 'Cache-Control': 'no-cache' }) : next();
  });

  app.route('/chat', chatPage(services));
  app.route('/v1', widgetRoutes(services));
  app.route('/admin/api', adminRoutes(services, auth));
  if (trial) app.all('/try/api/*', (c) => trial.fetch(c));
  app.route(
    '/',
    staticFiles(config, () => services.extension),
  );
  return app;
}
