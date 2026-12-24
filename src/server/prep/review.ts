import type { PrepItem } from '../../shared/api.ts';
import type { Ask, AskContext } from './ask.ts';
import type { Documents } from './documents.ts';
import { checkingPrompt, type Verdict } from './prompts.ts';

/**
 * The second look: a new conversation that sees the question, the answer and the quotes, and nothing else. More than one
 * option means that they are said to contradict each other.
 */
export function createReview({ ask, documents }: { ask: Ask; documents: Documents }) {
  return async (
    claims: { question: string; options: PrepItem['options']; phrasings: string[] }[],
    context: AskContext,
  ): Promise<(Verdict | undefined)[]> => {
    if (claims.length === 0) return [];
    const exhibits = claims.map(({ question, options, phrasings }) => ({
      question,
      phrasings,
      versions: options.map(({ answer, evidence }) => ({
        answer,
        passages: evidence.map(({ docId, title, heading, quote }) => {
          const columns = docId && documents.tableHead(docId, quote);
          return { title, section: heading, ...(columns && { columns }), text: quote };
        }),
      })),
    }));
    const verdicts = await ask(checkingPrompt(exhibits, context.lang), context);
    return claims.map((_, i) => verdicts?.find(({ n }) => n === i + 1));
  };
}

export type Review = ReturnType<typeof createReview>;
