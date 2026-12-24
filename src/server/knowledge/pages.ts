import type { DocumentInput, OutsideLinks, Site } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import type { Documents } from './documents.ts';
import type { Link } from './extract.ts';
import type { Fetcher, FoundPage } from './fetcher.ts';
import { normalizeUrl, withoutTracking } from './url.ts';

const MAX_ALIASES = 5000;
const MAX_WITHDRAWN = 20_000;
const HOUR = 60 * 60_000;
/** A page that leads elsewhere or asks for a login for this long is not public any more. */
const CLOSED_FOR_GOOD = 3 * 24 * HOUR;
/** Links kept per page. */
const MAX_LINKS = 500;
const MAX_OUTSIDE_LINKS = 50;
const MAX_OUTSIDE_ORIGINS = 30;
const MAX_EXAMPLES = 5;

/** Pages stored from the website. Shared by the crawler and by learning from visits. */
export function createPages(deps: {
  db: Db;
  documents: Documents;
  fetcher: Pick<Fetcher, 'pageUrl' | 'isReadable'>;
  upsert(
    siteId: string,
    input: DocumentInput,
    opts: { generate: boolean },
  ): Promise<{ id: string; changed: boolean }>;
  remove(siteId: string, docId: string): void;
}) {
  const { db, documents, fetcher, upsert, remove } = deps;
  /** Addresses that show another page. Rebuilt by visits after a restart. */
  const aliases = new Map<string, string>();
  /** "site key" of a stored page → time when the website was first seen to have withdrawn it. */
  const goneSince = new Map<string, number>();
  const closedSince = db.prepare(
    'SELECT closed_since AS at FROM documents WHERE site_id = ? AND url_key = ?',
  );
  const setClosed = db.prepare('UPDATE documents SET closed_since = ? WHERE site_id = ? AND url_key = ?');
  const deleteLinks = db.prepare('DELETE FROM page_links WHERE doc_id = ?');
  // Selected from the documents because the page may have been deleted in the meantime.
  const insertLink = db.prepare(
    'INSERT OR IGNORE INTO page_links (doc_id, site_id, url_key) SELECT id, site_id, ?2 FROM documents WHERE id = ?1',
  );

  const deleteOutside = db.prepare('DELETE FROM outside_links WHERE doc_id = ?');
  const insertOutside = db.prepare(
    'INSERT OR IGNORE INTO outside_links (doc_id, site_id, origin, url, text) SELECT id, site_id, ?2, ?3, ?4 FROM documents WHERE id = ?1',
  );
  const outsideOrigins = db.prepare(
    'SELECT origin, count(*) AS links FROM outside_links WHERE site_id = ? GROUP BY origin ORDER BY links DESC, origin',
  );
  const outsideExamples = db.prepare(
    `SELECT url, max(text) AS text FROM outside_links WHERE site_id = ? AND origin = ?
     GROUP BY url ORDER BY count(*) DESC, url LIMIT ${MAX_EXAMPLES}`,
  );
  const stored = db.prepare('SELECT read_by AS readBy FROM documents WHERE site_id = ? AND url_key = ?');

  function saveLinks(site: Site, docId: string, links: Link[]): void {
    const keys = new Set<string>();
    const outside = new Map<string, { origin: string; text: string }>();
    for (const link of links) {
      const target = new URL(link.url);
      if (!fetcher.isReadable(site, target)) {
        if (outside.size < MAX_OUTSIDE_LINKS) {
          outside.set(withoutTracking(target), { origin: target.origin, text: link.text });
        }
        continue;
      }
      const url = keys.size < MAX_LINKS && fetcher.pageUrl(site, link.url);
      if (url) keys.add(normalizeUrl(url.href));
    }
    tx(db, () => {
      deleteLinks.run(docId);
      for (const key of keys) insertLink.run(docId, key);
      deleteOutside.run(docId);
      for (const [url, { origin, text }] of outside) insertOutside.run(docId, origin, url, text);
    });
  }

  const isStored = (siteId: string, key: string) => documents.idByKey(siteId, key) !== null;

  /** The address answers as it should. */
  function confirm(siteId: string, key: string): void {
    goneSince.delete(`${siteId} ${key}`);
    setClosed.run(null, siteId, key);
  }

  function drop(siteId: string, key: string): void {
    aliases.delete(`${siteId} ${key}`);
    goneSince.delete(`${siteId} ${key}`);
    const id = documents.idByKey(siteId, key);
    if (id) remove(siteId, id);
  }

  return {
    isStored,

    /** Key under which an address is stored. */
    keyOf(siteId: string, url: string): string {
      const key = normalizeUrl(url);
      return isStored(siteId, key) ? key : (aliases.get(`${siteId} ${key}`) ?? key);
    },

    /** The address `from` shows the page `to`. */
    alias(siteId: string, from: string, to: string): void {
      if (aliases.size >= MAX_ALIASES) aliases.delete(aliases.keys().next().value!);
      aliases.set(`${siteId} ${from}`, to);
    },

    /** The address is no page of its own any more. */
    drop,

    /**
     * The website seems to have taken the page back. One wrong answer must not cost a page: a second one at least an
     * hour later, without a good one in between, removes it. True when it did.
     */
    withdraw(siteId: string, key: string): boolean {
      const id = `${siteId} ${key}`;
      const since = goneSince.get(id);
      if (since === undefined) {
        if (goneSince.size >= MAX_WITHDRAWN) goneSince.delete(goneSince.keys().next().value!);
        goneSince.set(id, Date.now());
      }
      if (since === undefined || Date.now() - since < HOUR) return false;
      drop(siteId, key);
      return true;
    },

    /**
     * The address leads elsewhere for now, or asks for a login. Removes the page once that has lasted for days. True
     * when it did.
     */
    noteClosed(siteId: string, key: string): boolean {
      const { at } = (closedSince.get(siteId, key) ?? { at: 0 }) as { at: number | null };
      if (at === null) setClosed.run(Date.now(), siteId, key);
      if (at === null || Date.now() - at < CLOSED_FOR_GOOD) return false;
      drop(siteId, key);
      return true;
    },

    confirm,

    /** Links to origins that are not read, most linked first. */
    outsideLinks(site: Site): OutsideLinks[] {
      const origins = outsideOrigins.all(site.id) as Omit<OutsideLinks, 'examples'>[];
      return origins
        .filter(({ origin }) => !fetcher.isReadable(site, new URL(origin)))
        .slice(0, MAX_OUTSIDE_ORIGINS)
        .map(({ origin, links }) => ({
          origin,
          links,
          examples: outsideExamples.all(site.id, origin) as OutsideLinks['examples'],
        }));
    },

    /** Stores a page under the address that answered. True when it is new or changed. */
    async save(
      site: Site,
      { url, page, readBy, needsBrowser }: FoundPage & { needsBrowser?: boolean },
      /** Whether a model may write the suggested questions. */
      opts: { generate: boolean },
    ): Promise<boolean> {
      const key = normalizeUrl(url);
      aliases.delete(`${site.id} ${key}`);
      // Without the browser there is only the description, which must not replace the text it once read.
      if (needsBrowser && stored.get(site.id, key)?.readBy === 'browser') {
        confirm(site.id, key);
        return false;
      }
      const { title, content, headings, links } = page;
      const input: DocumentInput = { kind: 'page', url, title, content, headings, readBy };
      const { id, changed } = await upsert(site.id, input, opts);
      saveLinks(site, id, links);
      confirm(site.id, key);
      return changed;
    },
  };
}

export type Pages = ReturnType<typeof createPages>;
