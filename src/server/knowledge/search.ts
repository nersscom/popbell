import type { Hit } from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { ftsWord, siteWord } from './documents.ts';
import type { Embeddings } from './embeddings.ts';
import type { Faqs } from './faq.ts';
import { amountsIn, askedIn, coverage, type Frequencies, parseQuery, presence, type Unit } from './query.ts';
import { tokenize } from './tokenize.ts';
import { normalizeUrl } from './url.ts';

const CANDIDATES = 60;
const MAX_PER_DOCUMENT = 3;
const MAX_LIMIT = 30;
/** Index entries one search may visit. Keeps the time flat however large the knowledge base grows. */
const POSTINGS = 6000;
const MIN_TOKENS = 3;
const MAX_TOKENS = 32;
const MIN_SCORE = 0.08;
/** Constant of reciprocal rank fusion. */
const RRF = 60;
const SAME_PAGE = 0.12;
const SAME_SECTION = 0.03;
/** For a passage that covers what the ones before it leave open, times the share of the question that this is. */
const ADDS = 0.6;

interface Candidate {
  chunkId: number;
  docId: string;
  title: string;
  url: string | null;
  urlKey: string | null;
  heading: string | null;
  text: string;
  /** Tokenised. */
  titleWords: string;
  headingWords: string;
  /** Tokenised text. */
  body: string;
}

export function createSearch(deps: { db: Db; embeddings: Embeddings; faqs: Faqs }) {
  const { db, embeddings, faqs } = deps;
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.chunk_words USING fts5vocab('main', 'chunks_fts', 'row')");

  // The index may hold words of passages that are only just being stored or deleted.
  const byWords = db.prepare(`
    SELECT rowid AS id FROM chunks_fts WHERE chunks_fts MATCH ? AND EXISTS (SELECT 1 FROM chunks WHERE id = chunks_fts.rowid)
    ORDER BY bm25(chunks_fts, 3.0, 2.0, 1.0) LIMIT ${CANDIDATES}`);
  // CROSS JOIN fixes the order: by itself SQLite reads all chunks of the site first, which takes 100 ms for 10,000.
  const load = db.prepare(`
    SELECT c.id AS chunkId, c.doc_id AS docId, c.heading, c.text, d.title, d.url, d.url_key AS urlKey,
      f.title AS titleWords, f.heading AS headingWords, f.body
    FROM json_each(?1) j CROSS JOIN chunks c ON c.id = j.value CROSS JOIN documents d ON d.id = c.doc_id
      CROSS JOIN chunks_fts f ON f.rowid = c.id
    WHERE c.site_id = ?2`);
  const pageChunks = db.prepare(`
    SELECT c.id FROM documents d JOIN chunks c ON c.doc_id = d.id
    WHERE d.site_id = ? AND d.url_key = ? ORDER BY c.ord LIMIT 200`);
  const frequency = db.prepare('SELECT doc FROM temp.chunk_words WHERE term = ?');
  const starting = db.prepare(
    'SELECT term FROM temp.chunk_words WHERE term >= ?1 AND term < ?1 || char(0x10ffff) ORDER BY doc DESC LIMIT 6',
  );
  const count = db.prepare('SELECT count(*) AS n FROM chunks');

  let known = new Map<string, number>();
  let total: number | null = null;
  const frequencies: Frequencies = {
    get total() {
      total ??= (count.get() as { n: number }).n;
      return total;
    },
    of(token) {
      const term = ftsWord(token);
      let df = known.get(term);
      if (df === undefined) {
        df = (frequency.get(term) as { doc: number } | undefined)?.doc ?? 0;
        if (known.size > 20_000) known = new Map();
        known.set(term, df);
      }
      return df;
    },
  };

  /** Rare words first, until enough passages are covered: common words cost the most and say the least. */
  function matchExpression(siteId: string, tokens: string[]): string | null {
    const terms = [...new Set(tokens)]
      .map((token) => ({ term: ftsWord(token), df: frequencies.of(token) }))
      .filter(({ term, df }) => df > 0 && /[\p{L}\p{N}]/u.test(term))
      .sort((a, b) => a.df - b.df);
    const chosen: string[] = [];
    let postings = 0;
    for (const { term, df } of terms) {
      if (chosen.length >= MAX_TOKENS || (chosen.length >= MIN_TOKENS && postings + df > POSTINGS)) break;
      postings += df;
      // Only letters and digits are left, and the quotes keep AND, OR, NOT and NEAR from being operators.
      chosen.push(`"${term}"`);
    }
    return chosen.length > 0 ? `title:"${siteWord(siteId)}" AND (${chosen.join(' OR ')})` : null;
  }

  return {
    /** Call after documents changed. */
    invalidate(): void {
      known.clear();
      total = null;
    },

    async search(siteId: string, input: { text: string; pageUrl?: string; limit?: number }): Promise<Hit[]> {
      const limit = Math.min(Math.max(input.limit ?? 8, 1), MAX_LIMIT);
      const pageKey = input.pageUrl ? normalizeUrl(input.pageUrl) : '';
      if (!input.text.trim()) return [];
      const vectors = await embeddings.lookup(siteId, input.text.trim().slice(0, 1000));

      const { units, tokens } = parseQuery(input.text, frequencies);
      // One character, as in 能退吗, stands for the words that begin with it: 退款, 退货.
      const single = units.flatMap(({ own }) => (own?.cjk && own.tokens[0]?.length === 1 ? own.tokens : []));
      for (const char of single) {
        for (const { term } of starting.all(char) as { term: string }[]) tokens.push(term);
      }
      const match = matchExpression(siteId, tokens);
      const words = match ? (byWords.all(match) as { id: number }[]).map((row) => row.id) : [];
      const near = vectors?.index.search(vectors.query, CANDIDATES) ?? { hits: [], mean: 0 };
      const onPage = pageKey
        ? (pageChunks.all(siteId, pageKey) as { id: number }[]).map((row) => row.id)
        : [];

      const wordRank = new Map(words.map((id, i) => [id, i + 1]));
      const nearRank = new Map(near.hits.map(({ id }, i) => [id, i + 1]));
      const ids = [...new Set([...words, ...nearRank.keys(), ...onPage])];
      const rows = load.all(JSON.stringify(ids), siteId) as unknown as Candidate[];

      const best = 1 / (RRF + 1);
      const rated = rows.map((row) => {
        const path = row.headingWords.split(' ');
        const title = new Set([...row.titleWords.split(' '), ...path]);
        // Like the title, the first heading stands above the whole page.
        const [, ...below] = row.heading?.split(' › ') ?? [];
        const own = below.join(' ') || (row.heading ?? '');
        const heading = [...(below.length > 0 ? tokenize(own) : path), ...askedIn(own)];
        const body = new Set(row.body.split(' '));
        const all = new Set([...heading, ...body, ...amountsIn(row.text)]);
        const covered = topical(coverage(units, all, title), coverage(units, new Set(heading), title));
        const similarity = vectors ? vectors.index.similarity(row.chunkId, vectors.query) : null;
        const strength =
          similarity === null ? lexical(covered) : blend(lexical(covered), semantic(similarity, near.mean));
        const rankOf = (ranks: Map<number, number>) =>
          ranks.has(row.chunkId) ? 1 / (RRF + ranks.get(row.chunkId)!) : 0;
        const fused = (rankOf(wordRank) + rankOf(nearRank)) / (vectors ? 2 * best : best);
        const isPage = pageKey !== '' && row.urlKey === pageKey;
        const boost = isPage
          ? SAME_PAGE
          : row.urlKey && pageKey && sameSection(row.urlKey, pageKey)
            ? SAME_SECTION
            : 0;
        const hit: Hit = {
          chunkId: row.chunkId,
          docId: row.docId,
          title: row.title,
          url: row.url,
          heading: row.heading,
          text: row.text,
          score: Math.min(1, strength),
          onPage: isPage,
        };
        return {
          hit,
          strength,
          extra: 0.3 * fused,
          boost,
          key: body,
          covers: coversOf(units, all, title),
        };
      });
      // Of a question in several parts every passage covers little. What is added must not outweigh that.
      const top = Math.max(0, ...rated.map(({ strength }) => strength));
      const ranked: Ranked[] = rated.map(({ strength, extra, boost, ...row }) => ({
        ...row,
        order: strength > 0 ? strength + Math.min(1, 2 * top) * extra : 0,
        boost: Math.min(1, 2 * top) * boost,
      }));
      for (const faq of faqs.search(siteId, units)) {
        const score = Math.min(1, lexical(topical(faq.coverage, faq.inQuestion)));
        const covers = coversOf(units, faq.tokens);
        ranked.push({ hit: { ...faq.hit, score }, order: score * 1.3, boost: 0, key: faq.tokens, covers });
      }
      return select(ranked, limit);
    },
  };
}

/** Above 1 when the headings repeat the question. A word there says what the passage is about, one in the text may be chance. */
function topical(covered: number, inHeading: number): number {
  return covered + 0.4 * inHeading;
}

/** A passage that covers half of the question is usually about something else that shares a word. */
function lexical(covered: number): number {
  return covered ** 1.2;
}

/**
 * Similarities mean different things for each embedding model: unrelated texts score 0.1 with one and 0.5 with
 * another. The average over the whole site shows where "unrelated" lies for this question.
 */
function semantic(similarity: number, mean: number): number {
  const base = Math.max(mean, 0.05);
  return Math.min(1, Math.max(0, (similarity - base) / (0.75 * (1 - base))));
}

function blend(words: number, meaning: number): number {
  return 0.8 * Math.max(words, meaning) + 0.2 * Math.min(words, meaning);
}

/** Both below the same first folder, "/docs/…". */
function sameSection(a: string, b: string): boolean {
  const section = (key: string) => /^(https:\/\/[^/]+\/[^/?]+)\//.exec(`${key}/`)?.[1];
  const [left, right] = [section(a), section(b)];
  return left !== undefined && left === right;
}

interface Ranked {
  hit: Hit;
  order: number;
  /** For the visitor's page and those near it. */
  boost: number;
  key: Set<string>;
  /** Of each word of the question, the share of the whole question that this passage covers with it. */
  covers: number[];
}

function coversOf(units: Unit[], tokens: Set<string>, title?: Set<string>): number[] {
  const total = units.reduce((sum, { weight }) => sum + weight, 0) || 1;
  return units.map((unit) => (unit.weight * presence(unit, tokens, title)) / total);
}

/**
 * The best passage first, then each time the one that is good and adds most. "Two roasters plus shipping" needs the
 * price list as well as the shipping costs, and by themselves all six best passages would be about shipping.
 */
function select(ranked: Ranked[], limit: number): Hit[] {
  const left = ranked.filter(({ hit }) => hit.score >= MIN_SCORE);
  const covered: number[] = [];

  const out: { hit: Hit; key: Set<string> }[] = [];
  const perDocument = new Map<string, number>();
  while (out.length < limit && left.length > 0) {
    const values = left.map(({ hit, order, boost, covers }) => {
      const added = covers.reduce((sum, share, i) => sum + Math.max(0, share - (covered[i] ?? 0)), 0);
      // The page counts less with every passage of it, or it takes all the places from the one with the answer.
      const near = order > 0 ? boost / (1 + (perDocument.get(hit.docId) ?? 0)) : 0;
      return order + near + (out.length > 0 ? ADDS * added : 0);
    });
    const [{ hit, key, covers }] = left.splice(values.indexOf(Math.max(...values)), 1) as [Ranked];
    if ((perDocument.get(hit.docId) ?? 0) >= MAX_PER_DOCUMENT) continue;
    if (out.some((other) => nearlySame(other.key, key))) continue;
    perDocument.set(hit.docId, (perDocument.get(hit.docId) ?? 0) + 1);
    covers.forEach((share, i) => {
      covered[i] = Math.max(covered[i] ?? 0, share);
    });
    out.push({ hit, key });
  }
  return out.map(({ hit }) => hit);
}

/** Blocks that repeat on many pages, such as a delivery notice. */
function nearlySame(a: Set<string>, b: Set<string>): boolean {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  if (small.size < large.size * 0.8) return false;
  let shared = 0;
  for (const token of small) if (large.has(token)) shared++;
  return shared / (a.size + b.size - shared) > 0.85;
}
