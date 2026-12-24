import type { Lang, PrepDecision, PrepItem } from '../../shared/api.ts';
import { redactPii } from '../../shared/redact.ts';
import { weight } from '../chat/question.ts';
import { HttpError, type Prep, type Services } from '../contracts.ts';
import type { Ask } from './ask.ts';
import { explainsInChinese, isPartOf, keepsWords, lostContent, stillSaid } from './check.ts';
import { type Item, type Items, isOpen, offer, phrasingsOf } from './items.ts';
import type { Meanings } from './meaning.ts';
import { cleanQuestion, phrasingPrompt } from './prompts.ts';

const MAX_WORDS = 5_000;
/** Longer texts are complete sentences already. */
const SHORT = 200;
/** The owner is looking at the page. Without a quick reply the words are published as they were typed. */
const PHRASING_MS = 20_000;
/** Answers by staff that wait to be confirmed. */
const MAX_LEARNED = 200;
const MAX_LEARNED_ANSWER = 2_000;

/** What people decide. None of it needs a model. */
export function createDecisions(deps: {
  log: Services['log'];
  sites: Services['sites'];
  knowledge: Services['knowledge'];
  items: Items;
  meanings: Meanings;
  ask: Ask;
  hasModel(): boolean;
  /** The language the owner of this website reads, as far as it is known. */
  langOf(siteId: string): Lang | undefined;
}) {
  const { log, sites, knowledge, items, meanings, ask, hasModel, langOf } = deps;
  const closing = new AbortController();

  function find(itemId: string): Item {
    const item = items.get(itemId);
    if (!item) throw new HttpError(404, 'not_found', 'This question does not exist');
    return item;
  }

  /** The person's words as a sentence, and the other ways to ask that it answers too. */
  async function phrase(item: Item, words: string, isChoice: boolean) {
    const asTyped = { answer: words, variants: [] as string[] };
    const site = sites.get(item.siteId);
    const isComplete = isChoice || words.length > SHORT || words.includes('\n');
    if (!site || !hasModel() || (isComplete && item.variants.length === 0)) return asTyped;
    try {
      const phrased = await ask(phrasingPrompt(item.question, words, item.variants), {
        site,
        signal: AbortSignal.any([closing.signal, AbortSignal.timeout(PHRASING_MS)]),
        spent() {},
      });
      if (!phrased) return asTyped;
      const variants = item.variants.filter(
        (text, i) => phrased.phrasings.includes(i) && isPartOf(item.question, text),
      );
      const isFaithful = !isComplete && keepsWords(item.question, words, phrased.sentence);
      return { answer: isFaithful ? phrased.sentence : words, variants };
    } catch (err) {
      log.info('prep: published a decision without the model', { reason: (err as Error).message });
      return asTyped;
    }
  }

  return {
    async settle(itemId: string, { option, answer }: PrepDecision): Promise<PrepItem> {
      const asked = find(itemId);
      if ((option === undefined) === (answer === undefined)) {
        throw new HttpError(400, 'bad_request', 'Send either an option or an answer');
      }
      const isChoice = option !== undefined;
      const words = isChoice ? items.toPublic(asked).options[option]?.answer : answer?.trim();
      if (!words)
        throw new HttpError(400, 'bad_request', isChoice ? 'There is no such option' : 'answer is required');
      if (isChoice && lostContent(words)) {
        throw new HttpError(
          400,
          'bad_request',
          'The code in this option is missing. Write the answer yourself.',
        );
      }
      if (words.length > MAX_WORDS) {
        throw new HttpError(400, 'bad_request', `answer is longer than ${MAX_WORDS} characters`);
      }
      const phrased = await phrase(asked, words, isChoice);

      // A run may have changed it, or someone may have deleted it meanwhile.
      const item = find(itemId);
      const theirs = items
        .faqs(item.siteId)
        .find(
          (entry) =>
            entry.origin === 'person' &&
            phrasingsOf(entry).some((text) => meanings.same(text, item.question)),
        );
      if (theirs && theirs.id !== item.faqId) {
        items.withdraw(item);
        item.faqId = theirs.id;
      }
      const evidence = items.toPublic(asked).options.find((one) => one.answer === words)?.evidence ?? [];
      items.publish(item, {
        ...phrased,
        evidence: stillSaid({ question: item.question, answer: phrased.answer, before: words, evidence }),
        origin: 'person',
      });
      knowledge.bumpVersion(item.siteId);
      return items.toPublic(item);
    },

    setIgnored(itemId: string, isIgnored: boolean): PrepItem {
      const item = find(itemId);
      if (isIgnored === (item.status === 'ignored')) return items.toPublic(item);
      if (isIgnored) {
        item.status = 'ignored';
        item.step = null;
        if (items.withdraw(item)) knowledge.bumpVersion(item.siteId);
      } else {
        const { faqId, options } = item;
        const isAnswered = items.faqs(item.siteId).some(({ id }) => id === faqId);
        item.status = isAnswered
          ? 'answered'
          : options.length > 1
            ? 'conflict'
            : options.length === 1
              ? 'unsure'
              : 'missing';
        item.step = isAnswered ? null : 'answer';
        item.reason = '';
      }
      item.updatedAt = Date.now();
      items.save(item);
      return items.toPublic(item);
    },

    learn(siteId: string, input: Parameters<Prep['learn']>[1]): void {
      const site = sites.get(siteId);
      const question = cleanQuestion(
        site?.settings.privacy.redactPii ? redactPii(input.question) : input.question,
      );
      const answer = input.answer.trim().slice(0, MAX_LEARNED_ANSWER);
      if (!site || !answer || weight(question) < 2) return;
      const all = items.all(siteId);
      const known = items.find(all, question);
      const options = [{ answer, evidence: [] }];
      const reason = explainsInChinese(question, langOf(siteId))
        ? '人工客服在对话中这样回答过，确认后就会自动回答。'
        : 'Your staff answered this in a conversation. Confirm it, and it is answered automatically.';
      if (!known) {
        if (all.filter((item) => item.origin === 'live' && isOpen(item)).length >= MAX_LEARNED) return;
        items.add(siteId, { question, origin: 'live', status: 'unsure', asked: 1, options, reason });
      } else if (isOpen(known)) {
        if (known.status !== 'conflict') known.reason = reason;
        offer(known, options);
        known.asked++;
        known.updatedAt = Date.now();
        items.save(known);
      }
    },

    close: () => closing.abort(),
  };
}
