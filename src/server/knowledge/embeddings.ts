import type { Llm, Logger } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { withDeadline } from './deadline.ts';
import { VectorIndex } from './vectors.ts';

const KV_KEY = 'embedding_model';
const BATCH = 32;
const RETRY_MS = 5 * 60_000;
/** A visitor does not wait longer for the vector half of the search. */
const QUERY_TIMEOUT = 1500;
const BATCH_TIMEOUT = 60_000;
const MAX_CACHED_QUERIES = 500;

interface Pending {
  id: number;
  title: string;
  heading: string | null;
  text: string;
}

/**
 * Vectors for chunks and questions. Everything here is optional: without an embedding model, or while it fails,
 * documents are found by their words alone.
 */
export function createEmbeddings(deps: { db: Db; llm: Llm; log: Logger; retryMs?: number }) {
  const { db, llm, log, retryMs = RETRY_MS } = deps;
  const indexes = new Map<string, VectorIndex>();
  const queries = new Map<string, Float32Array>();
  let queue: Promise<void> = Promise.resolve();
  let retry: NodeJS.Timeout | undefined;
  const closing = new AbortController();
  const { signal } = closing;

  const pending = db.prepare(`
    SELECT c.id, d.title, c.heading, c.text FROM chunks c JOIN documents d ON d.id = c.doc_id
    WHERE c.embedding IS NULL AND c.id > ? AND (?2 IS NULL OR c.doc_id = ?2) ORDER BY c.id LIMIT ${BATCH}`);
  // The text guards against a chunk id that was reused while the request was under way.
  const store = db.prepare('UPDATE chunks SET embedding = ? WHERE id = ? AND text = ? RETURNING site_id');

  /** Identifies the model that made the stored vectors. Null without a model. */
  function currentModel(): string | null {
    const { embedding } = llm.describe();
    return embedding.enabled ? `${embedding.baseUrl}|${embedding.model}` : null;
  }
  function storedModel(): string | null {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(KV_KEY) as { value: string } | undefined;
    return row?.value ?? null;
  }

  /** Vectors of different models are not comparable: a new model starts from nothing. */
  function adoptModel(model: string): void {
    if (storedModel() === model) return;
    tx(db, () => {
      db.exec('UPDATE chunks SET embedding = NULL WHERE embedding IS NOT NULL');
      db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
        KV_KEY,
        model,
      );
    });
    indexes.clear();
    queries.clear();
  }

  async function embedMissing(docId: string | null): Promise<void> {
    const model = currentModel();
    if (!model || signal.aborted) return;
    adoptModel(model);
    let last = 0;
    for (;;) {
      const rows = pending.all(last, docId) as unknown as Pending[];
      if (rows.length === 0) return;
      last = rows.at(-1)!.id;
      const vectors = await embedBatch(rows.map(passageText));
      if (signal.aborted || !vectors || currentModel() !== model) return;
      tx(db, () => {
        rows.forEach(({ id, text }, i) => {
          const vector = vectors[i];
          if (!vector) return;
          const blob = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
          const row = store.get(blob, id, text) as { site_id: string } | undefined;
          if (row) indexes.get(row.site_id)?.set(id, vector);
        });
      });
    }
  }

  const request = (texts: string[]) => withDeadline(llm.embed(texts), BATCH_TIMEOUT, signal);

  /** One text that the model rejects, for example because it is too long, must not keep the others from their vectors. */
  async function embedBatch(texts: string[]): Promise<(Float32Array | undefined)[] | null> {
    try {
      return await request(texts);
    } catch {
      const vectors: (Float32Array | undefined)[] = [];
      for (const text of texts) {
        try {
          vectors.push((await request([text]))?.[0]);
        } catch (err) {
          // Fails as well when the service is down. Then everything waits for the next attempt.
          await request(['test']);
          log.warn('the embedding model rejects a passage, it is searched by words', { error: String(err) });
          vectors.push(undefined);
        }
      }
      return vectors;
    }
  }

  function tryLater(err: unknown): void {
    if (signal.aborted) return;
    log.warn('embedding failed, these documents are searched by words until the next attempt', {
      error: String(err),
    });
    if (retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      void reembed();
    }, retryMs);
    retry.unref();
  }

  function reembed(): Promise<void> {
    queue = queue.then(() => embedMissing(null)).catch(tryLater);
    return queue;
  }

  function indexOf(siteId: string, dims: number): VectorIndex {
    let index = indexes.get(siteId);
    if (index?.dims === dims) return index;
    const rows = db
      .prepare('SELECT id, embedding FROM chunks WHERE site_id = ? AND length(embedding) = ?')
      .all(siteId, dims * 4) as { id: number; embedding: Uint8Array }[];
    index = new VectorIndex(dims, rows.length + 64);
    for (const { id, embedding } of rows) {
      // Copied because a blob may start at an address that Float32Array does not accept.
      index.set(id, new Float32Array(embedding.slice().buffer));
    }
    indexes.set(siteId, index);
    return index;
  }

  async function queryVector(text: string, model: string): Promise<Float32Array | null> {
    const key = `${model}\n${text}`;
    const known = queries.get(key);
    if (known) return known;
    // The failure itself is logged by the llm module.
    const vectors = await withDeadline(llm.embed([text]), QUERY_TIMEOUT, signal).catch(() => null);
    const vector = vectors?.[0];
    if (!vector) return null;
    if (queries.size >= MAX_CACHED_QUERIES) queries.delete(queries.keys().next().value!);
    queries.set(key, vector);
    return vector;
  }

  return {
    /** Never rejects. */
    embedDocument: (docId: string) => embedMissing(docId).catch(tryLater),
    reembed,

    forget(siteId: string, chunkIds: number[]): void {
      const index = indexes.get(siteId);
      if (index) for (const id of chunkIds) index.delete(id);
    },

    /** Null when the search has to do without vectors. */
    async lookup(siteId: string, text: string) {
      const model = currentModel();
      if (!model || storedModel() !== model) return null;
      const query = await queryVector(text, model);
      if (!query || currentModel() !== model) return null;
      return { query, index: indexOf(siteId, query.length) };
    },

    /** Requests under way are abandoned: what they return is no longer written. */
    close(): void {
      closing.abort();
      clearTimeout(retry);
    },
  };
}

function passageText({ title, heading, text }: Pending): string {
  return [title, heading, text].filter(Boolean).join('\n');
}

export type Embeddings = ReturnType<typeof createEmbeddings>;
