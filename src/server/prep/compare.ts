import type { Services } from '../contracts.ts';
import type { Ask, AskContext } from './ask.ts';
import { readable } from './check.ts';
import type { FaqRow, Item, Items } from './items.ts';
import { comparingPrompt } from './prompts.ts';
import type { Review } from './review.ts';

/** About 8000 tokens. In longer lists models overlook things. */
const AT_ONCE = 100;
const DIFFERS = {
  zh: '这个答案和另一个答案说法不一致。',
  en: 'This answer contradicts another one.',
};

interface Listed {
  item: Item;
  entry: Pick<FaqRow, 'question' | 'answer' | 'evidence'>;
  /** Only what the model has published can be taken back. */
  isOurs: boolean;
}

/**
 * Finds published answers that contradict each other, or one side of a contradiction that waits for the owner. Most are
 * noticed when an answer is written, but not when no search brings the pages together, such as an old translation.
 * Returns how many were taken back.
 */
export function createComparison(deps: {
  ask: Ask;
  items: Items;
  review: Review;
  knowledge: Pick<Services['knowledge'], 'bumpVersion'>;
}) {
  const { ask, items, review, knowledge } = deps;

  return async function compare(context: AskContext): Promise<number> {
    const { id: siteId, name: siteName } = context.site;
    const entries = new Map(items.faqs(siteId).map((entry) => [entry.id, entry]));
    const listed = items
      .all(siteId)
      .flatMap((item): Listed[] => {
        if (item.status === 'conflict') {
          return item.options.map((option) => ({
            item,
            entry: { question: item.question, ...option },
            isOurs: false,
          }));
        }
        const entry = entries.get(item.faqId ?? '');
        return item.status === 'answered' && entry?.enabled
          ? [{ item, entry, isOurs: entry.origin === 'ai' }]
          : [];
      })
      // An answer by a person can serve several questions.
      .filter(({ entry }, i, all) => all.findIndex((other) => other.entry === entry) === i)
      .sort((a, b) => a.item.topic.localeCompare(b.item.topic));
    let withdrawn = 0;
    for (let i = 0; i < listed.length; i += AT_ONCE) {
      const part = listed.slice(i, i + AT_ONCE);
      const pairs = await ask(
        comparingPrompt(
          siteName,
          part.map(({ entry }) => entry),
          context.lang,
        ),
        context,
      );
      const suspects = (pairs ?? []).flatMap(({ a, b, difference }) => {
        const [first, second] = [part[a - 1]!, part[b - 1]!];
        return first.isOurs || second.isOurs ? [{ first, second, difference }] : [];
      });
      const verdicts = await review(
        suspects.map(({ first, second }) => ({
          question: first.entry.question,
          options: [first.entry, second.entry],
          phrasings: [],
        })),
        context,
      );
      for (const [k, { first, second, difference }] of suspects.entries()) {
        if (!verdicts[k]?.ok) continue;
        for (const one of [first, second])
          if (one.isOurs && takeBack(one, readable(difference, context.lang, DIFFERS))) withdrawn++;
      }
    }
    if (withdrawn > 0) knowledge.bumpVersion(siteId);
    return withdrawn;
  };

  /** Leaves the decision to the owner. Each question keeps its own answer, because the other one may not fit it. */
  function takeBack({ item: { id }, entry: { answer, evidence } }: Listed, difference: string): boolean {
    const item = items.get(id);
    if (item?.status !== 'answered' || !items.withdraw(item)) return false;
    Object.assign(item, { status: 'unsure', options: [{ answer, evidence }], reason: difference });
    item.updatedAt = Date.now();
    items.save(item);
    return true;
  }
}
