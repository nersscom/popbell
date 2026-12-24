import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AdminMe, OkResponse } from '../../shared/api.ts';
import { accountName, record } from '../audit.ts';
import { HttpError, type Services } from '../contracts.ts';
import type { AdminAuth, AdminSession, BrowserCookie } from '../security/admin-auth.ts';
import { clientIp } from '../security/client-ip.ts';
import { safeEqual } from '../security/crypto.ts';
import { isHttps, publicOrigin } from '../security/origin.ts';
import { recordActivity } from './admin-audit.ts';
import { channelRoutes } from './admin-channels.ts';
import { conversationRoutes } from './admin-conversations.ts';
import { exportRoutes } from './admin-export.ts';
import { faqRoutes } from './admin-faqs.ts';
import { type AdminContext, type AdminEnv, readJson, receiveBody } from './admin-input.ts';
import { knowledgeRoutes } from './admin-knowledge.ts';
import { liveRoutes } from './admin-live.ts';
import { llmRoutes } from './admin-llm.ts';
import { overviewRoutes } from './admin-overview.ts';
import { prepRoutes } from './admin-prep.ts';
import { siteRoutes } from './admin-sites.ts';
import { systemRoutes } from './admin-system.ts';
import { userRoutes } from './admin-users.ts';
import { notAllowed, requirePermission } from './permissions.ts';

const COOKIE = 'popbell_admin';
const BROWSER_COOKIE = 'popbell_browser';

/**
 * Three layers against cross-site requests: the cookie is SameSite=Strict, browsers announce cross-site requests in
 * Sec-Fetch-Site, and every change needs the session's CSRF token in a header that other sites cannot send.
 */
export function adminRoutes(
  services: Services,
  auth: AdminAuth,
  /** The console that everybody may look at: where it is served, and how to sign in. */
  trial?: { path: string } & NonNullable<AdminMe['trial']>,
): Hono<AdminEnv> {
  const { config } = services;
  const path = trial?.path ?? '/admin';
  const app = new Hono<AdminEnv>();

  app.use(async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const from = c.req.header('sec-fetch-site');
    if (from && from !== 'same-origin' && from !== 'none') {
      throw new HttpError(403, 'unauthorized', 'Requests from other sites are not allowed');
    }
    await next();
  });

  const me = (c: AdminContext, session: Pick<AdminSession, 'csrf' | 'user'> | null): AdminMe => {
    const base = {
      version: config.version,
      demo: config.demo,
      ...(trial && { trial: { login: trial.login, password: trial.password } }),
    };
    if (session) {
      const { csrf, user } = session;
      return { state: 'ready', csrf, user, publicUrl: publicOrigin(c, config), ...base };
    }
    if (auth.setupToken) return { state: 'setup', ...base };
    return { state: 'login', needsLogin: auth.needsLogin, ...base };
  };
  const store = (c: AdminContext, name: string, value: string, expiresAt: number) =>
    setCookie(c, name, value, {
      path,
      httpOnly: true,
      sameSite: 'Strict',
      secure: isHttps(c, config),
      expires: new Date(expiresAt),
    });
  const storeBrowser = (c: AdminContext, { value, expiresAt }: BrowserCookie) =>
    store(c, BROWSER_COOKIE, value, expiresAt);
  const signIn = (c: AdminContext, session: AdminSession) => {
    // Whoever used this browser before is signed out for good, not only here.
    const before = getCookie(c, COOKIE);
    if (before) auth.logout(before);
    store(c, COOKIE, session.cookie, session.expiresAt);
    storeBrowser(c, session.browser);
    return c.json(me(c, session));
  };

  app.get('/me', (c) => c.json(me(c, auth.verify(getCookie(c, COOKIE)))));
  app.post('/setup', async (c) => {
    const { token, password } = await readJson(c);
    return signIn(c, await auth.setup(token, password));
  });
  app.post('/login', async (c) => {
    const { login, password } = await readJson(c);
    const browser = getCookie(c, BROWSER_COOKIE);
    return signIn(c, await auth.login({ login, password, ip: clientIp(c, config), browser }));
  });
  app.post('/invitation', async (c) => {
    const { code } = await readJson(c);
    return c.json(auth.invitation(code, clientIp(c, config)));
  });
  app.post('/join', async (c) => {
    const { code, password } = await readJson(c);
    return signIn(c, await auth.join(code, password, clientIp(c, config)));
  });

  // Everything registered below needs a session.
  app.use(async (c, next) => {
    const cookie = getCookie(c, COOKIE) ?? '';
    const signedIn = () => {
      const session = auth.verify(cookie);
      if (!session) throw new HttpError(401, 'unauthorized', 'Sign in first');
      return session;
    };
    const session = signedIn();
    if (c.req.method !== 'GET' && !safeEqual(c.req.header('x-popbell-csrf') ?? '', session.csrf)) {
      throw new HttpError(403, 'unauthorized', 'The CSRF token is missing or wrong. Reload the page.');
    }
    const allows = await requirePermission(c, session.user.role);
    // The sender decides how long a body takes. So it is awaited here, for every route, and then everything is asked
    // again: a request that was begun in time must not outlive the account or the role.
    if (c.req.method !== 'GET') await receiveBody(c);
    const { user } = signedIn();
    if (!allows(user.role)) throw notAllowed();
    c.set('cookie', cookie);
    c.set('user', user);
    c.set('stillAllowed', () => {
      const now = auth.verify(cookie);
      return now !== null && allows(now.user.role);
    });
    await next();
  });
  recordActivity(app, services);

  app.post('/logout', (c) => {
    auth.logout(c.get('cookie'));
    deleteCookie(c, COOKIE, { path });
    return c.json<OkResponse>({ ok: true });
  });
  app.post('/password', async (c) => {
    const { current, next } = await readJson(c);
    storeBrowser(c, await auth.changePassword(c.get('cookie'), current, next));
    return c.json<OkResponse>({ ok: true });
  });
  app.patch('/me', async (c) => {
    const { name } = await readJson(c);
    const user = c.get('user');
    const saved = auth.accounts.update(user.id, { name }, user);
    if (saved.name !== user.name) record(services.db, user, 'user.update', accountName(saved));
    return c.json(me(c, auth.verify(c.get('cookie'))));
  });

  app.route('/', siteRoutes(services));
  app.route('/', channelRoutes(services));
  app.route('/', overviewRoutes(services));
  app.route('/', knowledgeRoutes(services));
  app.route('/', faqRoutes(services));
  app.route('/', conversationRoutes(services));
  app.route('/', llmRoutes(services));
  app.route('/', systemRoutes(services));
  app.route('/', liveRoutes(services));
  app.route('/', prepRoutes(services));
  app.route('/', exportRoutes(services));
  app.route('/', userRoutes(services, auth));
  return app;
}
