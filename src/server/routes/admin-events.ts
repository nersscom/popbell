import { Hono } from 'hono';
import { type AdminEvents, DUTIES, type EventType } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { EVENT_TYPES, readEvents, seqOf } from '../events.ts';
import { askPeople, translationsOf } from '../extension/people.ts';
import { type AdminEnv, badRequest, numberQuery } from './admin-input.ts';

/** For programs that look in every few minutes. Reading leaves nothing behind: nobody counts as present or as informed. */
export function eventRoutes(services: Services): Hono<AdminEnv> {
  const { config, db, sites } = services;
  const app = new Hono<AdminEnv>();
  app.get('/events', (c) => {
    const siteId = c.req.query('site') || null;
    if (siteId && !sites.get(siteId)) throw new HttpError(404, 'unknown_site', 'This site does not exist');
    const wanted = (c.req.query('types') ?? '')
      .split(',')
      .map((type) => type.trim())
      .filter(Boolean);
    const unknown = wanted.find((type) => !EVENT_TYPES.includes(type as EventType));
    if (unknown) throw badRequest(`There is no type "${unknown}". The types are ${EVENT_TYPES.join(', ')}`);
    // Empty as well: the first round of a loop in a shell has nothing to send yet.
    const cursor = c.req.query('after') || undefined;
    const after = cursor === undefined ? null : seqOf(cursor);
    const events =
      cursor !== undefined && after === null
        ? null
        : readEvents(db, {
            after,
            limit: numberQuery(c, 'limit', 50, 1, 200),
            siteId,
            types: wanted.length > 0 ? (wanted as EventType[]) : EVENT_TYPES,
            duties: DUTIES[c.get('user').role],
            console: config.publicUrl,
            translated: {
              messages: (ids) => translationsOf(services, ids),
              contact: (id, contact) => {
                const site = sites.get(id);
                const translated =
                  site && askPeople(services, (people) => people.contacts?.(site, [contact]), null);
                return translated?.[0]?.translation;
              },
            },
          });
    // Also after an older backup was restored: then the numbers begin again below this one.
    if (!events) throw badRequest('This cursor is not known here. Ask once without "after" to get a new one');
    return c.json<AdminEvents>(events);
  });
  return app;
}
