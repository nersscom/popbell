import type { Site } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { quoteFinder } from '../knowledge/quote.ts';
import { estimateTokens } from '../llm/tokens.ts';
import type { Place } from './items.ts';

export interface Passage {
  docId: string;
  title: string;
  url: string | null;
  heading: string | null;
  text: string;
}

/** A part of a document that the model reads in one go. */
export interface Segment {
  place: Place;
  passages: Passage[];
  tokens: number;
}

interface Unread {
  id: string;
  title: string;
  url: string | null;
  kind: 'page' | 'text' | 'file';
  /** Read before, and changed since. */
  changed: number;
  links: number;
}

/** About two pages of a book. In longer texts models overlook details. */
const SEGMENT_TOKENS = 2200;
const MAX_SEGMENTS = 40;
const MAX_OPEN_DOCUMENTS = 30;

/** Parts of a page that its visitors wrote. An answer must never come from them. */
const BY_VISITORS =
  /^((全部|最新|精选|热门|用户|买家|顾客|客户|网友)?(评论|留言|评价|点评|晒单)(区|列表)?(\s*[(（]?\d+[)）]?)?|\d+\s*(条|个|则)(评论|留言|评价|点评|回复)|(\d+ )?(customer |user |recent |latest )?(comments?|reviews?|replies|testimonials?)( ?\(\d+\))?|leave a (reply|comment|review))$/i;
export const isByVisitors = (heading: string | null): boolean =>
  (heading ?? '').split('›').some((part) => BY_VISITORS.test(part.trim()));

const USEFUL =
  /pric|plan|faq|help|support|ship|deliver|return|refund|warrant|contact|product|service|guide|docs?\b|about|terms|价格|定价|帮助|常见|售后|配送|退换|保修|联系|产品|服务|指南/i;
const PASSING =
  /\/(blog|news|posts?|tags?|categor(y|ies)|archives?|author|press|events?)\b|\/page\/\d|\/(19|20)\d\d\/\d|新闻|动态|资讯/i;

/** Documents as material for questions and answers. */
export function createDocuments(db: Db) {
  const isUnread = `d.site_id = ? AND d.state = 'ready' AND (p.doc_id IS NULL OR p.content_hash <> d.content_hash
    OR p.read_at < d.updated_at)`;
  const unread = db.prepare(`
    SELECT d.id, d.title, d.url, d.kind, p.doc_id IS NOT NULL AS changed,
      (SELECT count(*) FROM page_links l WHERE l.site_id = d.site_id AND l.url_key = d.url_key) AS links
    FROM documents d LEFT JOIN prep_documents p ON p.doc_id = d.id WHERE ${isUnread}`);
  const counts = db.prepare(`
    SELECT count(*) AS unread, coalesce(max(d.updated_at), 0) AS latest
    FROM documents d LEFT JOIN prep_documents p ON p.doc_id = d.id WHERE ${isUnread}`);
  const ready = db.prepare("SELECT 1 FROM documents WHERE site_id = ? AND state = 'ready' LIMIT 1");
  const visits = db.prepare(
    "SELECT page_url AS url, count(*) AS n FROM messages WHERE site_id = ? AND role = 'user' GROUP BY page_url",
  );
  const one = db.prepare(
    'SELECT id, title, url, kind, content_hash AS hash, updated_at AS updatedAt FROM documents WHERE id = ?',
  );
  const chunks = db.prepare(
    'SELECT ord, heading, text FROM chunks WHERE doc_id = ? AND ord BETWEEN ? AND ? ORDER BY ord',
  );
  const content = db.prepare('SELECT content FROM documents WHERE id = ?');
  const markRead = db.prepare(`
    INSERT INTO prep_documents (doc_id, content_hash, read_at) SELECT id, ?, ? FROM documents WHERE id = ?
    ON CONFLICT (doc_id) DO UPDATE SET content_hash = excluded.content_hash, read_at = excluded.read_at`);
  const forget = db.prepare(
    'DELETE FROM prep_documents WHERE doc_id IN (SELECT id FROM documents WHERE site_id = ?)',
  );
  const holding = db.prepare(
    'SELECT count(*) AS n FROM documents WHERE site_id = ? AND (instr(content, ?) > 0 OR instr(title, ?) > 0)',
  );
  const later = db.prepare(
    "SELECT id FROM documents WHERE site_id = ? AND state = 'ready' AND updated_at > ?",
  );
  const texts = new Map<string, { version: string; text: string; find: (quote: string) => string | null }>();
  const version = db.prepare(
    "SELECT content_hash || ' ' || updated_at AS version FROM documents WHERE id = ?",
  );

  function passages(docId: string, from = 0, to = 1e9): (Passage & { ord: number })[] {
    const doc = one.get(docId) as { title: string; url: string | null; kind: string } | undefined;
    if (!doc) return [];
    const rows = chunks.all(docId, from, to) as { ord: number; heading: string | null; text: string }[];
    return rows
      .filter(({ heading }) => doc.kind !== 'page' || !isByVisitors(heading))
      .map((row) => ({ ...row, docId, title: doc.title, url: doc.url }));
  }

  /** The text of a document, kept for the next questions about it. Null when the document is gone. */
  function open(docId: string) {
    const row = version.get(docId) as { version: string } | undefined;
    if (!row) return null;
    let known = texts.get(docId);
    if (known?.version !== row.version) {
      const { content: text } = content.get(docId) as { content: string };
      known = { version: row.version, text, find: quoteFinder(text) };
    }
    // Used last, dropped last.
    texts.delete(docId);
    texts.set(docId, known);
    if (texts.size > MAX_OPEN_DOCUMENTS) texts.delete(texts.keys().next().value!);
    return known;
  }

  return {
    hasAny: (siteId: string): boolean => ready.get(siteId) !== undefined,

    /** How many are new or have changed since they were read, and when the latest of them did. */
    unread: (siteId: string) => ({ ...(counts.get(siteId) as { unread: number; latest: number }) }),

    /** The same, the most important ones first: what the owner added, what answers depend on, what visitors look for. */
    nextUnread({ id: siteId }: Site): { id: string; changed: boolean }[] {
      const seen = new Map(
        (visits.all(siteId) as { url: string | null; n: number }[]).map(({ url, n }) => [url, n]),
      );
      const value = ({ kind, url, title, changed, links }: Unread) => {
        if (kind !== 'page') return 100;
        const path = url && URL.canParse(url) ? new URL(url).pathname : '/';
        const depth = path.split('/').filter(Boolean).length;
        return (
          (changed ? 50 : 0) +
          3 * Math.log2(1 + links) +
          5 * Math.log2(1 + (seen.get(url) ?? 0)) +
          (USEFUL.test(`${path} ${title}`) ? 8 : 0) -
          (PASSING.test(`${path} ${title}`) ? 8 : 0) -
          2 * depth
        );
      };
      return (unread.all(siteId) as unknown as Unread[])
        .map((doc) => ({ id: doc.id, changed: doc.changed === 1, value: value(doc) }))
        .sort((a, b) => b.value - a.value);
    },

    /** What to store with `markRead` once the segments have been read. Null when the document is gone. */
    read(docId: string) {
      const doc = one.get(docId) as { title: string; hash: string; updatedAt: number } | undefined;
      if (!doc) return null;
      const segments: Segment[] = [];
      for (const passage of passages(docId)) {
        const tokens = estimateTokens(`${passage.heading ?? ''} ${passage.text}`);
        const last = segments.at(-1);
        if (last && last.tokens + tokens <= SEGMENT_TOKENS) {
          last.passages.push(passage);
          last.tokens += tokens;
          last.place.to = passage.ord;
        } else {
          const place = { doc: docId, from: passage.ord, to: passage.ord };
          segments.push({ place, passages: [passage], tokens });
        }
      }
      return { ...doc, at: Date.now(), segments: segments.slice(0, MAX_SEGMENTS) };
    },

    markRead: (docId: string, hash: string, at: number): void => void markRead.run(hash, at, docId),
    /** The next run reads everything again. */
    forgetReading: (siteId: string): void => void forget.run(siteId),

    passagesAt: ({ doc, from, to }: Place): Passage[] => passages(doc, from, to),

    /** The quote as it stands in the document, or null. */
    quote: (docId: string, quote: string): string | null => open(docId)?.find(quote) ?? null,

    /** The first row of the table that a quoted row belongs to. */
    tableHead(docId: string, quote: string): string | null {
      const text = open(docId)?.text ?? '';
      const at = text.indexOf(quote);
      if (at < 0) return null;
      const lines = text.slice(0, at + quote.length).split('\n');
      const isRow = (line: string | undefined) => line !== undefined && /^\s*\|| \| /.test(line);
      let first = lines.length - 1;
      if (!isRow(lines[first])) return null;
      while (isRow(lines[first - 1])) first--;
      const head = lines[first]!.trim();
      return quote.includes(head) ? null : head;
    },

    /** Documents that are new or were changed after a point in time. */
    changedSince: (siteId: string, time: number): Set<string> =>
      new Set((later.all(siteId, time) as { id: string }[]).map(({ id }) => id)),

    /** Whether it was added by the owner, and not read from a page that visitors may write on. */
    isOwners(docId: string | null): boolean {
      const doc = docId === null ? undefined : (one.get(docId) as { kind: string } | undefined);
      return doc !== undefined && doc.kind !== 'page';
    },

    /** In how many documents a text stands. */
    countWith: (siteId: string, text: string): number => (holding.get(siteId, text, text) as { n: number }).n,
  };
}

export type Documents = ReturnType<typeof createDocuments>;
