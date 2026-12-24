/** Messages that have the same text in another language. */

/**
 * What the visitor reads first, and the original if there is one to look at. A prepared answer is stored with its
 * original, a message of staff with what was made of it. What a question means to the team is not for the visitor.
 */
function readingsOf(turn) {
  const { mode, text, translation } = turn;
  const first = { text, original: '' };
  if (!translation || !translation.text || !['faq', 'extractive', 'human'].includes(mode)) return first;
  return mode === 'human' ? { text: translation.text, original: text } : { text, original: translation.text };
}

/** This text should have been in the visitor's language, and is not. */
const isUntranslated = ({ role, translation }) =>
  role === 'assistant' && !!translation && translation.state === 'failed';

/** Written for this visitor in a language that the content does not have. */
const isTranslated = (turn) => !!turn.lang && !isUntranslated(turn);

/** What is on the screen, and the line below it. */
function readingView(t, turn, wantsOriginal) {
  const { text, original } = readingsOf(turn);
  const isOriginal = wantsOriginal && !!original;
  const says = isUntranslated(turn) ? t.page.untranslated : isOriginal ? '' : `${t.page.translated} · `;
  return {
    text: isOriginal ? original : text,
    line: original || isUntranslated(turn) ? says : '',
    button: original ? (isOriginal ? t.page.showTranslation : t.page.showOriginal) : '',
  };
}

module.exports = { readingsOf, readingView, isTranslated };
