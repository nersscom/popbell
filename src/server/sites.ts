import { isIP } from 'node:net';
import type { AdminSite, DeepPartial, SiteSettings } from '../shared/api.ts';
import type { Config, Site, SiteStore } from './contracts.ts';
import { HttpError } from './contracts.ts';
import { type Db, tx } from './db/index.ts';
import { newId } from './security/crypto.ts';
import { miniProgramOrigin } from './security/origin.ts';
import { applySettings, withDefaults } from './site-settings.ts';

interface SiteRow {
  id: string;
  name: string;
  base_url: string;
  allowed_origins: string;
  settings: string;
  kb_version: number;
  created_at: number;
}

type Stats = AdminSite['stats'];

const COUNTS = `
  (SELECT count(*) FROM documents WHERE site_id = s.id) AS documents,
  (SELECT count(*) FROM chunks WHERE site_id = s.id) AS chunks,
  (SELECT count(*) FROM faqs WHERE site_id = s.id) AS faqs,
  (SELECT count(*) FROM gaps WHERE site_id = s.id AND status = 'open') AS openGaps,
  (SELECT count(*) FROM contacts WHERE site_id = s.id AND read = 0 AND lead = 0) AS unreadContacts,
  (SELECT count(*) FROM contacts WHERE site_id = s.id AND read = 0 AND lead = 1) AS openLeads`;

export function createSites(db: Db, config: Pick<Config, 'publicUrl'>): SiteStore {
  const one = db.prepare('SELECT * FROM sites WHERE id = ?');
  const all = db.prepare('SELECT * FROM sites ORDER BY created_at, id');
  const withCounts = db.prepare(`SELECT s.*, ${COUNTS} FROM sites s ORDER BY s.created_at, s.id`);

  const wasUsed = db.prepare(
    'SELECT EXISTS (SELECT 1 FROM documents WHERE site_id = ?1) OR EXISTS (SELECT 1 FROM sessions WHERE site_id = ?1) AS yes',
  );

  const find = (id: string): SiteRow => {
    const row = one.get(id) as SiteRow | undefined;
    if (!row) throw new HttpError(404, 'unknown_site', 'This site does not exist');
    return row;
  };

  const store: SiteStore = {
    get(id) {
      const row = one.get(id) as SiteRow | undefined;
      return row ? toSite(row) : null;
    },

    resolve(id, origin) {
      if (id) return store.get(id);
      const sites = store.list();
      const match = origin ? sites.find((site) => store.isOriginAllowed(site, origin)) : undefined;
      return match ?? (sites.length === 1 ? sites[0]! : null);
    },

    list: () => (all.all() as unknown as SiteRow[]).map(toSite),

    adminList: () =>
      (withCounts.all() as unknown as (SiteRow & Stats)[]).map((row) => {
        const { kbVersion: _, ...site } = toSite(row);
        const { documents, chunks, faqs, openGaps, unreadContacts, openLeads } = row;
        return { ...site, stats: { documents, chunks, faqs, openGaps, unreadContacts, openLeads } };
      }),

    create(input) {
      const baseUrl = cleanBaseUrl(input.baseUrl);
      const origins = input.allowedOrigins?.length ? input.allowedOrigins : originsFor(baseUrl);
      const id = newId('site', 12);
      db.prepare(
        'INSERT INTO sites (id, name, base_url, allowed_origins, settings, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        cleanName(input.name) || new URL(baseUrl).hostname,
        baseUrl,
        JSON.stringify(cleanOrigins(origins)),
        JSON.stringify(applySettings({}, input.settings ?? {})),
        Date.now(),
      );
      return toSite(find(id));
    },

    update(id, input) {
      const row = find(id);
      const baseUrl = input.baseUrl === undefined ? row.base_url : cleanBaseUrl(input.baseUrl);
      let origins = JSON.parse(row.allowed_origins) as string[];
      if (input.allowedOrigins !== undefined) origins = cleanOrigins(input.allowedOrigins);
      // The site moved: without this the assistant would stop working at the new address.
      else if (baseUrl !== row.base_url) {
        // Nothing was ever read or asked there, so the old address was a slip, and may be somebody else's website.
        const slips = wasUsed.get(id)!.yes ? [] : originsFor(row.base_url);
        origins = cleanOrigins([
          ...origins.filter((origin) => !slips.includes(origin)),
          ...originsFor(baseUrl),
        ]);
      }
      const settings = applySettings(JSON.parse(row.settings), input.settings ?? {});
      db.prepare(
        'UPDATE sites SET name = ?, base_url = ?, allowed_origins = ?, settings = ? WHERE id = ?',
      ).run(
        (input.name === undefined ? '' : cleanName(input.name)) || row.name,
        baseUrl,
        JSON.stringify(origins),
        JSON.stringify(settings),
        id,
      );
      return toSite(find(id));
    },

    delete(id) {
      tx(db, () => {
        // Foreign keys do not reach the full-text index.
        db.prepare('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE site_id = ?)').run(id);
        db.prepare('DELETE FROM sites WHERE id = ?').run(id);
      });
    },

    isOriginAllowed(site, origin) {
      const candidate = origin.toLowerCase();
      if (config.publicUrl && candidate === config.publicUrl) return true;
      return (
        site.allowedOrigins.some((allowed) => matchesOrigin(allowed, candidate)) ||
        site.settings.channels.wechat.some((appId) => miniProgramOrigin(appId) === candidate)
      );
    },

    isOriginReadable(site, origin) {
      const { sources } = site.settings.behavior;
      return (
        store.isOriginAllowed(site, origin) ||
        sources.some((source) => matchesOrigin(source, origin.toLowerCase()))
      );
    },
  };
  return store;
}

function toSite(row: SiteRow): Site {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    allowedOrigins: JSON.parse(row.allowed_origins),
    settings: withDefaults(JSON.parse(row.settings) as DeepPartial<SiteSettings>),
    kbVersion: row.kb_version,
    createdAt: row.created_at,
  };
}

/** "https://*.example.com" covers every subdomain, but not example.com itself. */
function matchesOrigin(allowed: string, origin: string): boolean {
  const star = allowed.indexOf('*.');
  if (star < 0) return allowed === origin;
  const scheme = allowed.slice(0, star);
  const suffix = allowed.slice(star + 1);
  return (
    origin.length > scheme.length + suffix.length &&
    origin.startsWith(scheme) &&
    origin.endsWith(suffix) &&
    /^[a-z0-9.-]+$/.test(origin.slice(scheme.length, -suffix.length))
  );
}

function cleanName(name: unknown): string {
  if (typeof name !== 'string') throw new HttpError(400, 'bad_request', 'name must be text');
  return name.trim().slice(0, 80);
}

function parseHttpUrl(value: unknown, field: string): URL {
  const input = typeof value === 'string' ? value.trim() : '';
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  const parsed = input && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) {
    throw new HttpError(400, 'bad_request', `${field}: "${input.slice(0, 100)}" is not a website address`);
  }
  return parsed;
}

function cleanBaseUrl(value: unknown): string {
  const url = parseHttpUrl(value, 'baseUrl');
  if (url.hostname.includes('*')) throw new HttpError(400, 'bad_request', 'baseUrl cannot contain *');
  return url.pathname === '/' ? url.origin : url.origin + url.pathname;
}

function cleanOrigins(values: unknown): string[] {
  if (!Array.isArray(values)) throw new HttpError(400, 'bad_request', 'allowedOrigins must be a list');
  const origins = values
    .filter((value) => typeof value !== 'string' || value.trim() !== '')
    .map((value) => {
      const { origin, hostname } = parseHttpUrl(value, 'allowedOrigins');
      if (hostname.includes('*') && !/^\*(\.[a-z0-9-]+){2,}$/.test(hostname)) {
        throw new HttpError(400, 'bad_request', `"${origin}": use * only as in https://*.example.com`);
      }
      return origin;
    });
  return [...new Set(origins)].slice(0, 50);
}

/** The site's own origin and its www or non-www twin. */
function originsFor(baseUrl: string): string[] {
  const { origin, hostname } = new URL(baseUrl);
  if (hostname.startsWith('www.')) return [origin, origin.replace('://www.', '://')];
  const labels = hostname.split('.');
  // "example.com" and "example.com.cn" have a www twin; "docs.example.com" does not.
  const isApex = labels.length === 2 || (labels.length === 3 && labels[1]!.length <= 3);
  return isApex && !isIP(hostname) ? [origin, origin.replace('://', '://www.')] : [origin];
}
