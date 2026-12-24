import { Hono } from 'hono';
import type { AdminSite, NotifyTestResult, OkResponse, SiteInput } from '../../shared/api.ts';
import type { Services } from '../contracts.ts';
import { createTrialSummary } from '../summary.ts';
import { type AdminContext, type AdminEnv, badRequest, readJson, siteParam } from './admin-input.ts';

export function siteRoutes(services: Services): Hono<AdminEnv> {
  const { knowledge, sites } = services;
  const app = new Hono<AdminEnv>();
  /** Webhook addresses often carry a secret of the service behind them, so only owners get to see them. */
  const visible = (c: AdminContext, site: AdminSite): AdminSite => {
    if (c.get('user').role === 'owner') return site;
    const { settings } = site;
    return { ...site, settings: { ...settings, behavior: { ...settings.behavior, webhookUrl: '' } } };
  };
  const detail = (c: AdminContext, id: string): AdminSite =>
    visible(c, sites.adminList().find((site) => site.id === id)!);

  const sendTrialSummary = createTrialSummary(services);

  app.get('/sites', (c) => c.json(sites.adminList().map((site) => visible(c, site))));
  // The store validates every field, whatever the type says here.
  app.post('/sites', async (c) => {
    const site = sites.create((await readJson(c)) as unknown as SiteInput);
    return c.json(detail(c, site.id), 201);
  });
  app.get('/sites/:id', (c) => c.json(detail(c, siteParam(c, services).id)));
  app.patch('/sites/:id', async (c) => {
    const site = sites.update(siteParam(c, services).id, (await readJson(c)) as Partial<SiteInput>);
    return c.json(detail(c, site.id));
  });
  app.delete('/sites/:id', (c) => {
    const { id } = siteParam(c, services);
    for (const job of knowledge.jobs(id)) {
      if (job.status === 'running') knowledge.cancelCrawl(job.id);
    }
    services.prep.stop(id);
    sites.delete(id);
    return c.json<OkResponse>({ ok: true });
  });
  app.post('/sites/:id/notify/test', async (c) => {
    const result = await sendTrialSummary(siteParam(c, services));
    if (!result) throw badRequest('There is no notification address');
    return c.json<NotifyTestResult>(result);
  });
  return app;
}
