import type { Evidence, Page, PrepItem, PrepItemStatus, PrepStatus } from '../../shared/api.ts';
import { type Db, tx } from '../db/index.ts';
import { normalize, normalizeQuestion } from '../knowledge/tokenize.ts';
import { newId } from '../security/crypto.ts';
import type { Meanings } from './meaning.ts';

/** Chunks of a document, by their position in it. */
export interface Place {
  doc: string;
  from: number;
  to: number;
}

export interface Item extends Omit<PrepItem, 'status'> {
  siteId: string;
  variants: string[];
  /** "new" has not been worked on yet. */
  status: PrepItemStatus | 'new';
  /** What a run still has to do with it. */
  step: 'sort' | 'answer' | null;
  /** The passages that raise the question. */
  foundIn: Place[];
}

export interface FaqRow {
  id: string;
  question: string;
  variants: string[];
  answer: string;
  origin: 'person' | 'ai';
  enabled: boolean;
  evidence: Evidence[];
}

type Stored<T, K extends keyof T> = Omit<T, K> & Record<K, string>;

type StoredFaq = Stored<Omit<FaqRow, 'enabled'>, 'variants' | 'evidence'> & { enabled: number };

const COLUMNS = `id, site_id AS siteId, question, variants, topic, status, step, importance, asked, origin, reason, options,
  found_in AS foundIn, faq_id AS faqId, updated_at AS updatedAt`;
const OPEN = "status IN ('conflict', 'missing', 'unsure')";
const MAX_VARIANTS = 12;
const MAX_OPTIONS = 4;

/** The same words in the same order. Whether two different wordings ask the same is up to `Meanings`. */
const normOf = (question: string) =>
  normalize(question)
    .replace(/\s+/g, ' ')
    .replace(/[\s?？!！。.]+$/, '')
    .trim();

const toItem = (row: unknown): Item => {
  const stored = row as Stored<Item, 'variants' | 'options' | 'foundIn'>;
  return {
    ...stored,
    variants: JSON.parse(stored.variants),
    options: JSON.parse(stored.options),
    foundIn: JSON.parse(stored.foundIn),
  };
};

export const isOpen = ({ status }: Item) =>
  status === 'conflict' || status === 'missing' || status === 'unsure';

/** Nobody but the owner changes an entry that the owner wrote, took over or switched off. */
export const isPersons = (entry: FaqRow | undefined): boolean =>
  entry !== undefined && (entry.origin === 'person' || !entry.enabled);

export const phrasingsOf = ({ question, variants }: { question: string; variants: string[] }) => [
  question,
  ...variants,
];

/** Adds phrasings that are not there yet. The order says what is kept when there are too many. */
export function addVariants(item: { question: string; variants: string[] }, more: string[]): void {
  const seen = new Set<string>([normalizeQuestion(item.question)]);
  item.variants = [...item.variants, ...more]
    .filter((text) => {
      const norm = normalizeQuestion(text);
      if (!norm || seen.has(norm)) return false;
      seen.add(norm);
      return true;
    })
    .slice(0, MAX_VARIANTS);
}

/** Puts answers by staff before the others that a person can choose from. */
export function offer(item: Item, options: Item['options']): void {
  const texts = new Set(options.map(({ answer }) => answer));
  item.options = [...options, ...item.options.filter(({ answer }) => !texts.has(answer))].slice(
    0,
    MAX_OPTIONS,
  );
  item.origin = 'live';
  if (item.status === 'missing') item.status = 'unsure';
}

/** The questions that visitors can ask, and the FAQ entries made from them. */
export function createItems(db: Db, meanings: Meanings) {
  const byId = db.prepare(`SELECT ${COLUMNS} FROM prep_items WHERE id = ?`);
  const bySite = db.prepare(`SELECT ${COLUMNS} FROM prep_items WHERE site_id = ? ORDER BY rowid`);
  const insert = db.prepare(`
    INSERT INTO prep_items (norm, question, variants, topic, status, step, importance, asked, origin, reason, options,
      found_in, faq_id, updated_at, id, site_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`
    UPDATE prep_items SET norm = ?, question = ?, variants = ?, topic = ?, status = ?, step = ?, importance = ?,
      asked = ?, origin = ?, reason = ?, options = ?, found_in = ?, faq_id = ?, updated_at = ? WHERE id = ?`);
  const remove = db.prepare('DELETE FROM prep_items WHERE id = ?');
  const faqs = db.prepare(
    'SELECT id, question, variants, answer, origin, enabled, evidence FROM faqs WHERE site_id = ? ORDER BY rowid',
  );
  const insertFaq = db.prepare(`
    INSERT INTO faqs (question, variants, answer, origin, evidence, updated_at, id, site_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateFaq = db.prepare(`
    UPDATE faqs SET question = ?, variants = ?, answer = ?, origin = ?, evidence = ?, updated_at = ? WHERE id = ?`);
  const removeAiFaq = db.prepare("DELETE FROM faqs WHERE id = ? AND origin = 'ai'");
  const openGaps = db.prepare("SELECT id, question FROM gaps WHERE site_id = ? AND status = 'open'");
  const resolveGap = db.prepare("UPDATE gaps SET status = 'resolved' WHERE id = ?");

  const values = (item: Item) => [
    normOf(item.question),
    item.question,
    JSON.stringify(item.variants),
    item.topic,
    item.status,
    item.step,
    item.importance,
    item.asked,
    item.origin,
    item.reason,
    JSON.stringify(item.options),
    JSON.stringify(item.foundIn),
    item.faqId,
    item.updatedAt,
    item.id,
  ];

  const store = {
    get(id: string): Item | null {
      const row = byId.get(id);
      return row ? toItem(row) : null;
    },

    all: (siteId: string): Item[] => bySite.all(siteId).map(toItem),

    faqs: (siteId: string): FaqRow[] =>
      (faqs.all(siteId) as unknown as StoredFaq[]).map((row) => ({
        ...row,
        variants: JSON.parse(row.variants),
        evidence: JSON.parse(row.evidence),
        enabled: row.enabled === 1,
      })),

    add(siteId: string, found: Pick<Item, 'question'> & Partial<Item>): Item {
      const item: Item = {
        id: newId('prep'),
        siteId,
        variants: [],
        topic: '',
        status: 'new',
        step: 'sort',
        importance: 2,
        asked: 0,
        origin: 'document',
        reason: '',
        options: [],
        foundIn: [],
        faqId: null,
        updatedAt: Date.now(),
        ...found,
      };
      insert.run(...values(item), siteId);
      return item;
    },

    save: (item: Item): void => void update.run(...values(item)),

    remove: (id: string): void => void remove.run(id),

    /** The item that already asks this, by the question or by one of its other phrasings. */
    find(items: Item[], question: string): Item | null {
      const norm = normOf(question);
      return (
        items.find((item) => normOf(item.question) === norm) ??
        items.find((item) => phrasingsOf(item).some((known) => meanings.same(known, question))) ??
        null
      );
    },

    /** Joins a question into another one that asks the same. */
    merge(target: Item, other: Item): void {
      tx(db, () => {
        // What visitors typed is worth more than what the model came up with.
        const theirs = phrasingsOf(other);
        if (other.origin === 'visitor') target.variants = [...theirs, ...target.variants];
        addVariants(target, other.origin === 'visitor' ? [] : theirs);
        target.asked = Math.max(target.asked, other.asked);
        target.importance = Math.max(target.importance, other.importance) as Item['importance'];
        // What staff said is not lost with the question.
        if (other.origin === 'live' && isOpen(target)) offer(target, other.options);
        const docs = new Set(other.foundIn.map(({ doc }) => doc));
        target.foundIn = [...target.foundIn.filter(({ doc }) => !docs.has(doc)), ...other.foundIn];
        remove.run(other.id);
        store.save(target);
      });
    },

    /**
     * Makes an answer an FAQ entry and closes the item. Returns whether that changed anything. An entry that a person
     * has taken over or switched off is left alone: the model has no say in it any more.
     */
    publish(
      item: Item,
      entry: { answer: string; variants: string[]; evidence: Evidence[]; origin: 'person' | 'ai' },
    ): boolean {
      return tx(db, () => {
        const { answer, variants, evidence, origin } = entry;
        const all = store.faqs(item.siteId);
        const current = all.find(({ id }) => id === item.faqId);
        // Two entries for one question would leave it to chance which one a visitor gets.
        const taken = all.filter(({ id }) => id !== current?.id).flatMap(phrasingsOf);
        const own = variants.filter((text) => !taken.some((other) => meanings.same(other, text)));
        // An entry that a person wrote keeps its question, whatever the item calls it.
        const { question, variants: phrasings } =
          current?.origin === 'person' ? current : { ...item, variants: own };
        const next = { question, variants: phrasings, answer, origin, evidence };
        const isSame =
          current && Object.entries(next).every(([key, value]) => equal(value, current[key as keyof FaqRow]));
        const mayWrite = origin === 'person' || !current || (current.origin === 'ai' && current.enabled);
        const writes = mayWrite && !isSame;
        if (writes) {
          const row = [question, JSON.stringify(phrasings), answer, origin, JSON.stringify(evidence)];
          if (current) updateFaq.run(...row, Date.now(), current.id);
          else {
            item.faqId = newId('faq');
            insertFaq.run(...row, Date.now(), item.faqId, item.siteId);
          }
        }
        store.resolveGaps(item.siteId, [item.question, ...own]);
        store.close(item, item.faqId!);
        return writes;
      });
    },

    /** The question is answered by this FAQ entry. */
    close(item: Item, faqId: string): void {
      Object.assign(item, { status: 'answered', step: null, faqId, reason: '', options: [] });
      item.updatedAt = Date.now();
      store.save(item);
    },

    /** Closes what a person has answered in an own FAQ entry. Returns whether answers by the model were taken back. */
    closeAnswered(siteId: string): boolean {
      const entries = store.faqs(siteId);
      const byPeople = entries.filter(({ origin, enabled }) => origin === 'person' && enabled);
      if (byPeople.length === 0) return false;
      const settled = new Set(entries.filter(isPersons).map(({ id }) => id));
      let isPublic = false;
      for (const item of store.all(siteId)) {
        if (item.status === 'ignored' || settled.has(item.faqId ?? '')) continue;
        const theirs = byPeople.find((entry) =>
          phrasingsOf(entry).some((text) => meanings.same(text, item.question)),
        );
        if (!theirs) continue;
        isPublic = store.withdraw(item) || isPublic;
        store.close(item, theirs.id);
      }
      return isPublic;
    },

    /** Takes back what the model has published. Returns whether there was something. */
    withdraw(item: Item): boolean {
      const { faqId } = item;
      if (!faqId || removeAiFaq.run(faqId).changes === 0) return false;
      item.faqId = null;
      return true;
    },

    resolveGaps(siteId: string, phrasings: string[]): void {
      for (const { id, question } of openGaps.all(siteId) as { id: string; question: string }[]) {
        if (phrasings.some((text) => meanings.same(text, question))) resolveGap.run(id);
      }
    },

    // ----------------------------------------------------------- for the console

    /** An answered item shows the published answer as its only option. */
    toPublic(item: Item): PrepItem {
      const { siteId: _s, variants: _v, step: _t, foundIn: _f, status, ...rest } = item;
      const faq =
        status === 'answered' &&
        (db.prepare('SELECT answer, evidence FROM faqs WHERE id = ?').get(item.faqId) as
          | { answer: string; evidence: string }
          | undefined);
      return {
        ...rest,
        status: status === 'new' ? 'missing' : status,
        ...(faq && { options: [{ answer: faq.answer, evidence: JSON.parse(faq.evidence) }] }),
      };
    },

    page(siteId: string, status: PrepItemStatus | 'open', offset: number, limit: number): Page<PrepItem> {
      const where = `site_id = ?1 AND ${status === 'open' ? OPEN : 'status = ?2'}`;
      const args = status === 'open' ? [siteId] : [siteId, status];
      const { total } = db
        .prepare(`SELECT count(*) AS total FROM prep_items WHERE ${where}`)
        .get(...args) as { total: number };
      const rows = db
        .prepare(
          `SELECT ${COLUMNS} FROM prep_items WHERE ${where}
           ORDER BY importance DESC, asked DESC, topic, rowid LIMIT ${limit} OFFSET ${offset}`,
        )
        .all(...args);
      return { items: rows.map((row) => store.toPublic(toItem(row))), total };
    },

    countOpen: (siteId: string): number =>
      (
        db.prepare(`SELECT count(*) AS n FROM prep_items WHERE site_id = ? AND ${OPEN}`).get(siteId) as {
          n: number;
        }
      ).n,

    topics(siteId: string): PrepStatus['topics'] {
      return db
        .prepare(
          `SELECT topic, sum(status = 'answered') AS answered, count(*) AS total FROM prep_items
           WHERE site_id = ? AND status <> 'ignored' AND step IS NOT 'sort'
           GROUP BY topic ORDER BY total DESC, topic`,
        )
        .all(siteId) as unknown as PrepStatus['topics'];
    },
  };
  return store;
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type Items = ReturnType<typeof createItems>;
