import { closeAll } from '../close.ts';
import {
  type Config,
  type DocumentInput,
  type Guard,
  HttpError,
  type Knowledge,
  type Llm,
  type Logger,
  type SiteStore,
} from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { safeFetch } from '../security/ssrf.ts';
import { type Browser, createBrowser } from './browser/index.ts';
import { createCrawler } from './crawler.ts';
import { kindOf, nameOf, readFile, refusal } from './decode.ts';
import { createDocuments } from './documents.ts';
import { createEmbeddings } from './embeddings.ts';
import { createFaqs } from './faq.ts';
import { createFetcher, type Fetch } from './fetcher.ts';
import { createLearner } from './learn.ts';
import { createPages } from './pages.ts';
import { createPictureReader } from './pictures.ts';
import { createSearch } from './search.ts';
import { createSuggester } from './suggest.ts';

/** Pause between two requests to one host. */
const DELAY_MS = 200;

export function createKnowledge(deps: {
  db: Db;
  config: Pick<Config, 'allowPrivateNetwork' | 'version' | 'chromePath' | 'chromeSandbox'>;
  log: Logger;
  llm: Llm;
  sites: Pick<SiteStore, 'get' | 'isOriginAllowed' | 'isOriginReadable'>;
  guard: Pick<Guard, 'reserveTokens'>;
  /** For tests. */
  fetch?: Fetch;
  browser?: Browser;
  delayMs?: number;
  retryMs?: number;
  retryWriteMs?: number;
  timeoutMs?: number;
}): Knowledge {
  const { db, config, log, llm, sites, guard, fetch = safeFetch, delayMs = DELAY_MS } = deps;
  const { timeoutMs, retryWriteMs } = deps;
  const documents = createDocuments(db);
  const embeddings = createEmbeddings({ db, llm, log });
  const faqs = createFaqs(db);
  const { search, invalidate } = createSearch({ db, embeddings, faqs });
  const suggester = createSuggester({ db, llm, log, sites, guard });
  const browser = deps.browser ?? createBrowser({ config, log, fetch });
  const fetcher = createFetcher({ fetch, sites, config, browser, delayMs, timeoutMs });
  const pages = createPages({
    db,
    documents,
    fetcher,
    upsert: store,
    remove: (siteId, docId) => remove(siteId, docId, false),
  });
  const crawler = createCrawler({ db, log, fetcher, pages, retryWriteMs });
  const learner = createLearner({ db, log, fetcher, pages });
  const pictures = createPictureReader({
    documents,
    llm,
    guard,
    log,
    save: (siteId, input, id) => store(siteId, input, { id, generate: true }),
    retryMs: deps.retryMs,
    retryWriteMs,
  });

  /**
   * `generate` marks work that the owner started, and lets a model write the suggested questions. Pages learned from
   * visits go without: visitors decide how many there are, and must not use up the owner's tokens for preparing.
   */
  async function store(siteId: string, input: DocumentInput, opts: { id?: string; generate: boolean }) {
    const { id, changed, removedChunks } = await documents.save(siteId, input, opts.id);
    if (changed) {
      embeddings.forget(siteId, removedChunks);
      invalidate();
      if (opts.generate) {
        if (input.url) documents.welcome(siteId, input.url);
        suggester.add(id);
      }
      await embeddings.embedDocument(id);
    }
    return { id, changed };
  }

  const upsert: Knowledge['upsert'] = async (siteId, input, opts) => {
    const saved = await store(siteId, input, { id: opts?.id, generate: true });
    // These words count, not what a model is still reading for the same document.
    pictures.cancel(saved.id);
    return saved;
  };

  const ingestFile: Knowledge['ingestFile'] = async (siteId, filename, data) => {
    const { title, parts, problem } = await readFile(filename, data);
    const file = { title, fileName: nameOf(filename).name };
    const text = parts.filter((part) => typeof part === 'string').join('\n\n');
    const hasPictures = parts.some((part) => typeof part === 'number');
    if (!hasPictures) return upsert(siteId, { kind: 'file', ...file, content: text, problem });

    const site = sites.get(siteId);
    if (!site) throw new HttpError(404, 'unknown_site', 'This site does not exist');
    const blocked = pictures.blocked(site, data.length);
    if (blocked && (!text || blocked === 'queue_full')) throw refusal(blocked);
    if (blocked) {
      const missing = blocked === 'no_vision' ? 'scans_skipped' : blocked;
      return upsert(siteId, { kind: 'file', ...file, content: text, problem: missing });
    }
    const { id, removedChunks } = documents.startReading(siteId, file);
    embeddings.forget(siteId, removedChunks);
    invalidate();
    pictures.cancel(id);
    pictures.add({ site, docId: id, file, kind: kindOf(filename)!, data, parts, problem });
    return { id, changed: true };
  };

  function remove(siteId: string, docId: string, forget: boolean): void {
    pictures.cancel(docId);
    const removedChunks = documents.remove(siteId, docId, forget);
    if (!removedChunks) return;
    embeddings.forget(siteId, removedChunks);
    invalidate();
  }

  // Documents added while the embedding service was down, or before a restart.
  void embeddings.reembed();

  return {
    search,
    matchFaq: faqs.match,
    getPage: (siteId, url) => documents.page(siteId, pages.keyOf(siteId, url)),
    upsert,
    ingestFile,
    remove: (siteId, docId) => remove(siteId, docId, true),
    bumpVersion: documents.bump,
    setUrl(siteId, docId, url) {
      if (documents.setUrl(siteId, docId, url)) invalidate();
    },
    startCrawl: crawler.start,
    cancelCrawl: crawler.cancel,
    jobs: crawler.jobs,
    noteVisit: learner.noteVisit,
    outsideLinks(siteId) {
      const site = sites.get(siteId);
      return site ? pages.outsideLinks(site) : [];
    },
    browser: browser.state,
    reembed: embeddings.reembed,
    async close() {
      embeddings.close();
      suggester.close();
      await closeAll(log, { crawler, learner, browser, pictures });
    },
  };
}
