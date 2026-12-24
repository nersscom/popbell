import type { Source } from '../../shared/api.ts';
import type { Translation } from '../../shared/languages.ts';
import type { Site } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { markNames } from '../knowledge/faq.ts';
import { sha256Hex } from '../security/crypto.ts';

export interface CachedAnswer {
  text: string;
  sources: Source[];
  followups: string[];
  /** From an extension: the same for the team. */
  translation?: Translation;
}

export interface CacheKey {
  site: Site;
  model: string;
  question: string;
  /** Everything that says in which language and by which rules it is written. */
  lang: string;
  /** The model is told the date, so an answer lasts for one day. */
  today: string;
  /** Set when the answer leans on the page the visitor is on. */
  docId: string | null;
}

const DAY_MS = 86_400_000;
const MAX_ROWS = 2000;

/**
 * Finished model answers to questions that mean the same on every page. An answer that leans on the visitor's page
 * is kept for that page only.
 */
export function createAnswerCache(db: Db) {
  /** Everything that shapes an answer is part of the key, so a change of any of it is a miss. */
  const hash = ({ site, model, question, lang, today, docId }: CacheKey) => {
    const { behavior, limits } = site.settings;
    const shape = [site.id, site.kbVersion, site.name, model, behavior.instructions, limits.maxAnswerTokens];
    return sha256Hex(JSON.stringify([...shape, normalise(question), lang, today, docId]));
  };

  return {
    /** Prefers an answer made for this page over a general one, unless only the page can tell what is meant. */
    find(key: CacheKey, pageOnly: boolean): CachedAnswer | null {
      for (const docId of pageOnly ? [key.docId] : new Set([key.docId, null])) {
        const row = db
          .prepare('SELECT payload FROM answer_cache WHERE key = ?')
          .get(hash({ ...key, docId })) as { payload: string } | undefined;
        if (row) return JSON.parse(row.payload) as CachedAnswer;
      }
      return null;
    },

    save(key: CacheKey, answer: CachedAnswer): void {
      const { site } = key;
      tx(db, () => {
        db.prepare('DELETE FROM answer_cache WHERE site_id = ? AND (kb_version < ? OR created_at < ?)').run(
          site.id,
          site.kbVersion,
          Date.now() - DAY_MS,
        );
        db.prepare(
          `INSERT OR REPLACE INTO answer_cache (key, site_id, kb_version, payload, created_at)
           SELECT ?, id, ?, ?, ? FROM sites WHERE id = ? AND kb_version = ?`,
        ).run(
          hash(key),
          site.kbVersion,
          JSON.stringify(answer),
          Date.now(),
          site.id,
          // The knowledge changed while the model was writing: this answer is already out of date.
          site.kbVersion,
        );
        db.prepare(
          `DELETE FROM answer_cache WHERE site_id = ? AND key NOT IN
             (SELECT key FROM answer_cache WHERE site_id = ? ORDER BY created_at DESC LIMIT ?)`,
        ).run(site.id, site.id, MAX_ROWS);
      });
    },
  };
}

/** Deliberately strict: "能退款吗" and "怎么退款" need different answers. */
function normalise(question: string): string {
  return markNames(question)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/(?<![\s?？!！.。~～])[\s?？!！.。~～]+$/, '')
    .trim();
}
