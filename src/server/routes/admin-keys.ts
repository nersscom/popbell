import { Hono } from 'hono';
import type { ApiKey, ApiKeyList, NewApiKey, OkResponse } from '../../shared/api.ts';
import { record } from '../audit.ts';
import type { Services } from '../contracts.ts';
import type { AdminAuth } from '../security/admin-auth.ts';
import { type ApiKeys, cleanKeyChange, cleanKeyInput } from '../security/api-keys.ts';
import { clientAddress } from '../security/client-ip.ts';
import { type AdminEnv, readJson } from './admin-input.ts';

/**
 * Only for people, see `needsPerson`. A new key works after its maker has left, and a wider address list lets in who
 * was kept out, so both take the own password. Revoking must be quick and does not.
 */
export function keyRoutes({ config, db }: Services, { confirm }: AdminAuth, keys: ApiKeys): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/keys', (c) => c.json<ApiKeyList>({ items: keys.list(), address: clientAddress(c, config) }));

  app.post('/keys', async (c) => {
    const { password, ...body } = await readJson(c);
    const input = cleanKeyInput(body);
    await confirm(c.get('cookie'), password);
    const made = keys.create(input, c.get('user'));
    record(db, c.get('user'), 'key.create', made.key.name);
    return c.json<NewApiKey>(made, 201);
  });

  app.patch('/keys/:id', async (c) => {
    const { password, ...body } = await readJson(c);
    const { id } = keys.get(c.req.param('id'));
    const change = cleanKeyChange(body);
    await confirm(c.get('cookie'), password);
    const before = keys.get(id);
    const after = keys.update(id, change);
    if (after.name !== before.name || after.allowedIps.join() !== before.allowedIps.join()) {
      record(db, c.get('user'), 'key.update', after.name);
    }
    return c.json<ApiKey>(after);
  });

  app.delete('/keys/:id', (c) => {
    const { id, name } = keys.get(c.req.param('id'));
    keys.remove(id);
    record(db, c.get('user'), 'key.delete', name);
    return c.json<OkResponse>({ ok: true });
  });
  return app;
}
