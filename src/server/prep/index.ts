import type { PrepRun, PrepStatus } from '../../shared/api.ts';
import { HttpError, type Prep, type Services, type Site } from '../contracts.ts';
import { tx } from '../db/index.ts';
import { noteEvent } from '../events.ts';
import { createEvidenceCheck } from '../knowledge/evidence.ts';
import { LlmError } from '../llm/http.ts';
import { utcDay } from '../usage.ts';
import { createAnswers } from './answers.ts';
import { createAsk, OutOfTokens } from './ask.ts';
import { createComparison } from './compare.ts';
import { createDecisions } from './decisions.ts';
import { createDocuments } from './documents.ts';
import { createItems } from './items.ts';
import { createMeanings } from './meaning.ts';
import { createPlaces } from './places.ts';
import { createReview } from './review.ts';
import { createWork, PrepError, type RunContext } from './run.ts';
import { createRuns, type StoredRun } from './runs.ts';
import { createSuggestions } from './suggestions.ts';

const TICK_MS = 15_000;
/** For each website. Bounds what it can cost, and what its owner has to look through. */
const MAX_QUESTIONS = 600;
/** People change several pages in a row. */
const QUIET_MS = 5 * 60_000;
const RETRY_MS = 60 * 60_000;
/** About one call. With less left, a run would stop before it has done anything. */
const TOKENS_TO_START = 30_000;

const SHUTDOWN = 'shutdown';

type StartOptions = Parameters<Prep['start']>[1];

interface Active {
  run: PrepRun;
  controller: AbortController;
}

/** Prepares the knowledge base: questions and checked answers from the documents. */
export function createPrep(
  deps: Pick<Services, 'db' | 'log' | 'sites' | 'guard' | 'usage' | 'knowledge' | 'llm'>,
  options: {
    tickMs?: number;
    quietMs?: number;
    retryMs?: number;
    pauses?: number[];
    maxQuestions?: number;
  } = {},
): Prep {
  const { db, log, sites, guard, usage, knowledge, llm } = deps;
  const { tickMs = TICK_MS, quietMs = QUIET_MS, retryMs = RETRY_MS, maxQuestions = MAX_QUESTIONS } = options;
  const meanings = createMeanings();
  const documents = createDocuments(db);
  const items = createItems(db, meanings);
  const runs = createRuns(db);
  const ask = createAsk({ llm, guard, log, pauses: options.pauses });
  const review = createReview({ ask, documents });
  const compare = createComparison({ ask, items, review, knowledge });
  const answer = createAnswers({ ask, review, documents, meanings, faqs: items.faqs, knowledge });
  const places = createPlaces({ db, ask, knowledge });
  const work = createWork({
    db,
    knowledge,
    ask,
    documents,
    items,
    meanings,
    answer,
    compare,
    places,
    maxQuestions,
  });
  const langOf = (siteId: string) => runs.latest(siteId)?.lang;
  const decisions = createDecisions({ log, sites, knowledge, items, meanings, ask, hasModel, langOf });
  const evidenceHolds = createEvidenceCheck(db);
  const suggestOnPages = createSuggestions(db, items);

  const active = new Map<string, Active>();
  const tasks = new Set<Promise<void>>();
  /** The day and the budget with which a run ran out of tokens: more of the same would not get it any further. */
  const exhausted = new Map<string, string>();
  /** The state of the documents, since when it has been like that, and whether it was looked at. */
  const seen = new Map<string, { version: number; since: number; isDone: boolean }>();
  /** The version of the knowledge base whose FAQ entries were compared with the list. */
  const caughtUp = new Map<string, number>();
  /** Accepted origins that could not be read at once because another crawl was running. */
  const toCrawl = new Map<string, Set<string>>();
  let isClosing = false;

  // ------------------------------------------------------------- running

  function hasModel(): boolean {
    const { provider, model, hasApiKey } = llm.describe().prep;
    // Local OpenAI-compatible servers need no key.
    return provider !== 'none' && model !== '' && (provider === 'openai' || hasApiKey);
  }

  const hasTokens = (site: Site): boolean =>
    usage.today(site.id).prepTokens + TOKENS_TO_START <= site.settings.limits.dailyPrepTokens;
  const isCrawling = (site: Site) => knowledge.jobs(site.id).some(({ status }) => status === 'running');
  const allowance = (site: Site) => `${utcDay()} ${site.settings.limits.dailyPrepTokens}`;

  /** Starts a run, or goes on with one that was interrupted. */
  function launch(siteId: string, run: StoredRun, everything = false): PrepRun {
    Object.assign(run, {
      status: 'running',
      stage: 'reading',
      documents: { done: 0, total: 0 },
      questions: { done: 0, total: 0 },
      error: null,
      finishedAt: null,
    } satisfies Partial<PrepRun>);
    // First, because it can fail: a run that never began must not count as one that is going on.
    runs.save(run);
    const controller = new AbortController();
    const me = { run, controller };
    active.set(siteId, me);
    const context: RunContext = {
      // Read each time, because the owner can change the settings while it runs.
      get site() {
        const site = sites.get(siteId);
        if (!site) throw new PrepError('The website was deleted');
        return site;
      },
      signal: controller.signal,
      lang: run.lang,
      run,
      isThorough: everything || !runs.hasFinishedOnce(siteId),
      save: () => active.get(siteId) === me && runs.save(run),
      spent: (tokens) => {
        run.tokens += tokens;
      },
    };
    const task = work(context)
      .then(
        () => active.get(siteId) === me && finish(siteId, me, 'done'),
        (err) => fail(siteId, me, err),
      )
      // It still says "running" in the database, so the next tick goes on with it.
      .catch((err) => log.error('the end of a run could not be saved', { site: siteId, error: String(err) }))
      .then(() => void tasks.delete(task));
    tasks.add(task);
    return run;
  }

  function finish(siteId: string, me: Active, status: PrepRun['status'], error: string | null = null): void {
    active.delete(siteId);
    const { run } = me;
    Object.assign(run, { status, error, finishedAt: status === 'paused' ? null : Date.now() });
    if (status === 'done') run.stage = 'finished';
    tx(db, () => {
      runs.save(run);
      if (status === 'paused') noteEvent(db, 'prep.paused', { siteId, ref: run.id });
      if (status === 'failed') noteEvent(db, 'prep.failed', { siteId, ref: run.id, error });
      if (status === 'done') {
        const { published, needsYou } = run;
        noteEvent(db, 'prep.finished', { siteId, ref: run.id, published, needsYou });
      }
    });
    suggestOnPages(siteId);
  }

  function fail(siteId: string, me: Active, err: unknown): void {
    if (active.get(siteId) !== me) {
      // Stopped by the owner. What the last calls cost is only known now.
      runs.save(me.run);
      return;
    }
    if (me.controller.signal.reason === SHUTDOWN) {
      // Stays "running" in the database, and the next start of the server goes on with it.
      runs.save(me.run);
      active.delete(siteId);
      return;
    }
    if (err instanceof OutOfTokens) {
      const site = sites.get(siteId);
      if (site) exhausted.set(siteId, allowance(site));
      finish(siteId, me, 'paused');
      return;
    }
    const isReadable = err instanceof PrepError || err instanceof LlmError || err instanceof HttpError;
    if (!isReadable) {
      log.error('preparing failed', {
        error: err instanceof Error ? (err.stack ?? err.message) : String(err),
      });
    }
    const detail = err instanceof LlmError && err.detail ? ` (${err.detail})` : '';
    finish(
      siteId,
      me,
      'failed',
      isReadable ? `${err.message}${detail}` : 'It stopped because of an internal error',
    );
  }

  function blocked(site: Site): PrepStatus['blocked'] {
    if (!hasModel()) return 'no_model';
    if (!hasTokens(site)) return 'no_tokens';
    // Without documents a run reads the website first, unless that has just failed.
    if (!documents.hasAny(site.id) && knowledge.jobs(site.id)[0]?.status === 'failed') return 'no_documents';
    return null;
  }

  function start(site: Site, { trigger, everything = false, lang }: StartOptions): PrepRun {
    if (active.has(site.id) || isClosing) {
      throw new HttpError(409, 'conflict', 'The knowledge base is being prepared already');
    }
    const reason = blocked(site);
    if (reason === 'no_model') throw new HttpError(409, 'conflict', 'No model is configured');
    if (reason === 'no_tokens')
      throw new HttpError(409, 'conflict', "Today's tokens for preparing are used up");
    if (everything) {
      tx(db, () => {
        documents.forgetReading(site.id);
        const byModel = new Set(
          items.faqs(site.id).flatMap(({ id, origin, enabled }) => (origin === 'ai' && enabled ? [id] : [])),
        );
        for (const item of items.all(site.id)) {
          if (item.step || item.status === 'ignored' || (item.faqId && !byModel.has(item.faqId))) continue;
          items.save({ ...item, step: 'answer' });
        }
      });
    }
    const last = runs.latest(site.id);
    const isUnfinished = last?.status === 'paused' || last?.status === 'running';
    const reads = lang ?? last?.lang;
    const run = isUnfinished ? { ...last, trigger, lang: reads } : runs.create(site.id, trigger, reads);
    return launch(site.id, run, everything);
  }

  function stop(siteId: string): void {
    const me = active.get(siteId);
    const run = me?.run ?? runs.latest(siteId);
    if (run?.status !== 'running' && run?.status !== 'paused') return;
    active.delete(siteId);
    me?.controller.abort();
    Object.assign(run, { status: 'cancelled', finishedAt: Date.now() });
    runs.save(run);
    suggestOnPages(siteId);
  }

  // ------------------------------------------------------------- going on by itself

  function tick(): void {
    for (const site of sites.list()) {
      try {
        if (!active.has(site.id)) lookAfter(site);
      } catch (err) {
        log.error('preparing by itself failed', { site: site.id, error: String(err) });
      }
    }
  }

  function lookAfter(site: Site): void {
    const last = runs.latest(site.id);
    if (last?.status === 'running') {
      if (hasModel()) launch(site.id, last);
      else {
        const error = 'No model is configured';
        tx(db, () => {
          runs.save({ ...last, status: 'failed', error, finishedAt: Date.now() });
          noteEvent(db, 'prep.failed', { siteId: site.id, ref: last.id, error });
        });
      }
    } else if (last?.status === 'paused') {
      if (hasModel() && hasTokens(site) && exhausted.get(site.id) !== allowance(site)) launch(site.id, last);
    } else if (!readAccepted(site) && isDue(site, last)) {
      launch(site.id, runs.create(site.id, 'auto', last?.lang));
    }
  }

  /** Whether documents have changed since the last run and have been left alone for a while. */
  function isDue(site: Site, last: PrepRun | null): boolean {
    if (!site.settings.behavior.autoPrep || !last || !runs.hasFinishedOnce(site.id)) return false;
    const now = Date.now();
    let state = seen.get(site.id);
    if (state?.version !== site.kbVersion || isCrawling(site)) {
      state = { version: site.kbVersion, since: now, isDone: false };
      seen.set(site.id, state);
    }
    if (now - state.since < quietMs || !hasModel() || !hasTokens(site)) return false;
    if (last.status === 'failed' && last.trigger === 'auto') return now - last.finishedAt! > retryMs;
    if (state.isDone) return false;
    state.isDone = true;
    const { unread, latest } = documents.unread(site.id);
    return (unread > 0 && latest > last.startedAt) || hasBrokenAnswers(site.id);
  }

  const hasBrokenAnswers = (siteId: string) =>
    items.faqs(siteId).some(({ origin, evidence }) => origin === 'ai' && !evidenceHolds(siteId, evidence));

  /** Reads an origin that the owner has accepted. Returns whether one is being read. */
  function readAccepted(site: Site): boolean {
    const waiting = toCrawl.get(site.id);
    if (!waiting?.size) return false;
    if (isCrawling(site)) return true;
    const [origin] = waiting as Set<string> & [string];
    waiting.delete(origin);
    try {
      knowledge.startCrawl(site, { startUrl: origin });
      return true;
    } catch (err) {
      log.warn('an accepted source could not be read', { origin, reason: (err as Error).message });
      return false;
    }
  }

  /** The owner may have answered some of the questions on another page. */
  function catchUp(site: Site): void {
    if (active.has(site.id) || caughtUp.get(site.id) === site.kbVersion) return;
    if (items.closeAnswered(site.id)) knowledge.bumpVersion(site.id);
    caughtUp.set(site.id, sites.get(site.id)!.kbVersion);
  }

  function status(site: Site): PrepStatus {
    catchUp(site);
    const topics = items.topics(site.id);
    const sum = (key: 'answered' | 'total') => topics.reduce((all, topic) => all + topic[key], 0);
    return {
      blocked: blocked(site),
      run: active.get(site.id)?.run ?? runs.latest(site.id),
      coverage: { answered: sum('answered'), total: sum('total') },
      topics,
      needsYou: items.countOpen(site.id),
      sources: places.suggested(site.id),
      unread: documents.unread(site.id).unread,
      tokensToday: usage.today(site.id).prepTokens,
      model: llm.describe().prep.model,
    };
  }

  const timer = setInterval(tick, tickMs);
  timer.unref();

  return {
    status,
    start,
    stop,
    items(siteId, { status: wanted, offset, limit }) {
      const site = sites.get(siteId);
      if (site) catchUp(site);
      return items.page(siteId, wanted, offset, limit);
    },
    settle: decisions.settle,
    setIgnored: decisions.setIgnored,
    learn: decisions.learn,

    decideSource(site, { origin, accept }) {
      if (!places.decide(site.id, origin, accept)) {
        throw new HttpError(404, 'not_found', 'This source does not wait for a decision');
      }
      if (!accept) return status(site);
      const sources = [...new Set([...site.settings.behavior.sources, origin])];
      const updated = sites.update(site.id, { settings: { behavior: { sources } } });
      toCrawl.set(site.id, (toCrawl.get(site.id) ?? new Set()).add(origin));
      readAccepted(updated);
      return status(updated);
    },

    async close() {
      isClosing = true;
      clearInterval(timer);
      decisions.close();
      for (const { controller } of active.values()) controller.abort(SHUTDOWN);
      await Promise.all(tasks);
    },
  };
}
