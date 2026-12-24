import type { Evidence, Lang, PrepItem } from '../../shared/api.ts';
import type { Services, Site } from '../contracts.ts';
import { plainQuote } from '../knowledge/quote.ts';
import { normalizeQuestion } from '../knowledge/tokenize.ts';
import { estimateTokens } from '../llm/tokens.ts';
import { todayOf } from '../today.ts';
import type { Ask, AskContext } from './ask.ts';
import {
  explainsInChinese,
  type Fault,
  findFault,
  isPartOf,
  isSameScript,
  lostContent,
  needsPerson,
  readable,
  tidyAnswer,
} from './check.ts';
import { type Documents, isByVisitors, type Passage } from './documents.ts';
import { type FaqRow, type Item, phrasingsOf } from './items.ts';
import type { Meanings } from './meaning.ts';
import { answeringPrompt, type Draft } from './prompts.ts';
import type { Review } from './review.ts';

type Option = PrepItem['options'][number];

export type Outcome =
  | { result: 'publish'; option: Option; variants: string[] }
  /** An FAQ entry by a person answers it. */
  | { result: 'prepared'; faqId: string }
  | { result: 'open'; status: 'conflict' | 'missing' | 'unsure'; options: Option[]; reason: string };

interface Material {
  passages: Passage[];
  prepared: FaqRow[];
}
const keyOf = ({ docId, text }: Passage) => `${docId}\n${text}`;

/** A question on its way to an answer. */
interface Attempt {
  item: Item;
  fault: Fault | null;
  /** What the last attempt came up with, for the person who has to decide in the end. */
  options: Option[];
}

/** An answer that can be read off its quotes, or one by a person that is said to settle the question. */
interface Written {
  attempt: Attempt;
  options: Option[];
  result: 'answer' | 'conflict' | 'prepared';
  reason: string;
  entry?: FaqRow;
}

const ROUNDS = 2;
const MATERIAL_TOKENS = 6500;
const MAX_HITS = 7;
const MIN_SCORE = 0.2;
/**
 * Where the best passage in another language goes at the latest, so that a translation that says something else is
 * noticed. It shares few words with the question, so its score says little.
 */
const TRANSLATION_AT = 3;
const MAX_PREPARED = 6;
/** Shorter pieces of text stand everywhere and prove nothing. */
const MIN_QUOTE = 4;

/** Writes answers to a group of questions that share their material, and lets nothing through that does not hold. */
export function createAnswers(deps: {
  ask: Ask;
  review: Review;
  documents: Documents;
  meanings: Meanings;
  faqs(siteId: string): FaqRow[];
  knowledge: Pick<Services['knowledge'], 'search'>;
}) {
  const { ask, review, documents, meanings, faqs, knowledge } = deps;

  /** What raised the questions: the part of a document, and people's answers to the same questions. */
  function startWith(group: Item[], entries: FaqRow[]): Material {
    const [place] = group[0]!.foundIn;
    const asked = group.flatMap(phrasingsOf);
    return {
      passages: place ? documents.passagesAt(place) : [],
      prepared: entries.filter(
        (entry) =>
          entry.origin === 'person' && phrasingsOf(entry).some((a) => asked.some((b) => meanings.same(a, b))),
      ),
    };
  }

  /** What the whole knowledge base says about these texts, between what is there already and has to stay, or can. */
  async function gather(
    site: Site,
    texts: string[],
    entries: FaqRow[],
    { before, after }: { before?: Material; after?: Material },
  ): Promise<Material> {
    const passages = new Map<string, Passage>();
    const prepared = new Map<string, FaqRow>();
    let tokens = 0;
    const add = (passage: Passage) => {
      const key = keyOf(passage);
      const size = estimateTokens(passage.text);
      if (passages.has(key) || tokens + size > MATERIAL_TOKENS) return;
      tokens += size;
      passages.set(key, passage);
    };
    const addEntry = (entry: FaqRow) => {
      if (prepared.size < MAX_PREPARED) prepared.set(entry.id, entry);
    };
    before?.passages.forEach(add);
    before?.prepared.forEach(addEntry);

    const results = await Promise.all(
      texts.map(async (text) => {
        const hits = await knowledge.search(site.id, { text, limit: MAX_HITS * 2 });
        const at = hits.findIndex((hit) => hit.chunkId > 0 && !isSameScript(hit.text, text));
        const translation = hits.splice(at, at < 0 ? 0 : 1);
        const good = hits.filter(({ score }) => score >= MIN_SCORE);
        good.splice(Math.min(at, TRANSLATION_AT), 0, ...translation);
        return good;
      }),
    );
    // Takes turns, so that every question gets its best passages before one gets all of its own.
    for (let i = 0; i < MAX_HITS; i++) {
      for (const hits of results) {
        const hit = hits[i];
        if (!hit) continue;
        if (hit.chunkId === 0) {
          // What the model wrote earlier is no proof of anything.
          const entry = entries.find(({ id, origin }) => id === hit.docId && origin === 'person');
          if (entry) addEntry(entry);
        } else if (documents.isOwners(hit.docId) || !isByVisitors(hit.heading)) add(hit);
      }
    }
    after?.passages.forEach(add);
    after?.prepared.forEach(addEntry);
    return { passages: [...passages.values()], prepared: [...prepared.values()] };
  }

  /** The quoted passages as they stand in the documents. A text when one of them does not. */
  function evidenceOf(quotes: Draft['options'][number]['quotes'], passages: Passage[]): Evidence[] | string {
    const found = new Map<string, Evidence>();
    for (const { source, text } of quotes) {
      if (plainQuote(text).length < MIN_QUOTE) return text;
      const named = passages[source - 1];
      const order = named ? [named, ...passages.filter((passage) => passage !== named)] : passages;
      const locate = (part: string) => {
        for (const { docId, title, url, heading } of order) {
          const quote = documents.quote(docId, part);
          if (quote !== null) return { docId, title, url, heading, quote };
        }
        return null;
      };
      // Rows that stand together in a passage can be apart in the document.
      const whole = locate(text);
      const parts = whole
        ? [whole]
        : text
            .split('\n')
            .filter((part) => part.trim())
            .map(locate);
      for (const part of parts) {
        if (!part) return text;
        found.set(`${part.docId}\n${part.quote}`, part);
      }
    }
    return [...found.values()];
  }

  /** The versions of an answer whose quotes exist, or what is wrong with them. */
  function readOptions({ question }: Item, draft: Draft, passages: Passage[], lang: Lang | undefined) {
    const zh = explainsInChinese(question, lang);
    const options: Option[] = [];
    let fault: Fault | null = null;
    const wanted = draft.result === 'conflict' ? draft.options : draft.options.slice(0, 1);
    for (const { answer: written, quotes } of wanted) {
      const answer = tidyAnswer(written);
      const evidence = evidenceOf(quotes, passages);
      if (typeof evidence === 'string') {
        fault ??= {
          objection: `This quote does not stand in the sources, or is too short to prove anything: "${evidence.slice(0, 200)}". Copy whole sentences, items or rows letter by letter.`,
          reason: zh ? '答案引用的话在原文里找不到。' : 'The quoted text does not stand in your content.',
        };
        continue;
      }
      if (evidence.length === 0) {
        fault ??= {
          objection: 'The answer has no quotes. Quote the passages that prove it, or say that it is missing.',
          reason: zh ? '答案没有给出原文依据。' : 'The answer came without any quoted text.',
        };
        continue;
      }
      // Not even as a choice for the owner.
      if (!lostContent(answer)) options.push({ answer, evidence });
      fault ??= findFault({ question, answer, evidence, lang });
    }
    if (!fault && options.length < (draft.result === 'conflict' ? 2 : 1)) {
      fault = {
        objection:
          draft.result === 'conflict'
            ? 'A conflict needs one option for each version, each with its own quotes.'
            : 'There is no answer in the reply.',
        reason: zh ? '没有写出可用的答案。' : 'No usable answer was written.',
      };
    }
    return { options, fault };
  }

  /** `disliked` are answers by item that visitors found unhelpful. */
  return async function answer(
    group: Item[],
    context: AskContext,
    disliked: ReadonlyMap<string, string> = new Map(),
  ): Promise<Map<string, Outcome>> {
    const { site, lang } = context;
    const outcomes = new Map<string, Outcome>();
    // Whoever asks in Chinese is not helped by an English entry, so that one does not count as an answer.
    const entries = faqs(site.id).filter(
      ({ enabled, question }) => enabled && isSameScript(question, group[0]!.question),
    );
    const byPeople = entries.filter(({ origin }) => origin === 'person');
    let open: Attempt[] = [];
    for (const item of group) {
      const entry = byPeople.find((known) =>
        phrasingsOf(known).some((text) => meanings.same(text, item.question)),
      );
      if (entry) outcomes.set(item.id, { result: 'prepared', faqId: entry.id });
      else {
        const earlier = disliked.get(item.id);
        open.push({ item, fault: earlier ? unhelpful(item, earlier, lang) : null, options: [] });
      }
    }
    if (open.length === 0) return outcomes;

    let { passages, prepared } = await gather(
      site,
      open.flatMap(({ item: { question, variants } }) => [question, ...variants.slice(0, 1)]),
      entries,
      {
        before: startWith(
          open.map(({ item }) => item),
          entries,
        ),
      },
    );
    if (passages.length + prepared.length === 0) {
      for (const { item } of open) {
        outcomes.set(item.id, {
          result: 'open',
          status: 'missing',
          options: [],
          reason: notMentioned(item, lang),
        });
      }
      return outcomes;
    }
    const trust = {
      isOwnHost: ownHost(site),
      isOwners: documents.isOwners,
      countWith: (text: string) => documents.countWith(site.id, text),
    };
    for (let round = 0; round < ROUNDS && open.length > 0; round++) {
      const drafts = await ask(
        answeringPrompt({
          siteName: site.name,
          today: todayOf(site),
          sources: passages,
          prepared,
          lang,
          questions: open.map(({ item, fault }) => ({
            question: item.question,
            ...(fault && { objection: fault.objection }),
          })),
        }),
        context,
      );
      if (!drafts && open.length > 1) {
        // Too much for one reply. Half of it may work.
        const half = Math.ceil(open.length / 2);
        for (const part of [open.slice(0, half), open.slice(half)]) {
          const rest = await answer(
            part.map(({ item }) => item),
            context,
            disliked,
          );
          for (const [id, outcome] of rest) outcomes.set(id, outcome);
        }
        return outcomes;
      }

      const written: Written[] = [];
      const missing: { attempt: Attempt; draft: Draft }[] = [];
      for (const [i, attempt] of open.entries()) {
        const { item } = attempt;
        const draft = drafts?.find(({ q }) => q === i + 1);
        if (draft?.result === 'prepared') {
          const copied = normalizeQuestion(draft.prepared);
          const entry = prepared.find((known) => normalizeQuestion(known.question) === copied);
          if (entry)
            written.push({ attempt, entry, options: [asWritten(entry)], result: 'prepared', reason: '' });
          else attempt.fault = noReply(item, lang);
        } else if (!draft) {
          attempt.fault = noReply(item, lang);
        } else if (draft.result === 'missing') {
          missing.push({ attempt, draft });
        } else {
          const { options, fault } = readOptions(item, draft, passages, lang);
          Object.assign(attempt, { options, fault });
          if (!fault)
            written.push({
              attempt,
              options,
              result: draft.result,
              reason: readable(draft.reason, lang, DIFFERENT),
            });
        }
      }

      // The website may only use other words for it. The model knows some, and gets one more look.
      const searches = round === 0 ? missing.map(({ draft }) => draft.search).filter(Boolean) : [];
      const known = new Set(passages.map(keyOf));
      const wider = searches.length
        ? await gather(site, searches, entries, { after: { passages, prepared } })
        : { passages, prepared };
      const isWider = wider.passages.some((passage) => !known.has(keyOf(passage)));
      for (const { attempt, draft } of missing) {
        const { search } = draft;
        const reason = readable(draft.reason, lang, NOT_MENTIONED);
        if (isWider && search) attempt.fault = { objection: SEARCHED_AGAIN, reason };
        else outcomes.set(attempt.item.id, { result: 'open', status: 'missing', options: [], reason });
      }

      const verdicts = await review(
        written.map(({ attempt: { item }, options }) => ({
          question: item.question,
          options,
          phrasings: item.variants,
        })),
        context,
      );
      for (const [i, { attempt, options, result, reason, entry }] of written.entries()) {
        const { item } = attempt;
        const verdict = verdicts[i];
        if (!verdict?.ok) {
          const problem = verdict?.problem;
          attempt.fault = problem
            ? { objection: problem, reason: readable(problem, lang, UNCONFIRMED) }
            : noReply(item, lang);
          if (entry) attempt.fault.objection = unfit(entry, problem);
        } else if (entry) {
          outcomes.set(item.id, { result: 'prepared', faqId: entry.id });
        } else if (result === 'conflict') {
          outcomes.set(item.id, { result: 'open', status: 'conflict', options, reason });
        } else {
          const [option] = options as [Option];
          const doubt = needsPerson({ question: item.question, ...option, lang }, trust);
          const variants = item.variants.filter(
            (text, at) => verdict.phrasings.includes(at) && isPartOf(item.question, text),
          );
          outcomes.set(
            item.id,
            doubt
              ? { result: 'open', status: 'unsure', options, reason: doubt }
              : { result: 'publish', option, variants },
          );
        }
      }
      open = open.filter(({ item }) => !outcomes.has(item.id));
      ({ passages, prepared } = wider);
    }
    for (const { item, options, fault } of open) {
      outcomes.set(item.id, { result: 'open', status: 'unsure', options, reason: fault!.reason });
    }
    return outcomes;
  };
}

const UNCONFIRMED = { zh: '这个答案没有通过核对。', en: 'This answer did not pass the check.' };
const NOT_MENTIONED = { zh: '网站内容里没有提到。', en: 'Your content does not mention it.' };
const DIFFERENT = { zh: '网站内容里有不同的说法。', en: 'Your content gives different answers.' };
const plain = ({ question }: Item, lang: Lang | undefined, texts: { zh: string; en: string }) =>
  explainsInChinese(question, lang) ? texts.zh : texts.en;

const noReply = (item: Item, lang: Lang | undefined): Fault => ({
  objection:
    'The last answer could not be confirmed. Keep closer to the sources and quote everything it says.',
  reason: plain(item, lang, UNCONFIRMED),
});

/** A person's answer is its own proof. What has to be checked is whether it fits the question. */
const asWritten = ({ question, answer }: FaqRow): Option => ({
  answer,
  evidence: [{ docId: null, title: question, url: null, heading: null, quote: answer }],
});

const unfit = ({ question }: FaqRow, problem = '') =>
  `The owner's answer to "${question}" does not settle this question. ${problem}`.trim();

const SEARCHED_AGAIN =
  'The sources did not say it. Some of those above are new, found with other words. Look again. It can still be missing.';

const unhelpful = (item: Item, answer: string, lang: Lang | undefined): Fault => ({
  objection: `Visitors found this answer unhelpful: "${answer}". Make sure that the new one settles the question right away, completely, and in plain words.`,
  reason: plain(item, lang, {
    zh: '访客觉得原来的答案没有帮助。',
    en: 'Visitors found the earlier answer unhelpful.',
  }),
});

const notMentioned = (item: Item, lang: Lang | undefined) => plain(item, lang, NOT_MENTIONED);

function ownHost(site: Site): (host: string) => boolean {
  const own = [site.baseUrl, ...site.allowedOrigins, ...site.settings.behavior.sources].flatMap((url) => {
    const host = /^https?:\/\/(?:\*\.|www\.)?([^/:]+)/i.exec(url)?.[1];
    return host ? [host.toLowerCase()] : [];
  });
  return (host) => own.some((name) => `.${host.toLowerCase()}`.endsWith(`.${name}`));
}
