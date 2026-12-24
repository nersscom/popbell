import type { Hono } from 'hono';
import { type AuditAction, record } from '../audit.ts';
import type { Services } from '../contracts.ts';
import type { AdminContext, AdminEnv } from './admin-input.ts';

type Made = Record<string, unknown>;
/**
 * What a request is done to. Read before the route runs, because afterwards the thing may be gone. A function says it
 * afterwards, from the answer of the route; null means that there is nothing to record.
 */
type Target = (c: AdminContext) => string | ((made: Made) => string | null | Promise<string | null>);

/**
 * Names of the fields that differ, such as "limits.pow", or "" when nothing does. Never what is in them: addresses
 * and instructions can hold secrets.
 */
export function changedFields(before: unknown, after: unknown, path = ''): string {
  if (JSON.stringify(before) === JSON.stringify(after)) return '';
  const isTree = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isTree(before) || !isTree(after)) return path;
  const tree = before as Made;
  return Object.keys(after as Made)
    .map((key) => changedFields(tree[key], (after as Made)[key], path ? `${path}.${key}` : key))
    .filter(Boolean)
    .join(', ');
}

/**
 * Writes down who changed what, for the routes that matter. In one place, so that the routes themselves stay free of
 * it. Accounts and sign-ins are recorded where they happen. Call before the routes are registered.
 */
export function recordActivity(app: Hono<AdminEnv>, { db, llm, sites }: Services): void {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  /** One column of the row that `:id` names. */
  const column = (table: string, sql: string) => {
    const read = db.prepare(`SELECT ${sql} AS value FROM ${table} WHERE id = ?`);
    return (c: AdminContext) => text(read.get(c.req.param('id')!)?.value);
  };
  /** A field of what the route has made. */
  const made =
    (field: string): Target =>
    () =>
    (answer) =>
      text(answer[field]);
  const siteName = column('sites', 'name');
  const SITE_NAME = '(SELECT name FROM sites WHERE id = site_id)';

  const on = (method: string, path: string, action: AuditAction, target: Target) =>
    // As middleware for this path, so that Hono reads `:id`.
    app.use(path, async (c, next) => {
      if (method === '*' ? c.req.method === 'GET' : c.req.method !== method) return next();
      const before = target(c);
      await next();
      if (!c.res.ok) return;
      const what = typeof before === 'string' ? before : await before((await c.res.clone().json()) as Made);
      if (what !== null) record(db, c.get('user'), action, what);
    });

  on('POST', '/sites', 'site.create', made('name'));
  on('DELETE', '/sites/:id', 'site.delete', siteName);
  on('PATCH', '/sites/:id', 'site.update', (c) => {
    const settings = () => {
      const site = sites.get(c.req.param('id')!);
      if (!site) return null;
      const { name, baseUrl, allowedOrigins } = site;
      return { name, baseUrl, allowedOrigins, ...site.settings };
    };
    const before = settings();
    return () => {
      const after = settings();
      const fields = changedFields(before, after);
      return fields ? `${after?.name}: ${fields}` : null;
    };
  });
  // Whoever has the secret can sign in as any visitor of the site, so looking at it is worth a line as well.
  on('GET', '/sites/:id/identity', 'identity.view', siteName);
  on('POST', '/sites/:id/identity/rotate', 'identity.rotate', siteName);
  on(
    'PUT',
    '/system/verify-files',
    'verify.update',
    () =>
      ({ files }) =>
        (files as { name: string }[]).map(({ name }) => name).join(', '),
  );
  on('PUT', '/llm', 'model.update', (c) => {
    const settings = () => {
      const { source: _, failure: __, backups, prep, ...rest } = llm.describe();
      return structuredClone({
        ...rest,
        backups: backups.map(({ provider, baseUrl, model }) => ({ provider, baseUrl, model })),
        prep: prep.separate ? prep : { separate: false },
      });
    };
    const before = settings();
    return async () => {
      const fields = changedFields(before, settings())
        .split(', ')
        .filter((field) => field && !/(hasApiKey|images)$/.test(field));
      // Whether there is a key says nothing about a new one in place of the old one.
      const { apiKey, backups, embedding, prep } = (await c.req.json()) as Record<string, Made | undefined>;
      if (apiKey !== undefined) fields.push('apiKey');
      const isKeyed = (backup: Made) => backup.apiKey !== undefined;
      if (Array.isArray(backups) && backups.some(isKeyed)) fields.push('backups.apiKey');
      if (embedding?.apiKey !== undefined) fields.push('embedding.apiKey');
      if (prep?.apiKey !== undefined) fields.push('prep.apiKey');
      return fields.join(', ') || null;
    };
  });

  on('POST', '/sites/:id/documents', 'document.create', made('title'));
  on('POST', '/sites/:id/files', 'document.create', made('title'));
  on('DELETE', '/documents/:id', 'document.delete', column('documents', 'title'));
  on('POST', '/sites/:id/crawl', 'crawl.start', made('startUrl'));
  on('POST', '/sites/:id/faqs', 'faq.create', made('question'));
  on('POST', '/gaps/:id/answer', 'faq.create', made('question'));
  on('DELETE', '/faqs/:id', 'faq.delete', column('faqs', 'question'));
  on('POST', '/sites/:id/faqs/import', 'faq.import', (c) => {
    const site = siteName(c);
    return ({ imported }) => (imported ? `${site}: ${imported}` : null);
  });
  on('*', '/prep/items/:id/*', 'prep.decide', column('prep_items', 'question'));
  on('POST', '/sites/:id/prep/sources', 'prep.source', (c) => async () => {
    const { origin } = (await c.req.json()) as Made;
    return text(origin);
  });

  // What visitors wrote is not repeated here, only on which website it was.
  on('DELETE', '/conversations/:id', 'conversation.delete', column('sessions', SITE_NAME));
  on('DELETE', '/contacts/:id', 'contact.delete', column('contacts', SITE_NAME));
  on('GET', '/sites/:id/conversations/export', 'conversations.export', siteName);
  on('GET', '/sites/:id/contacts/export', 'contacts.export', siteName);
  on('GET', '/sites/:id/faqs/export', 'faqs.export', siteName);
  // The console first asks whether a backup is possible.
  on('GET', '/backup', 'backup', (c) => (c.req.query('check') ? () => null : ''));
}
