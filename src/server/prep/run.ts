import { setTimeout as sleep } from 'node:timers/promises';
import type { PrepRun } from '../../shared/api.ts';
import type { Services } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { createEvidenceCheck } from '../knowledge/evidence.ts';
import type { createAnswers, Outcome } from './answers.ts';
import type { Ask, AskContext } from './ask.ts';
import { explainsInChinese, isChinese, isPartOf } from './check.ts';
import type { createComparison } from './compare.ts';
import type { Documents, Segment } from './documents.ts';
import { addVariants, type FaqRow, type Item, type Items, isPersons } from './items.ts';
import type { Meanings } from './meaning.ts';
import type { Places } from './places.ts';
import {
  cleanQuestion,
  type FoundQuestion,
  overlookedPrompt,
  readingPrompt,
  sortingPrompt,
  topicsPrompt,
} from './prompts.ts';

const MAX_PER_DOCUMENT = 80;
/** Of a document when there are so many that the list would be full before the last one is read. */
const MIN_SHARE = 3;
const MAX_TOPICS = 12;
/** Questions without an answer that nobody has asked yet. More of them would only be work for the owner. */
const MAX_MISSING = 12;
const MAX_OVERLOOKED = 6;
const MAX_GAPS = 100;
/** Documents that are read before their questions are answered, so that large websites have answers early. */
const PASS = 40;
const WIDTH = 3;
const SORT_AT_ONCE = 60;
const MAX_KNOWN = 90;
const ANSWER_AT_ONCE = 6;
/** Questions that do not come from the same text need more material each. */
const ANSWER_AT_ONCE_APART = 3;
/** One question for about this many tokens of text. */
const TOKENS_PER_QUESTION = 35;
const CRAWL_POLL_MS = 400;
/** A passage this good may settle an open question. */
const PROMISING = 0.3;
/** So many more addresses have to rate an answer down than up before it is written again. */
const DISLIKES = 2;

/** A reason to stop that the owner can read. */
export class PrepError extends Error {}

export interface RunContext extends AskContext {
  run: PrepRun;
  /** Looks at the whole list, and not only at what is new. */
  isThorough: boolean;
  /** Stores the progress. */
  save(): void;
}

/**
 * One run, from the documents to published answers. Every step stores its result before the next one starts, so a run
 * that was interrupted goes on where it was: documents that were read are not read again, and questions wait in the
 * database with the step they still need.
 */
export function createWork(deps: {
  db: Db;
  knowledge: Services['knowledge'];
  ask: Ask;
  documents: Documents;
  items: Items;
  meanings: Meanings;
  answer: ReturnType<typeof createAnswers>;
  compare: ReturnType<typeof createComparison>;
  places: Places;
  maxQuestions: number;
}) {
  const { db, knowledge, ask, documents, items, meanings, answer, compare, places, maxQuestions } = deps;
  const evidenceHolds = createEvidenceCheck(db);
  const gaps = db.prepare(
    `SELECT question, count FROM gaps WHERE site_id = ? AND status = 'open'
     ORDER BY count DESC, last_at DESC LIMIT ${MAX_GAPS}`,
  );
  /**
   * An answer is recognised by its text: a new version starts with a clean slate. However often somebody rates it in new
   * conversations, an address counts once. That can be told only within a day, because the hash of an address changes
   * every day, so the worst day counts as well.
   */
  const ratings = db.prepare(`
    WITH votes AS (
      SELECT m.created_at / 86400000 AS day, sign(sum(m.rating)) AS vote
      FROM messages m JOIN sessions s ON s.id = m.session_id
      WHERE m.site_id = ?1 AND m.mode = 'faq' AND m.rating IS NOT NULL AND m.created_at > ?2
        AND substr(m.text, 1, length(?3)) = ?3
      GROUP BY day, s.ip_hash),
    days AS (SELECT sum(vote) AS sum FROM votes GROUP BY day)
    SELECT coalesce(max(sum(sum), min(sum)), 0) AS sum FROM days`);

  // ------------------------------------------------------------- collecting

  async function collect({ site, signal, run, save }: RunContext): Promise<void> {
    let job = knowledge.jobs(site.id).find(({ status }) => status === 'running');
    if (!job) {
      if (documents.hasAny(site.id)) return;
      job = knowledge.startCrawl(site);
    }
    run.stage = 'collecting';
    const { id } = job;
    while (job?.status === 'running') {
      run.documents = { done: job.fetched, total: job.found };
      save();
      await sleep(CRAWL_POLL_MS, undefined, { signal });
      job = knowledge.jobs(site.id).find((known) => known.id === id);
    }
    run.documents = { done: 0, total: 0 };
    if (!documents.hasAny(site.id)) {
      throw new PrepError('No text could be read from the website. Check its address or add documents.');
    }
  }

  // ------------------------------------------------------------- questions that need another look

  const entriesOf = (siteId: string) => new Map(items.faqs(siteId).map((entry) => [entry.id, entry]));

  /** Finds what is out of date although no document raises it. Returns answers that visitors did not like. */
  async function review({ site, run, signal }: RunContext): Promise<Map<string, string>> {
    const disliked = new Map<string, string>();
    if (items.closeAnswered(site.id)) knowledge.bumpVersion(site.id);
    const entries = entriesOf(site.id);
    for (const item of items.all(site.id)) {
      signal.throwIfAborted();
      const own = entries.get(item.faqId ?? '');
      if (item.status === 'ignored' || isPersons(own)) continue;
      if (own && isRatedDown(own, item)) disliked.set(item.id, own.answer);
      const isStale = own
        ? disliked.has(item.id) || !evidenceHolds(site.id, own.evidence)
        : item.options.some(({ evidence }) => evidence.length > 0 && !evidenceHolds(site.id, evidence));
      if (item.step === null && (isStale || (!own && (await hasNews(item))))) {
        item.step = 'answer';
        items.save(item);
      }
    }
    collectGaps(site.id);
    run.needsYou = items.countOpen(site.id);
    return disliked;
  }

  const isRatedDown = (entry: FaqRow, { siteId, updatedAt }: Item) =>
    (ratings.get(siteId, updatedAt, entry.answer) as { sum: number }).sum <= -DISLIKES;

  /** Whether a document that came later says something about an open question. */
  async function hasNews({ siteId, question, updatedAt }: Item): Promise<boolean> {
    const later = documents.changedSince(siteId, updatedAt);
    if (later.size === 0) return false;
    const hits = await knowledge.search(siteId, { text: question, limit: 5 });
    return hits.some(({ docId, score }) => score >= PROMISING && later.has(docId));
  }

  /** What visitors asked in vain. */
  function collectGaps(siteId: string): void {
    const all = items.all(siteId);
    for (const row of gaps.all(siteId) as { question: string; count: number }[]) {
      const asked = row.count;
      const question = cleanQuestion(row.question);
      if (!question) continue;
      const known = items.find(all, question);
      if (!known) {
        all.push(items.add(siteId, { question, origin: 'visitor', asked, importance: asked > 2 ? 3 : 2 }));
      } else if (known.asked < asked) {
        known.asked = asked;
        items.save(known);
      }
    }
  }

  // ------------------------------------------------------------- reading

  /** Reads the next documents. Returns false when there was nothing left to read. */
  async function read(context: RunContext, tried: Set<string>): Promise<boolean> {
    const { site, run, save } = context;
    const room = () => maxQuestions - items.all(site.id).filter(({ status }) => status !== 'ignored').length;
    const isFull = room() <= 0;
    // With enough questions, only documents that answers may depend on are still worth reading.
    const waiting = documents
      .nextUnread(site)
      .filter(({ id, changed }) => !tried.has(id) && (changed || !isFull));
    if (waiting.length === 0) return false;
    let ahead = waiting.length;
    /** Later documents have fewer questions that are not known yet, and short ones leave some of theirs. */
    const share = () => Math.max(MIN_SHARE, Math.ceil((1.25 * room()) / Math.max(1, ahead)));
    run.stage = 'reading';
    run.documents.total = run.documents.done + waiting.length;
    save();

    const known = items.all(site.id);
    const topics = topicsOf(known);
    /** Asked again in the same words, a question is recognised; in other words it would be listed twice. */
    const listedIn = (docId: string) =>
      known
        .filter(({ status, foundIn }) => status !== 'ignored' && foundIn.some(({ doc }) => doc === docId))
        .slice(0, MAX_PER_DOCUMENT)
        .map(({ question }) => question);
    const jobs = waiting.slice(0, PASS).flatMap(({ id, changed }) => {
      tried.add(id);
      const doc = documents.read(id);
      if (doc?.segments.length) {
        const reading = { id, doc, changed, left: doc.segments.length, found: [] as Found[], failed: false };
        return doc.segments.map((segment) => ({ reading, segment }));
      }
      if (doc) documents.markRead(id, doc.hash, doc.at);
      ahead--;
      run.documents.done++;
      return [];
    });
    await inParallel(jobs, async ({ reading, segment }) => {
      const { id, doc } = reading;
      // The list has filled up meanwhile. What was not read stays unread, and the status says so.
      if (reading.failed || (!reading.changed && room() <= 0)) {
        reading.failed = true;
        return;
      }
      const listed = reading.changed ? listedIn(id) : [];
      const fromText = Math.max(4, Math.ceil(segment.tokens / TOKENS_PER_QUESTION));
      const questions = await ask(
        readingPrompt({
          siteName: site.name,
          title: doc.title,
          text: textOf(segment),
          topics,
          limit: Math.min(
            30,
            Math.max(fromText, listed.length + 4),
            Math.max(4, 2 * share()) + listed.length,
          ),
          listed,
        }),
        context,
      );
      if (questions) reading.found.push(...questions.map((found) => ({ ...found, place: segment.place })));
      else reading.failed = true;
      if (--reading.left > 0) return;
      // The same without a usable reply.
      if (!reading.failed) {
        tx(db, () => {
          file(site.id, id, doc.updatedAt, reading.found, Math.min(room(), share()));
          documents.markRead(id, doc.hash, doc.at);
        });
      }
      ahead--;
      run.documents.done++;
      save();
    });
    return true;
  }

  /** Adds the questions of one document to the list, or to the questions that are the same. */
  function file(siteId: string, docId: string, changedAt: number, found: Found[], room: number): void {
    const all = items.all(siteId);
    const entries = entriesOf(siteId);
    for (const item of all) {
      if (!item.foundIn.some(({ doc }) => doc === docId)) continue;
      item.foundIn = item.foundIn.filter(({ doc }) => doc !== docId);
      items.save(item);
    }
    let left = Math.min(room, MAX_PER_DOCUMENT);
    for (const { question, variants, topic, importance, place } of found.sort(
      (a, b) => b.importance - a.importance,
    )) {
      const known = items.find(all, question);
      if (!known) {
        if (left-- <= 0) continue;
        const item = { question, variants: [], topic, importance, foundIn: [place] };
        addVariants(item, variants);
        all.push(items.add(siteId, item));
        continue;
      }
      if (known.status === 'ignored' || isPersons(entries.get(known.faqId ?? ''))) continue;
      addVariants(known, [question, ...variants]);
      known.importance = Math.max(known.importance, importance) as Item['importance'];
      if (!known.foundIn.some(({ doc }) => doc === docId)) known.foundIn.push(place);
      // Answers are looked for in all documents. One that came later has seen this text already.
      const isUpToDate =
        known.updatedAt > changedAt && (known.status === 'answered' || known.status === 'conflict');
      if (!isUpToDate) known.step ??= 'answer';
      items.save(known);
    }
  }

  /** Adds what every customer asks and no document mentions. If a document does, the answer is found all the same. */
  async function addOverlooked(context: RunContext): Promise<void> {
    const { site } = context;
    const all = items.all(site.id);
    if (all.length === 0) return;
    const found = await ask(
      overlookedPrompt({
        site,
        topics: topicsOf(all),
        questions: all.map(({ question }) => question),
        limit: MAX_OVERLOOKED,
      }),
      context,
    );
    for (const { question, variants, topic } of found ?? []) {
      if (items.find(items.all(site.id), question)) continue;
      items.add(site.id, { question, variants, topic, importance: 3 });
    }
  }

  // ------------------------------------------------------------- sorting

  const topicsOf = (all: Item[]) => [
    ...new Set(all.flatMap(({ step, topic }) => (step !== 'sort' && topic ? [topic] : []))),
  ];

  /** Files new questions under a dozen topics and joins the ones that ask the same in other words. */
  async function sort(context: RunContext): Promise<void> {
    const { site, run, save } = context;
    const fresh = items.all(site.id).filter(({ step }) => step === 'sort');
    if (fresh.length === 0) return;
    run.stage = 'sorting';
    save();
    const topics = await chooseTopics(fresh, context);
    // Questions about the same subject are then seen together.
    fresh.sort((a, b) => a.topic.localeCompare(b.topic) || a.question.localeCompare(b.question));
    for (let i = 0; i < fresh.length; i += SORT_AT_ONCE) {
      await sortSome(fresh.slice(i, i + SORT_AT_ONCE), topics, context);
    }
  }

  async function chooseTopics(fresh: Item[], context: RunContext): Promise<string[]> {
    const existing = topicsOf(items.all(context.site.id)).slice(0, MAX_TOPICS);
    const counts = new Map<string, number>();
    for (const { topic } of fresh) {
      if (topic && !existing.includes(topic)) counts.set(topic, (counts.get(topic) ?? 0) + 1);
    }
    if (counts.size === 0 || existing.length === MAX_TOPICS) return existing;
    const labels = [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 200)
      .map(([name, questions]) => ({ name, questions }));
    const chosen = await ask(topicsPrompt({ existing, labels, limit: MAX_TOPICS }), context);
    return chosen ?? [...existing, ...labels.map(({ name }) => name)].slice(0, MAX_TOPICS);
  }

  async function sortSome(fresh: Item[], topics: string[], context: RunContext): Promise<void> {
    const { site } = context;
    const listed = items.all(site.id).filter(({ step }) => step !== 'sort');
    const common = meanings.commonWords([...listed, ...fresh].map(({ question }) => question));
    const nearest = fresh.map(({ question }) =>
      listed
        .map((item) => ({ item, value: meanings.likeness(item.question, question, common) }))
        .filter(({ value }) => value >= 0.4)
        .sort((a, b) => b.value - a.value),
    );
    // The closest one of every new question before anyone's second closest.
    const similar = new Set<Item>();
    for (let rank = 0; rank < 3; rank++) {
      for (const found of nearest)
        if (found[rank] && similar.size < MAX_KNOWN) similar.add(found[rank]!.item);
    }
    const numbered = [...similar, ...fresh];
    const listing = numbered.map(({ question, origin }, i) => ({
      n: i + 1,
      question,
      from: origin === 'document' ? ('website' as const) : ('visitor' as const),
    }));
    const sorted = await ask(
      sortingPrompt({
        siteName: site.name,
        topics,
        known: listing.slice(0, similar.size).map(({ n, question }) => ({ n, question })),
        fresh: listing.slice(similar.size),
      }),
      context,
    );
    tx(db, () => {
      /** Where a question went, for others that are said to be the same as that one. */
      const joined = new Map<number, number>();
      for (const [i, { id }] of fresh.entries()) {
        const n = similar.size + i + 1;
        const result = sorted?.find((row) => row.n === n);
        const item = items.get(id);
        // Settled or ignored by a person in the meantime.
        if (item?.step !== 'sort') continue;
        const target = result?.same ? (joined.get(result.same) ?? result.same) : n;
        const other = target < n ? items.get(numbered[target - 1]!.id) : null;
        if (other && isPartOf(other.question, item.question)) {
          join(item, other);
          joined.set(n, target);
          continue;
        }
        item.topic = result?.topic || (topics.includes(item.topic) ? item.topic : (topics[0] ?? ''));
        item.step = 'answer';
        if (result?.skip && item.origin !== 'document') {
          item.status = 'ignored';
          item.step = null;
          item.reason = explainsInChinese(item.question, context.lang)
            ? '和网站内容无关，或者只和提问的人自己有关。'
            : 'Not about this website, or only about the person who asked.';
        }
        items.save(item);
      }
    });
  }

  function join(item: Item, other: Item): void {
    if (isPersons(entriesOf(other.siteId).get(other.faqId ?? ''))) {
      items.resolveGaps(other.siteId, [item.question]);
    } else if (other.status !== 'ignored') other.step ??= 'answer';
    items.merge(other, item);
  }

  // ------------------------------------------------------------- answering

  async function answerAll(context: RunContext, disliked: Map<string, string>): Promise<void> {
    const { site, run, save } = context;
    const due = items
      .all(site.id)
      .filter(({ step }) => step === 'answer')
      .sort((a, b) => b.importance - a.importance || b.asked - a.asked);
    if (due.length === 0) return;
    run.stage = 'answering';
    run.questions.total = run.questions.done + due.length;
    save();
    await inParallel(grouped(due), async (group) => {
      const outcomes = await answer(group, context, disliked);
      const changes = tx(db, () => group.map(({ id }) => apply(id, outcomes.get(id)!, run)));
      if (changes.includes(true)) knowledge.bumpVersion(site.id);
      run.questions.done += group.length;
      run.needsYou = items.countOpen(site.id);
      save();
    });
  }

  /** Stores the result for one question. Returns whether visitors get other answers from now on. */
  function apply(itemId: string, outcome: Outcome, run: PrepRun): boolean {
    const item = items.get(itemId);
    // A person was faster.
    if (item?.step !== 'answer') return false;
    if (outcome.result === 'publish') {
      const { option, variants } = outcome;
      const isNew = items.publish(item, { ...option, variants, origin: 'ai' });
      if (isNew) run.published++;
      return isNew;
    }
    if (outcome.result === 'prepared') {
      const isWithdrawn = items.withdraw(item);
      items.close(item, outcome.faqId);
      return isWithdrawn;
    }
    const { status, options, reason } = outcome;
    const entry = entriesOf(item.siteId).get(item.faqId ?? '');
    // One bad attempt does not take back an answer that still stands in the text. A contradiction does.
    if (entry && status !== 'conflict' && evidenceHolds(item.siteId, entry.evidence)) {
      items.close(item, entry.id);
      return false;
    }
    const isWithdrawn = items.withdraw(item);
    if (isWithdrawn) run.withdrawn++;
    if (status === 'missing' && item.origin === 'document' && !isWorthAsking(item)) {
      items.remove(item.id);
      return isWithdrawn;
    }
    // What staff said in a conversation stays the best offer as long as the documents say nothing.
    const isStaffs = item.origin === 'live' && item.options.length > 0 && status !== 'conflict';
    if (!isStaffs) Object.assign(item, { status, options, reason });
    item.step = null;
    item.updatedAt = Date.now();
    items.save(item);
    return isWithdrawn;
  }

  /** The owner is only asked for what nearly every visitor wants to know. */
  function isWorthAsking({ siteId, importance, asked, id }: Item): boolean {
    if (asked > 0) return true;
    const isOther = (item: Item) => item.id !== id && item.status === 'missing' && item.asked === 0;
    return importance === 3 && items.all(siteId).filter(isOther).length < MAX_MISSING;
  }

  return async function work(context: RunContext): Promise<void> {
    const { site } = context;
    await collect(context);
    const disliked = await review(context);
    await places.judge(site, context);
    const tried = new Set<string>();
    for (let hasMore = true; hasMore; ) {
      hasMore = await read(context, tried);
      await sort(context);
      await answerAll(context, disliked);
    }
    if (context.isThorough) {
      await addOverlooked(context);
      await sort(context);
      await answerAll(context, disliked);
    }
    const { run } = context;
    if (run.published > 0) {
      const takenBack = await compare(context);
      // The rest was published by earlier runs.
      const own = Math.min(takenBack, run.published);
      run.published -= own;
      run.withdrawn += takenBack - own;
    }
    run.needsYou = items.countOpen(site.id);
  };
}

type Found = FoundQuestion & { place: Segment['place'] };

const textOf = ({ passages }: Segment) =>
  passages
    .map(({ heading, text }, i) =>
      heading && heading !== passages[i - 1]?.heading ? `## ${heading}\n${text}` : text,
    )
    .join('\n\n');

/** Questions from the same part of a document go together: they share most of their material. */
function grouped(due: Item[]): Item[][] {
  const groups: Item[][] = [];
  const open = new Map<string, Item[]>();
  for (const item of due) {
    const [place] = item.foundIn;
    const key = place ? `${place.doc} ${place.from}` : `${isChinese(item.question)}`;
    const group = open.get(key);
    if (group && group.length < (place ? ANSWER_AT_ONCE : ANSWER_AT_ONCE_APART)) group.push(item);
    else {
      const started = [item];
      groups.push(started);
      open.set(key, started);
    }
  }
  return groups;
}

/** Works on a few jobs at once. After a failure the ones under way are finished, because they are paid for. */
async function inParallel<T>(jobs: T[], work: (job: T) => Promise<void>): Promise<void> {
  const left = [...jobs];
  const failures: unknown[] = [];
  const lane = async () => {
    for (let job = left.shift(); job !== undefined; job = left.shift()) {
      try {
        await work(job);
      } catch (err) {
        failures.push(err);
        left.length = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: WIDTH }, lane));
  if (failures.length > 0) throw failures[0];
}
