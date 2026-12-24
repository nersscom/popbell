/** Answers are typed at up to 300 tokens a second, ready ones like those the model is still writing. */
const TOKENS_PER_MS = 0.3;
/** A longer text than this is typed faster, so that nobody waits for words that are already here. */
const LONGEST_MS = 3000;
/** Chinese, Japanese and Korean take about a token per character, other scripts one for three or four. */
const DENSE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const tokens = (char: string) => (DENSE.test(char) ? 1 : 0.3);

/**
 * How much of the received text to show next. While the model is writing (`isWriting`), text arrives in bursts:
 * catching up exponentially spreads each one over a few frames and stays within about a tenth of a second of the
 * network.
 */
export function nextLength(text: string, shown: number, elapsedMs: number, isWriting: boolean): number {
  const backlog = text.length - shown;
  if (backlog <= 0) return text.length;
  // Counting every character of a long text in every frame would be a waste: the average is close enough.
  const hurry = Math.max(1, (backlog * tokens(text[shown]!)) / TOKENS_PER_MS / LONGEST_MS);
  let budget = elapsedMs * TOKENS_PER_MS * hurry;
  let next = shown;
  while (next < text.length && budget > 0) budget -= tokens(text[next++]!);
  if (isWriting) {
    const step = Math.max(backlog * (1 - Math.exp(-elapsedMs / 120)), elapsedMs * 0.05);
    next = Math.min(next, shown + Math.ceil(step));
  }
  const code = text.charCodeAt(next);
  // Never cut a surrogate pair in half.
  return code >= 0xdc00 && code <= 0xdfff ? next + 1 : next;
}
