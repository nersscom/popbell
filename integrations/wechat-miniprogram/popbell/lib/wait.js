/** The same times and rules as in the website widget (src/widget/wait.ts). */
const SLOW_MS = 8000;
const LONG_MS = 20000;
const STALL_MS = 2500;
const HOLD_MS = 500;
const SAY_MS = 1000;

/**
 * What the visitor is waiting for. preparing: the server is at work, and has not said at what. stalled: the text has
 * begun, and nothing has been added for a while. `quietMs`: since the question, or since the last piece of text.
 */
function phaseOf({ status, stage, text, sources }, quietMs) {
  if (status !== 'streaming') return '';
  // Without a connection nobody can say that the answer is still being written.
  if (stage === 'reconnecting') return stage;
  if (text) return quietMs >= STALL_MS ? 'stalled' : '';
  if (quietMs >= LONG_MS) return 'long';
  if (quietMs >= SLOW_MS) return 'slow';
  if (stage === 'writing') return 'thinking';
  if (stage === 'searching' && sources && sources.length) return 'reading';
  return stage || 'preparing';
}

/**
 * `look(turn)` returns the phase to show, the phase that a screen reader should hear now (each one once), and after
 * how many milliseconds to look again, 0 for never. It has no timers of its own.
 */
function createWait() {
  let quietSince = Date.now();
  let length = -1;
  let isOver = false;
  let phase = '';
  let phaseSince = 0;
  const said = new Set();

  return {
    look(turn) {
      const now = Date.now();
      const wasOver = isOver;
      isOver = turn.status !== 'streaming';
      // An answer that is tried again starts anew, and so does the wait after each piece.
      if ((length >= 0 && turn.text.length !== length) || wasOver) quietSince = now;
      length = turn.text.length;
      const quiet = now - quietSince;
      const next = phaseOf(turn, quiet);
      const age = now - phaseSince;
      // Several texts in a row that nobody can read would only flicker.
      const isHeld = !!phase && !!next && next !== phase && !turn.text && age < HOLD_MS;
      if (next !== phase && !isHeld) {
        phase = next;
        phaseSince = now;
      }
      if (isOver) return { phase, say: '', next: 0 };

      let say = '';
      const waits = (turn.text ? [STALL_MS] : [SLOW_MS, LONG_MS]).map((step) => step - quiet);
      if (isHeld) waits.push(HOLD_MS - age);
      if (phase && !said.has(phase)) {
        const left = said.size ? SAY_MS - (now - phaseSince) : 0;
        if (left <= 0) {
          said.add(phase);
          say = phase;
        } else waits.push(left);
      }
      const due = waits.filter((ms) => ms > 0);
      return { phase, say, next: due.length ? Math.min(...due) : 0 };
    },
  };
}

module.exports = { createWait, phaseOf };
