/**
 * Answers and settings that come with the program. The database keeps what the program put there last. A new release
 * replaces what is still the same. What the owner has changed, switched off or deleted stays that way.
 */
import { isDeepStrictEqual } from 'node:util';
import type { SiteSettings } from '../shared/api.ts';
import type { Site, SiteStore } from './contracts.ts';
import type { Db } from './db/index.ts';
import { deleteFaq, insertFaq } from './routes/admin-faqs.ts';
import type { OwnSite } from './seed.ts';
import { applySettings } from './site-settings.ts';

type ShippedFaq = OwnSite['faqs'][number];
export type Place = { id: string } & NonNullable<ShippedFaq['from']>;

interface Entry {
  id: string;
  /** Question, variants and answer as they were put there. Empty when the entry is the owner's. */
  text: string;
  /** The place on the page. */
  from: string;
}

interface Shipped {
  /** By question. */
  faqs: Record<string, Entry>;
  /** By "section.key". */
  settings: Record<string, unknown>;
}

/** Everything that is seeded gets the same time as its site, give or take the writing. Whoever edits comes later. */
const SEEDING_MS = 5_000;

const keyOf = (siteId: string) => `shipped.${siteId}`;
const textOf = ({ question, variants, answer }: Pick<ShippedFaq, 'question' | 'variants' | 'answer'>) =>
  JSON.stringify([question, variants, answer]);

interface Row {
  id: string;
  question: string;
  variants: string;
  answer: string;
  enabled: number;
  origin: string;
  evidence: string;
  updatedAt: number;
}
const textOfRow = (row: Row) => textOf({ ...row, variants: JSON.parse(row.variants) as string[] });

/**
 * Brings the answers up to this release. Returns the places whose passage has to be looked up again, and whether
 * visitors may get other answers now. To be called in a transaction, right after the site was made or found.
 */
export function updateShipped(
  db: Db,
  sites: Pick<SiteStore, 'update'>,
  site: Site,
  own: OwnSite,
  isNew: boolean,
): { places: Place[]; changed: boolean } {
  const rows = db
    .prepare(
      'SELECT id, question, variants, answer, enabled, origin, evidence, updated_at AS updatedAt FROM faqs WHERE site_id = ?',
    )
    .all(site.id) as unknown as Row[];
  const stored = db.prepare('SELECT value FROM kv WHERE key = ?').get(keyOf(site.id)) as
    | { value: string }
    | undefined;
  const last: Shipped = stored
    ? JSON.parse(stored.value)
    : { faqs: isNew ? {} : adopt(own, site, rows), settings: {} };
  const next: Shipped = { faqs: {}, settings: {} };
  const places: Place[] = [];
  let changed = false;

  const byId = new Map(rows.map((row) => [row.id, row]));
  const questions = new Map(rows.map((row) => [row.question, row]));
  const isUntouched = (entry: Entry, row: Row | undefined): row is Row =>
    row?.enabled === 1 && row.origin === 'person' && textOfRow(row) === entry.text;

  // First, so that a question which is asked in other words now does not stand there twice.
  for (const [question, entry] of Object.entries(last.faqs)) {
    if (own.faqs.some((faq) => faq.question === question) || !isUntouched(entry, byId.get(entry.id)))
      continue;
    deleteFaq(db, entry.id);
    changed = true;
  }

  for (const faq of own.faqs) {
    const text = textOf(faq);
    const from = JSON.stringify(faq.from ?? null);
    const entry = last.faqs[faq.question];
    if (!entry) {
      // The owner has answered the same question already.
      const theirs = questions.get(faq.question);
      const id = theirs?.id ?? insertFaq(db, site.id, faq).id;
      next.faqs[faq.question] = { id, text: theirs ? '' : text, from };
      if (theirs) continue;
      if (faq.from) places.push({ id, ...faq.from });
      changed = true;
      continue;
    }
    const row = byId.get(entry.id);
    if (!isUntouched(entry, row)) {
      next.faqs[faq.question] = entry;
      continue;
    }
    next.faqs[faq.question] = { id: entry.id, text, from };
    if (entry.text !== text) {
      db.prepare('UPDATE faqs SET variants = ?, answer = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(faq.variants),
        faq.answer,
        Date.now(),
        entry.id,
      );
      changed = true;
    }
    if (entry.from !== from) {
      // Until the page has been read below, or for good when there is no such place any more.
      db.prepare("UPDATE faqs SET evidence = '[]' WHERE id = ?").run(entry.id);
      changed = true;
    }
    // Without evidence also after a start that was cut short.
    if (faq.from && (entry.from !== from || row.evidence === '[]'))
      places.push({ id: entry.id, ...faq.from });
  }

  for (const [section, values] of Object.entries(own.settings)) {
    for (const [key, value] of Object.entries(values as object)) {
      const name = `${section}.${key}`;
      const change = { [section]: { [key]: value } };
      const current = valueAt(site.settings, section, key);
      const shipped = valueAt(applySettings(site.settings, change) as SiteSettings, section, key);
      const isTheirs =
        !isDeepStrictEqual(current, shipped) && !isDeepStrictEqual(current, last.settings[name]);
      if (isTheirs) {
        if (name in last.settings) next.settings[name] = last.settings[name];
        continue;
      }
      next.settings[name] = shipped;
      if (isDeepStrictEqual(current, shipped)) continue;
      sites.update(site.id, { settings: change });
      changed = true;
    }
  }

  db.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run(keyOf(site.id), JSON.stringify(next));
  return { places, changed };
}

/**
 * For a site from a release that kept no record (up to 0.7.1). An answer that is missing was deleted, because this
 * release brings the same ones.
 */
function adopt(own: OwnSite, site: Site, rows: Row[]): Record<string, Entry> {
  return Object.fromEntries(
    own.faqs.map(({ question, from }) => {
      const row = rows.find((one) => one.question === question);
      const isOurs = row && row.updatedAt - site.createdAt < SEEDING_MS;
      return [
        question,
        { id: row?.id ?? '', text: isOurs ? textOfRow(row) : '', from: JSON.stringify(from ?? null) },
      ];
    }),
  );
}

function valueAt(settings: SiteSettings, section: string, key: string): unknown {
  return (settings as unknown as Record<string, Record<string, unknown>>)[section]?.[key];
}
