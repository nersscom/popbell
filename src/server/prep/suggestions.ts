import { type Db, tx } from '../db/index.ts';
import { HAN, MAX_QUESTIONS, sameQuestion, UNSAFE } from '../knowledge/questions.ts';
import { isSameScript } from './check.ts';
import type { Items } from './items.ts';

const MAX_CHARS = 24;
const MAX_LATIN_CHARS = 70;

/**
 * Offers on each page the questions that it answers, once they have a checked answer: visitors who pick one get that
 * answer at once, and it costs nothing. What an administrator has chosen for a page stays. The words of a visitor are
 * shown to others only after a person has confirmed them.
 */
export function createSuggestions(db: Db, items: Items) {
  const pages = db.prepare(
    'SELECT id, suggestions, substr(content, 1, 2000) AS text FROM documents WHERE site_id = ? AND own_suggestions = 0',
  );
  const save = db.prepare('UPDATE documents SET suggestions = ? WHERE id = ?');

  return function refresh(siteId: string): void {
    const entries = new Map(items.faqs(siteId).map((entry) => [entry.id, entry]));
    const unanswered: string[] = [];
    const byPage = new Map<string, { question: string; topic: string }[]>();
    const wanted = items
      .all(siteId)
      .sort(
        (a, b) => b.importance - a.importance || b.asked - a.asked || a.question.length - b.question.length,
      );
    for (const { status, question: asked, origin, topic, foundIn, faqId } of wanted) {
      const entry = entries.get(faqId ?? '');
      // Also those from conversations with staff.
      const isStrangers = origin !== 'document' && entry?.origin !== 'person';
      if (status !== 'answered' || !entry?.enabled || isStrangers) {
        unanswered.push(asked);
        continue;
      }
      const { question } = entry;
      if ([...question].length > (HAN.test(question) ? MAX_CHARS : MAX_LATIN_CHARS)) continue;
      if (!/[?？]$/.test(question) || UNSAFE.test(question)) continue;
      const proof = entry.evidence.map(({ docId }) => docId);
      for (const docId of new Set(proof.length ? proof : foundIn.map(({ doc }) => doc))) {
        if (docId) byPage.set(docId, [...(byPage.get(docId) ?? []), { question, topic }]);
      }
    }
    tx(db, () => {
      for (const row of pages.all(siteId) as { id: string; suggestions: string; text: string }[]) {
        const known = (JSON.parse(row.suggestions) as string[]).filter(
          (text) => !unanswered.some((other) => sameQuestion(other, text)),
        );
        // The answer to a Chinese question can come from an English page, whose visitors want English ones.
        const prepared = (byPage.get(row.id) ?? []).filter(({ question }) =>
          isSameScript(row.text, question),
        );
        const list: string[] = [];
        for (const text of [...inTurns(prepared), ...known]) {
          if (list.length === MAX_QUESTIONS) break;
          if (!list.some((other) => sameQuestion(other, text))) list.push(text);
        }
        const next = JSON.stringify(list);
        if (next !== row.suggestions) save.run(next, row.id);
      }
    });
  };
}

/** One question of every topic first, so that a page does not offer the same thing five times. */
function inTurns(questions: { question: string; topic: string }[]): string[] {
  const seen = new Map<string, number>();
  return questions
    .map(({ question, topic }) => {
      const turn = seen.get(topic) ?? 0;
      seen.set(topic, turn + 1);
      return { question, turn };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ question }) => question);
}
