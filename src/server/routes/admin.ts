import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AdminMe, OkResponse } from '../../shared/api.ts';
import { accountName, record } from '../audit.ts';
import { HttpError, type Services } from '../contracts.ts';
import type { AddedDuty } from '../extension/index.ts';
import { addRoutes } from '../extension/routes.ts';
import type { AdminAuth, AdminSession, BrowserCookie } from '../security/admin-auth.ts';
import { createApiKeys, type KeyHolder, wrongKey } from '../security/api-keys.ts';
import { clientAddress, clientIp } from '../security/client-ip.ts';
import { safeEqual } from '../security/crypto.ts';
import { isHttps, publicOrigin } from '../security/origin.ts';
import { recordActivity } from './admin-audit.ts';
import { channelRoutes } from './admin-channels.ts';
import { conversationRoutes } from './admin-conversations.ts';
import { eventRoutes } from './admin-events.ts';
import { exportRoutes } from './admin-export.ts';
import { faqRoutes } from './admin-faqs.ts';
import { type AdminContext, type AdminEnv, readJson, receiveBody } from './admin-input.ts';
import { keyRoutes } from './admin-keys.ts';
import { knowledgeRoutes } from './admin-knowledge.ts';
import { liveRoutes } from './admin-live.ts';
import { llmRoutes } from './admin-llm.ts';
import { overviewRoutes } from './admin-overview.ts';
import { prepRoutes } from './admin-prep.ts';
import { siteRoutes } from './admin-sites.ts';
import { systemRoutes } from './admin-system.ts';
import { userRoutes } from './admin-users.ts';
import { needsPerson, notAllowed, personOnly, requirePermission } from './permissions.ts';

const COOKIE = 'popbell_admin';
const BROWSER_COOKIE = 'popbell_browser';

/**
 * Three layers against cross-site requests: the cookie is SameSite=Strict, browsers announce cross-site requests in
 * Sec-Fetch-Site, and every change needs the session's CSRF token in a header that other sites cannot send.
 * An API key comes in a header that no browser adds by itself, so it needs no such token.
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
  const keys = createApiKeys(services.db);
  /** Filled at the end, when all of ours are there. */
  const added = new Map<string, AddedDuty>();

  app.use(async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const from = c.req.header('sec-fetch-site');
    if (from && from !== 'same-origin' && from !== 'none') {
      throw new HttpError(403, 'unauthorized', 'Requests from other sites are not allowed');
    }
    await next();
  });

  // A request with a key is judged by the key alone. Cookies that come along count for nothing.
  app.use(async (c, next) => {
    const secret = sentKey(c);
    if (secret === null) return next();
    if (trial) throw wrongKey();
    const address = clientAddress(c, config);
    const { key } = keys.admit(secret, { ip: clientIp(c, config), address });
    if (needsPerson(c, added)) throw personOnly();
    c.set('key', key);
    c.set('holder', () => keys.check(secret, address));
    await next();
  });

  const me = (c: AdminContext, session: Pick<AdminSession, 'csrf' | 'user'> | KeyHolder | null): AdminMe => {
    const { extension, extensionProblem } = services;
    const base = {
      version: config.version,
      demo: config.demo,
      ...(trial && { trial: { login: trial.login, password: trial.password } }),
    };
    if (session) {
      // Field by field: a new session also holds the value of its cookie.
      const who = 'key' in session ? { key: session.key } : { csrf: session.csrf };
      return {
        state: 'ready',
        ...who,
        user: session.user,
        publicUrl: publicOrigin(c, config),
        ...(extension && { extension: { name: extension.name, active: extension.isActive() } }),
        ...(extensionProblem && { extensionProblem }),
        ...base,
      };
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

  app.get('/me', (c) => {
    const holder = c.get('holder');
    return c.json(me(c, holder ? holder() : auth.verify(getCookie(c, COOKIE))));
  });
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

  // Everything registered below needs a session or a key.
  app.use(async (c, next) => {
    const holder = c.get('holder');
    const cookie = holder ? '' : (getCookie(c, COOKIE) ?? '');
    const signedIn = () => {
      const session = auth.verify(cookie);
      if (!session) throw new HttpError(401, 'unauthorized', 'Sign in first');
      return session;
    };
    const present = () => (holder ?? signedIn)().user;
    if (!holder) {
      const { csrf } = signedIn();
      if (c.req.method !== 'GET' && !safeEqual(c.req.header('x-popbell-csrf') ?? '', csrf)) {
        throw new HttpError(403, 'unauthorized', 'The CSRF token is missing or wrong. Reload the page.');
      }
    }
    const allows = await requirePermission(c, present().role, added);
    // The sender decides how long a body takes. So it is awaited here, for every route, and then everything is asked
    // again: a request that was begun in time must not outlive the account, the role or the key.
    if (c.req.method !== 'GET') await receiveBody(c);
    const user = present();
    if (!allows(user.role)) throw notAllowed();
    c.set('cookie', cookie);
    c.set('user', user);
    if (!holder) c.set('key', null);
    c.set('stillAllowed', () => {
      try {
        return allows(present().role);
      } catch (err) {
        if (err instanceof HttpError) return false;
        throw err;
      }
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
  app.route('/', eventRoutes(services));
  app.route('/', knowledgeRoutes(services));
  app.route('/', faqRoutes(services));
  app.route('/', conversationRoutes(services));
  app.route('/', llmRoutes(services));
  app.route('/', systemRoutes(services));
  app.route('/', liveRoutes(services));
  app.route('/', prepRoutes(services));
  app.route('/', exportRoutes(services));
  app.route('/', userRoutes(services, auth));
  app.route('/', keyRoutes(services, auth, keys));
  addRoutes(app, services, added);
  return app;
}

/**
 * The API key of a request, null without one. Everything else in this header is none of ours: a proxy that asks for a
 * sign-in of its own passes its password (Basic) or its token (Bearer) on with every request of the console.
 * Whatever looks like a key but is not exactly one, such as two of them, comes back as a key that does not work.
 */
function sentKey(c: AdminContext): string | null {
  const header = (c.req.header('authorization') ?? '').trim();
  if (!/(?:^|[\s,])["']?popbell_/i.test(header)) return null;
  return /^bearer\s+(\S+)$/i.exec(header)?.[1] ?? '';
}
