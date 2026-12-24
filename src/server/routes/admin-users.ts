import { Hono } from 'hono';
import type { AdminUser, AuditEntry, OkResponse, Page } from '../../shared/api.ts';
import { type AuditAction, accountName, listAudit, record } from '../audit.ts';
import type { Services } from '../contracts.ts';
import type { AdminAuth } from '../security/admin-auth.ts';
import { type AdminContext, type AdminEnv, numberQuery, readJson } from './admin-input.ts';

export function userRoutes({ db }: Services, { accounts, confirm }: AdminAuth): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  const note = (c: AdminContext, action: AuditAction, user: AdminUser) =>
    record(db, c.get('user'), action, accountName(user));

  /**
   * An owner can read and change everything, so whoever finds an open console must not be able to make themselves one
   * for good, or to throw the real ones out.
   */
  const guardOwners = async (c: AdminContext, concerned: boolean, password: unknown) => {
    if (concerned) await confirm(c.get('cookie'), password);
  };

  app.get('/users', (c) => c.json(accounts.list()));

  app.post('/users', async (c) => {
    const { password, ...input } = await readJson(c);
    await guardOwners(c, input.role === 'owner', password);
    const invitation = accounts.create(input);
    note(c, 'user.invite', invitation.user);
    return c.json(invitation, 201);
  });

  app.patch('/users/:id', async (c) => {
    const { password, ...change } = await readJson(c);
    const me = c.get('user');
    const before = accounts.get(c.req.param('id'));
    const concerned = before.id !== me.id && (before.role === 'owner' || change.role === 'owner');
    await guardOwners(c, concerned, password);
    const after = accounts.update(before.id, change, me);
    if (after.login !== before.login || after.name !== before.name) note(c, 'user.update', after);
    if (after.role !== before.role) note(c, `user.role.${after.role}`, after);
    if (after.disabled !== before.disabled) note(c, after.disabled ? 'user.disable' : 'user.enable', after);
    return c.json(after);
  });

  app.post('/users/:id/invite', async (c) => {
    const { password } = await readJson(c);
    const user = accounts.get(c.req.param('id'));
    await guardOwners(c, user.role === 'owner', password);
    const invitation = accounts.invite(user.id);
    note(c, 'user.link', user);
    return c.json(invitation);
  });

  app.delete('/users/:id', async (c) => {
    const user = accounts.get(c.req.param('id'));
    if (user.role === 'owner') await guardOwners(c, true, (await readJson(c)).password);
    accounts.remove(user.id, c.get('user'));
    note(c, 'user.delete', user);
    return c.json<OkResponse>({ ok: true });
  });

  app.get('/audit', (c) =>
    c.json<Page<AuditEntry>>(
      listAudit(db, numberQuery(c, 'offset', 0, 0, 1e9), numberQuery(c, 'limit', 50, 1, 200)),
    ),
  );
  return app;
}
