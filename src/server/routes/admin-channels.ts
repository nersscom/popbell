import { Hono } from 'hono';
import type { ChannelStatus, IdentitySecret, InstallCheck } from '../../shared/api.ts';
import { checkInstall } from '../channels/install.ts';
import { listSeen } from '../channels/seen.ts';
import { HttpError, type Services } from '../contracts.ts';
import { identitySecret } from '../security/identity.ts';
import { SlidingWindow } from '../security/limiter.ts';
import { isOwnOrigin, publicOrigin } from '../security/origin.ts';
import { type AdminEnv, readJson, siteParam } from './admin-input.ts';

const CHECKS_PER_MINUTE = 10;

/** Where the assistant is in use, whether it is installed, and the secret for signed-in visitors. */
export function channelRoutes(services: Services): Hono<AdminEnv> {
  const { config, db } = services;
  const app = new Hono<AdminEnv>();
  const checks = new SlidingWindow(60_000);

  app.get('/sites/:id/channels', (c) =>
    c.json<ChannelStatus>({ seen: listSeen(db, siteParam(c, services).id) }),
  );

  app.post('/sites/:id/channels/check', async (c) => {
    const site = siteParam(c, services);
    const { url } = await readJson(c);
    if (url !== undefined && typeof url !== 'string') {
      throw new HttpError(400, 'bad_request', 'url must be the address of a page');
    }
    const retryAfter = checks.retryAfter(site.id, CHECKS_PER_MINUTE);
    if (retryAfter > 0) {
      throw new HttpError(429, 'rate_limited', 'Too many checks in a short time', { retryAfter });
    }
    checks.hit(site.id);
    const check = await checkInstall(services, site, url?.trim() ?? '', {
      server: publicOrigin(c, config),
      isServer: (origin) => isOwnOrigin(c, config, origin),
    });
    return c.json<InstallCheck>(check);
  });

  app.get('/sites/:id/identity', (c) =>
    c.json<IdentitySecret>({ secret: identitySecret(db, config, siteParam(c, services).id) }),
  );
  app.post('/sites/:id/identity/rotate', (c) => {
    const { id } = siteParam(c, services);
    db.prepare('UPDATE sites SET identity_version = identity_version + 1 WHERE id = ?').run(id);
    return c.json<IdentitySecret>({ secret: identitySecret(db, config, id) });
  });
  return app;
}
