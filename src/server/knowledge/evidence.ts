import type { Evidence } from '../../shared/api.ts';
import type { Db } from '../db/index.ts';
import { quoteFinder } from './quote.ts';

/**
 * Whether the passages behind an answer still stand in their documents. Called for all answers whenever the knowledge
 * base changes, so a document is read again only when it has changed itself.
 */
export function createEvidenceCheck(db: Db) {
  const version = db.prepare(
    "SELECT content_hash || ' ' || updated_at AS version FROM documents WHERE id = ? AND site_id = ?",
  );
  const text = db.prepare('SELECT content FROM documents WHERE id = ?');
  const known = new Map<string, { version: string; quotes: Map<string, boolean> }>();

  function standsIn(docId: string, siteId: string, quotes: string[]): boolean {
    const row = version.get(docId, siteId) as { version: string } | undefined;
    if (!row) {
      known.delete(docId);
      return false;
    }
    let doc = known.get(docId);
    if (doc?.version !== row.version) {
      doc = { version: row.version, quotes: new Map() };
      known.set(docId, doc);
    }
    const { quotes: checked } = doc;
    const unknown = quotes.filter((quote) => !checked.has(quote));
    if (unknown.length > 0) {
      const find = quoteFinder((text.get(docId) as { content: string }).content);
      for (const quote of unknown) checked.set(quote, find(quote) !== null);
    }
    return quotes.every((quote) => checked.get(quote));
  }

  return function holds(siteId: string, evidence: Evidence[]): boolean {
    const quotes = new Map<string | null, string[]>();
    for (const { docId, quote } of evidence) quotes.set(docId, [...(quotes.get(docId) ?? []), quote]);
    return (
      quotes.size > 0 &&
      [...quotes].every(([docId, parts]) => docId !== null && standsIn(docId, siteId, parts))
    );
  };
}
