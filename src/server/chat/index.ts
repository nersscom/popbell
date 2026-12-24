import type { AnswerMode, ChatMessage, Lang, PageContext, Source, StreamEvent } from '../../shared/api.ts';
import { redactPii } from '../../shared/redact.ts';
import {
  type AskInput,
  type Chat,
  HttpError,
  type KnownPage,
  type Live,
  type LlmEvent,
  type Services,
  type Site,
  type VisitorSession,
} from '../contracts.ts';
import { tx } from '../db/index.ts';
import { isPassing, Retries } from '../db/retries.ts';
import { SAME_QUESTION } from '../knowledge/faq.ts';
import { normalizeQuestion } from '../knowledge/tokenize.ts';
import { LlmError, withRetry } from '../llm/http.ts';
import { PATIENCE_MS } from '../llm/index.ts';
import { Meter, mostTokens } from '../llm/meter.ts';
import { newId } from '../security/crypto.ts';
import { todayOf } from '../today.ts';
import { createAnswerCache } from './cache.ts';
import { contactIn } from './contact.ts';
import { draftReply } from './draft.ts';
import { pinpoint } from './evidence.ts';
import { extract } from './extractive.ts';
import { isOnlyContact, showsInterest } from './interest.ts';
import { LiveAnswer, Slots } from './live.ts';
import { gather, type Material, numbered } from './material.ts';
import { cleanPage } from './page.ts';
import { PHRASES } from './phrases.ts';
import { beforeMarks, withSources } from './prepared.ts';
import { buildRequest, MAX_STAFF_TURNS, replyLang, type TextRequest, type Turn } from './prompt.ts';
import { asksOverview, dependsOnPage, isVague, smallTalk, wantsPerson, weight } from './question.ts';
import { readSearches, rephraseRequest } from './rephrase.ts';
import { AnswerParser } from './sentinels.ts';
import {
  answerFor,
  askedQuestions,
  contactState,
  type Exchange,
  exchangeOf,
  ownMessage,
  recentTurns,
  recordGap,
  saveAnswer,
  saveExchange,
  saveProgress,
  setBroken,
} from './store.ts';
import { asksTheSame, sameQuestion, suggest } from './suggest.ts';
import { findSources, hasUnknownNumber } from './support.ts';

const MODEL_CALLS = 32;
const QUEUE = 64;
/**
 * When the first model hangs, everyone before turns to a backup only after this patience, and then their answers take a
 * few seconds. Whoever waits should still get one as well.
 */
const QUEUE_WAIT_MS = PATIENCE_MS + 7_000;
const MAX_RUNNING = 300;
const MAX_WATCHERS = 10;
const SAVE_EVERY_MS = 1_000;
const CLOSE_WAIT_MS = 8_000;
/** For answers without a first word. A model that hangs must not hold up a restart. */
const CLOSE_WAIT_SILENT_MS = 3_000;
/** Visitors are waiting: a slow second search is given up. */
const REPHRASE_MS = 6_000;
const MAX_FOLLOWUPS = 3;
const MAX_FOLLOWUP_CHARS = 120;

const ANSWER_ONLY = '\n\nWrite only the answer this time, without follow-up questions.';

/** Why a running answer was aborted. */
const STOPPED = 'stopped';
const SHUTDOWN = 'shutdown';

/** For what the answer can do without. */
function tryTo(write: () => void): void {
  try {
    write();
  } catch (err) {
    if (!isPassing(err)) throw err;
  }
}

export type ChatDeps = Pick<Services, 'db' | 'log' | 'knowledge' | 'llm' | 'guard' | 'usage' | 'sites'> & {
  live: Pick<Live, 'online'>;
  /** For tests. */
  retryMs?: number;
};

/** `failed`: no model could say what to search for, so nobody knows whether the website has the answer. */
type SecondLook = Material | null | 'failed';

/** What the pipeline decided. Text that was already streamed is not repeated here. */
interface Outcome {
  mode: AnswerMode;
  answered: boolean;
  text?: string;
  sources?: Source[];
  followups?: string[];
  offTopic?: boolean;
  /** The visitor asked for a person. */
  wantsPerson?: boolean;
  /** The model could not be asked, or did not answer. The website may well say it. */
  unavailable?: boolean;
  /** No passage has much in common with the question. */
  isUnmatched?: boolean;
  /** A second search found better material before anything was shown: write again with it. */
  better?: Material;
  status?: 'error' | 'stopped';
}

interface Context {
  site: Site;
  page: PageContext;
  /** Our own copy of that page. */
  known: KnownPage | null;
  lang: Lang;
  turns: Turn[];
  /** A way to reach the visitor, as they typed it. In the stored question it is masked. */
  gave: { contact: string; only: boolean } | null;
}

export function createChat(deps: ChatDeps): Chat {
  const { db, log, knowledge, llm, guard, usage, live: staff } = deps;
  const cache = createAnswerCache(db);
  const slots = new Slots(MODEL_CALLS, QUEUE, QUEUE_WAIT_MS);
  /** Keyed by session: a conversation has one answer at a time. */
  const running = new Map<string, LiveAnswer>();
  const tasks = new Set<Promise<void>>();
  /** Finished answers that a full disk has kept from being stored. Until then they are shown from here. */
  const unsaved = new Map<string, LiveAnswer>();
  const retries = new Retries(log, deps.retryMs);
  const drafting = new AbortController();
  let closing = false;

  function ask(input: AskInput): { messageId: string } {
    const { site, session, clientId } = input;
    const earlier = answerFor(db, session.id, clientId);
    if (earlier) return { messageId: earlier };
    if (closing || running.size >= MAX_RUNNING) {
      throw new HttpError(503, 'busy', 'Too many questions right now', { retryAfter: 5 });
    }
    if (running.has(session.id)) {
      throw new HttpError(409, 'busy', 'The previous answer is still being written', { retryAfter: 2 });
    }

    const clean = site.settings.privacy.redactPii ? redactPii : (text: string) => text;
    // Looked up by the real address, before personal data is removed from it.
    const known = input.page.url ? knowledge.getPage(site.id, input.page.url) : null;
    const page = cleanPage(site, known, input.page);
    const base = { pageUrl: page.url || null, pageTitle: page.title || null, createdAt: Date.now() };
    const question: ChatMessage = {
      ...base,
      id: newId('msg'),
      role: 'user',
      text: clean(input.text.trim()),
      status: 'done',
    };
    const answer: ChatMessage = {
      ...base,
      id: newId('msg'),
      role: 'assistant',
      text: '',
      status: 'streaming',
      sources: [],
      followups: [],
      rating: null,
    };
    const turns = recentTurns(db, session.id, MAX_STAFF_TURNS, clean);
    saveExchange(db, site.id, session.id, clientId, { question, answer });

    const live = new LiveAnswer(question, answer);
    running.set(session.id, live);
    const lang = replyLang(question.text, input.lang);
    const contact = contactIn(input.text)?.contact;
    const gave = contact ? { contact, only: isOnlyContact(input.text) } : null;
    const task = run(live, session.id, { site, page, known, lang, turns, gave }).finally(() => {
      running.delete(session.id);
      tasks.delete(task);
    });
    tasks.add(task);
    return { messageId: answer.id };
  }

  async function run(live: LiveAnswer, sessionId: string, context: Context): Promise<void> {
    let outcome: Outcome;
    try {
      outcome = await answer(live, context);
    } catch (err) {
      const { signal } = live.controller;
      if (!signal.aborted) {
        log.error('answering failed', {
          error: err instanceof Error ? (err.stack ?? err.message) : String(err),
        });
      }
      outcome = { mode: 'none', answered: false, status: signal.reason === STOPPED ? 'stopped' : 'error' };
    }
    try {
      settle(live, sessionId, context, outcome);
    } catch (err) {
      log.error('saving an answer failed', { error: String(err) });
      live.message.status = 'error';
      try {
        retries.run('an answer', () => setBroken(db, live.message.id));
      } catch {
        // The reason was logged above.
      }
      live.finish({ type: 'error', code: 'internal', message: PHRASES[context.lang].interrupted });
    }
  }

  /** FAQ, cache, retrieval, then the model or quoted passages. */
  async function answer(live: LiveAnswer, context: Context): Promise<Outcome> {
    const { site, page, known, lang, turns, gave } = context;
    const question = live.question.text;
    const { signal } = live.controller;
    const words = PHRASES[lang];

    const talk = smallTalk(question);
    if (talk) {
      const text = talk === 'who' ? words.who(site.name) : words[talk];
      const questions =
        talk === 'thanks' ? [] : suggest(knowledge, site, page, lang, known).map((s) => s.text);
      return { mode: 'none', answered: true, text, followups: questions };
    }

    if (gave?.only && site.settings.behavior.leads.enabled) {
      return { mode: 'none', answered: true, text: words.confirmContact, followups: [] };
    }

    const faq = page.selection ? null : knowledge.matchFaq(site.id, question);
    const asksForPerson = site.settings.behavior.handoff.enabled && wantsPerson(question);
    if (faq && faq.score >= SAME_QUESTION) {
      tryTo(() => db.prepare('UPDATE faqs SET hits = hits + 1 WHERE id = ?').run(faq.id));
      return {
        mode: 'faq',
        answered: true,
        wantsPerson: asksForPerson,
        ...withSources(faq.answer, faq.evidence),
      };
    }
    if (asksForPerson) {
      const text = staff.online(site) ? words.personOnline : words.personAway;
      return { mode: 'none', answered: true, text, wantsPerson: true };
    }

    const onPage = dependsOnPage(question) || asksOverview(question);
    const { model } = llm.describe();
    const docId = known?.docId ?? null;
    const today = todayOf(site);
    const cacheable =
      turns.length === 0 &&
      !isVague(question) &&
      !page.selection &&
      Object.keys(page.vars ?? {}).length === 0 &&
      (!onPage || docId !== null);
    const key = { site, model, question, lang, today, docId };
    const hit = cacheable && llm.ready ? cache.find(key, onPage) : null;
    if (hit) return { mode: 'cache', answered: true, ...hit };

    const look = (also: string[] = []) => {
      const previous = turns.at(-1)?.question ?? null;
      return unlessAborted(gather(knowledge, { site, question, previous, page, known, also }), signal);
    };
    const write = async (found: Material, onMiss?: () => Promise<SecondLook>) => {
      const request = buildRequest({ site, question, page, onPage, material: found, turns, lang, today });
      const attempt = () => generate(live, request, found, site, onMiss);
      const first = await attempt();
      if (first === 'forgotten') request.messages.at(-1)!.content += ANSWER_ONLY;
      const outcome = first === 'forgotten' ? await attempt() : first;
      return outcome === 'forgotten' ? null : outcome;
    };
    let material = await look();
    let unavailable = false;

    if (llm.ready) {
      let unrelated = false;
      /** The same search in the website's words. Null when that finds nothing new. */
      const lookAgain = async (): Promise<SecondLook> => {
        const pageTitle = onPage ? (known?.title ?? page.title) : '';
        const searches = await rephrase(
          live,
          site,
          rephraseRequest(db, { site, question, turns, pageTitle }),
        );
        unrelated = searches === null;
        if (searches === 'failed') return searches;
        if (!searches?.length) return null;
        const wider = await look(searches);
        const seen = new Set(material.passages.map(({ text }) => text));
        return wider.passages.some(({ text }) => !seen.has(text)) || (material.isWeak && !wider.isWeak)
          ? wider
          : null;
      };
      // A person may have answered this before in the conversation.
      const isEmpty = material.isWeak && !turns.some(({ byStaff }) => byStaff);
      let outcome = isEmpty ? null : await write(material, lookAgain);
      let isAsked = !isEmpty;
      const better = isEmpty ? await lookAgain() : outcome?.better;
      if (better && better !== 'failed') {
        material = better;
        isAsked = true;
        outcome = await write(material);
      } else if (isEmpty && unrelated) {
        return { mode: 'none', answered: false, offTopic: true, text: words.offTopic(site.name) };
      } else if (isEmpty && (material.passages.length > 0 || turns.length > 0)) {
        // The words have nothing in common, as in another language or in "and the one after that?".
        isAsked = true;
        outcome = await write(material, better === 'failed' ? async () => better : undefined);
      }
      if (outcome) {
        const { answered, offTopic, sources = [], followups } = outcome;
        const { text } = live.message;
        // Follow-ups are present only when the model finished properly.
        const isGood = answered && !offTopic && followups;
        const mayKeep = cacheable && !material.fromBrowser && !hasUnknownNumber(text, question, material);
        if (isGood && mayKeep) {
          const pageUrl = material.passages.find((p) => p.onPage)?.source.url;
          const leansOnPage = onPage || (pageUrl && sources.some((s) => s.url === pageUrl));
          const entry = { ...key, docId: leansOnPage ? docId : null };
          tryTo(() => cache.save(entry, { text, sources, followups }));
        }
        return outcome;
      }
      // A model that was asked and gave no answer, or could not say what to search for, has not found that there is none.
      unavailable = isAsked || better === 'failed';
    }

    const quote = extract(material, question, lang);
    return quote
      ? { mode: 'extractive', answered: true, ...quote }
      : { mode: 'none', answered: false, unavailable, isUnmatched: material.isWeak };
  }

  /** One request. Its cost is reserved before it starts and settled however it ends. */
  async function* metered(
    site: Site,
    request: TextRequest,
    signal: AbortSignal,
    cost: { tokensIn: number; tokensOut: number },
    onStart = () => {},
  ): AsyncGenerator<LlmEvent> {
    const settle = guard.reserveTokens(site, mostTokens(request));
    if (!settle) throw new LlmError('The daily token budget is used up');
    onStart();
    const meter = new Meter(request);
    try {
      for await (const event of llm.stream(request, signal)) {
        meter.see(event);
        yield event;
      }
    } catch (err) {
      meter.failed(err);
      throw err;
    } finally {
      const { tokensIn, tokensOut } = meter.total();
      cost.tokensIn += tokensIn;
      cost.tokensOut += tokensOut;
      settle(tokensIn + tokensOut);
    }
  }

  /** Other searches for the same question. Empty when the model has none, null when it is about something else. */
  async function rephrase(
    live: LiveAnswer,
    site: Site,
    request: TextRequest,
  ): Promise<string[] | null | 'failed'> {
    const tooSlow = AbortSignal.timeout(REPHRASE_MS);
    const signal = AbortSignal.any([live.controller.signal, tooSlow]);
    let text = '';
    let isAlive = false;
    try {
      for await (const event of metered(site, request, signal, live.cost)) {
        isAlive = true;
        if (event.type === 'text') text += event.text;
      }
    } catch {
      live.controller.signal.throwIfAborted();
      // A model that works but reasons for long would otherwise be "unavailable" for every such question.
      return tooSlow.aborted && isAlive ? [] : 'failed';
    }
    return text.trim() ? readSearches(text) : 'failed';
  }

  /**
   * Streams a model answer. Null when nothing was shown and another way of answering should be tried. When the model
   * finds no answer in the material, `onMiss` looks for better material meanwhile. Now and then a model writes only
   * the follow-up questions: then it has forgotten the answer, and is asked for nothing else.
   */
  async function generate(
    live: LiveAnswer,
    request: TextRequest,
    material: Material,
    site: Site,
    onMiss?: () => Promise<SecondLook>,
  ): Promise<Outcome | 'forgotten' | null> {
    const { signal } = live.controller;
    if (!(await slots.acquire(signal))) {
      signal.throwIfAborted();
      log.warn('too many model calls at once, quoting passages instead');
      return null;
    }
    const sources = material.passages.map(({ source, shown }) => ({ ...source, ...shown, n: source.n }));
    const parser = new AnswerParser(sources.length);
    let stopReason = '';
    let failed = false;
    let better: Promise<SecondLook> | null = null;
    /** Says that there is no answer. Shown only when the second search finds nothing either. */
    let held = '';
    let savedAt = Date.now();
    let announced: Source[] = [];
    const show = (text: string) => {
      if (!text) return;
      if (onMiss && !parser.answered && !parser.offTopic && !live.message.text) {
        better ??= onMiss().catch(() => 'failed' as const);
        held += text;
        return;
      }
      live.message.mode = 'llm';
      // Watchers learn the numbers before the text that uses them. Without an answer there is nothing to cite.
      if (parser.cited.length > 0 || (parser.answered && !parser.offTopic)) {
        const order = inOrder(sources, parser.cited);
        if (order.some((source, i) => source !== announced[i])) live.announce(numbered(order));
        announced = order;
      }
      live.append(text);
      if (Date.now() - savedAt > SAVE_EVERY_MS) {
        savedAt = Date.now();
        tryTo(() => saveProgress(db, live.message));
      }
    };

    const attempt = () => metered(site, request, signal, live.cost, () => live.writing());
    try {
      for await (const event of withRetry(attempt, signal)) {
        if (event.type === 'end') stopReason = event.stopReason;
        else show(parser.push(event.text));
      }
    } catch {
      // The llm module has logged the reason, or the visitor pressed stop.
      failed = true;
    } finally {
      slots.release();
    }
    if (!signal.aborted) show(parser.end());
    if (better && !signal.aborted) {
      const found = await better;
      if (found === 'failed') return { mode: 'none', answered: false, unavailable: true };
      if (found) return { mode: 'llm', answered: false, better: found };
      onMiss = undefined;
      show(held);
    }

    const { answered, offTopic } = parser;
    const complete = stopReason === 'end';
    if (!signal.aborted && !live.message.text && answered && !offTopic) {
      return complete && parser.followups().length > 0 ? 'forgotten' : null;
    }
    if (complete && answered && !offTopic && parser.cited.length === 0) {
      const { text } = live.message;
      const marks = findSources(text, live.question.text, material).map(({ source }) =>
        parser.cite(source.n),
      );
      if (marks.length > 0) show(beforeMarks(text) + marks.join(''));
    }
    return {
      mode: 'llm',
      answered,
      offTopic,
      sources: pinpoint(
        live.message.text,
        numbered(parser.cited.map((n) => sources[n - 1]!)),
        material.passages,
      ),
      ...(complete && answered && { followups: parser.followups() }),
      ...(failed && { status: signal.reason === STOPPED ? 'stopped' : 'error' }),
    };
  }

  /** Stores the finished answer, updates the counters and tells everyone who is watching. */
  function settle(live: LiveAnswer, sessionId: string, context: Context, outcome: Outcome): void {
    const { site, page, lang } = context;
    const { message, question } = live;
    const { mode, status = 'done' } = outcome;
    const answered = outcome.answered || outcome.offTopic === true;
    const words = PHRASES[lang];
    const onTopic = outcome.offTopic !== true;
    const interested = onTopic && showsInterest(question.text);
    let gap: Parameters<typeof recordGap>[1] | null = null;

    if (status === 'done') {
      if (onTopic && (interested || context.gave) && site.settings.behavior.leads.enabled) {
        const { asked, left } = contactState(db, sessionId);
        // Once in a conversation is enough, unless they bring it up or there is no other answer for them.
        if (context.gave || (!left && (!asked || !answered))) message.offerContact = true;
      }
      if (outcome.text) {
        if (outcome.sources?.length) live.announce(outcome.sources);
        live.append(outcome.text);
      } else if (!message.text) {
        const none = outcome.unavailable ? words.unavailable : words.noAnswer;
        const noneForBuyer = outcome.unavailable ? words.unavailableForBuyer : words.noAnswerForBuyer;
        live.append(message.offerContact ? noneForBuyer : none);
      }
      message.answered = answered;
      if (outcome.wantsPerson || (!answered && staff.online(site))) message.offerHuman = true;
      message.followups =
        outcome.wantsPerson || context.gave?.only ? [] : followupsFor(live, context, outcome);
      usage.add(site.id, { ...(answered && { answered: 1 }), ...(mode !== 'none' && { [mode]: 1 }) });
      const norm = normalizeQuestion(question.text);
      // Without a model, what no page seems to be about is still worth a look. The rest may well be answered there.
      const isGap = !answered && (!outcome.unavailable || outcome.isUnmatched);
      if (isGap && weight(norm) >= 2) {
        const pageUrl = page.url || null;
        gap = {
          id: newId('gap'),
          siteId: site.id,
          norm: norm.slice(0, 200),
          question: question.text,
          pageUrl,
        };
      }
    }
    message.mode = mode;
    message.status = status;
    message.sources = outcome.sources ?? [];
    const cost = { ...live.cost, totalMs: live.elapsedMs };
    const save = () => {
      try {
        tx(db, () => {
          saveAnswer(db, message, cost, interested);
          if (gap) recordGap(db, gap);
        });
      } catch (err) {
        if (isPassing(err)) throw err;
        log.error('an answer cannot be stored', { error: String(err) });
        message.status = 'error';
        setBroken(db, message.id);
      }
    };
    unsaved.set(message.id, live);
    retries.run('an answer', save, () => unsaved.delete(message.id));
    const event = closingEvent(message, lang);
    const contact = message.offerContact && context.gave?.contact;
    live.finish(contact && event.type === 'done' ? { ...event, contact } : event);
  }

  /** The model's own follow-ups, or else stored questions of the cited pages. */
  function followupsFor(live: LiveAnswer, context: Context, outcome: Outcome): string[] {
    const { site, page, known, lang } = context;
    let candidates = outcome.followups ?? [];
    if (candidates.length === 0) {
      const cited = (outcome.sources ?? []).flatMap((s) =>
        s.url ? ((s.url === known?.url ? known : knowledge.getPage(site.id, s.url)) ?? []) : [],
      );
      candidates = [
        ...cited.flatMap((doc) => doc.suggestions),
        ...suggest(knowledge, site, page, lang, known).map((s) => s.text),
      ];
    }
    const seen = new Set(askedQuestions(db, live.message.id).map(sameQuestion));
    const list: string[] = [];
    for (const text of candidates) {
      const key = sameQuestion(text);
      if (!key || seen.has(key) || [...text].length > MAX_FOLLOWUP_CHARS || /https?:/i.test(text)) continue;
      seen.add(key);
      if (!list.some((other) => asksTheSame(other, text))) list.push(text);
    }
    return list.slice(0, MAX_FOLLOWUPS);
  }

  function events(messageId: string, { resume }: { resume: boolean }, signal: AbortSignal) {
    const live = [...running.values()].find((candidate) => candidate.message.id === messageId);
    if (live) {
      if (live.watcherCount >= MAX_WATCHERS) {
        throw new HttpError(429, 'rate_limited', 'This answer is already open too many times', {
          retryAfter: 5,
        });
      }
      return live.watch(resume, signal);
    }
    const late = unsaved.get(messageId);
    const exchange = late ? { question: late.question, answer: late.message } : exchangeOf(db, messageId);
    if (!exchange) throw new HttpError(404, 'not_found', 'This answer does not exist');
    return replay(exchange, resume);
  }

  function suggestFor(site: Site, page: PageContext, lang: Lang) {
    return suggest(knowledge, site, page, lang, page.url ? knowledge.getPage(site.id, page.url) : null);
  }

  function stop(session: VisitorSession, messageId: string): void {
    const live = running.get(session.id);
    if (live?.message.id === messageId) live.controller.abort(STOPPED);
    else if (!ownMessage(db, session.id, messageId)) {
      throw new HttpError(404, 'not_found', 'This answer does not exist');
    }
  }

  async function close(): Promise<void> {
    closing = true;
    drafting.abort(SHUTDOWN);
    const all = Promise.allSettled(tasks);
    const giveUp = (which: (live: LiveAnswer) => boolean) => () => {
      for (const live of running.values()) if (which(live)) live.controller.abort(SHUTDOWN);
    };
    const timers = [
      setTimeout(
        giveUp((live) => !live.message.text),
        CLOSE_WAIT_SILENT_MS,
      ),
      setTimeout(
        giveUp(() => true),
        CLOSE_WAIT_MS,
      ),
    ];
    await all;
    for (const timer of timers) clearTimeout(timer);
    retries.close();
  }

  return {
    ask,
    events,
    stop,
    suggest: suggestFor,
    draft: (site, sessionId) =>
      draftReply({ db, log, knowledge, llm, guard, slots }, site, sessionId, drafting.signal),
    close,
  };
}

/** Cited sources by first appearance in the text, then the others. */
function inOrder(sources: Source[], cited: number[]): Source[] {
  return [...cited.map((n) => sources[n - 1]!), ...sources.filter((s) => !cited.includes(s.n))];
}

function closingEvent(message: ChatMessage, lang: Lang): StreamEvent {
  return message.status === 'done' || message.status === 'stopped'
    ? { type: 'done', message }
    : { type: 'error', code: 'upstream_error', message: PHRASES[lang].interrupted };
}

/** The events of an answer that is no longer running. */
async function* replay({ question, answer }: Exchange, resume: boolean): AsyncGenerator<StreamEvent> {
  if (resume) yield { type: 'snapshot', message: answer };
  else {
    yield { type: 'meta', userMessage: question, messageId: answer.id };
    if (answer.sources?.length) yield { type: 'sources', sources: answer.sources };
    if (answer.text) yield { type: 'delta', text: answer.text };
  }
  yield closingEvent(answer, replyLang(question.text, 'en'));
}

/** Gives up waiting on abort. The work itself may run on and is ignored. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
