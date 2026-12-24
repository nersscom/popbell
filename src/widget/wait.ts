import type { Turn } from './conversation.ts';

/** Most answers begin sooner. The server, too, gives a model this long before it tries the next one. */
export const SLOW_MS = 8000;
/** Now the visitor should hear what else they can do. The server may go on for more than two minutes. */
export const LONG_MS = 20_000;
/** Between two pieces of a text there is usually much less. */
export const STALL_MS = 2500;
/** Shorter than this a text cannot be read: several in a row would only flicker. */
export const HOLD_MS = 500;
/** What is over sooner is not worth interrupting a screen reader for. */
export const SAY_MS = 1000;

/**
 * What the visitor is waiting for. preparing: the server is at work, and has not said at what. stalled: the text has
 * begun, and nothing has been added for a while.
 */
export type Phase =
  | 'sending'
  | 'verifying'
  | 'searching'
  | 'reading'
  | 'thinking'
  | 'preparing'
  | 'reconnecting'
  | 'slow'
  | 'long'
  | 'stalled';

type Watched = Pick<Turn, 'status' | 'stage' | 'text' | 'sources'>;

/** `quietMs`: since the question, or since the last piece of text. */
export function phaseOf({ status, stage, text, sources }: Watched, quietMs: number): Phase | null {
  if (status !== 'streaming') return null;
  // Without a connection nobody can say that the answer is still being written.
  if (stage === 'reconnecting') return stage;
  if (text) return quietMs >= STALL_MS ? 'stalled' : null;
  if (quietMs >= LONG_MS) return 'long';
  if (quietMs >= SLOW_MS) return 'slow';
  if (stage === 'writing') return 'thinking';
  if (stage === 'searching' && sources?.length) return 'reading';
  return stage ?? 'preparing';
}

export interface Wait {
  /** What to show now. Looks again by itself as long as there is something to wait for. */
  look(): Phase | null;
  /** Nobody is looking: no more timers until the next look(). The time goes on. */
  rest(): void;
}

/** `changed`: look() has something else to say. `say` is for screen readers and gets each phase once. */
export function createWait(turn: Watched, changed: () => void, say: (phase: Phase) => void): Wait {
  let quietSince = performance.now();
  let length = turn.text.length;
  let isOver = false;
  let phase: Phase | null = null;
  let phaseSince = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const said = new Set<Phase>();
  const rest = () => clearTimeout(timer);

  return {
    rest,
    look() {
      rest();
      const now = performance.now();
      const wasOver = isOver;
      isOver = turn.status !== 'streaming';
      // An answer that is tried again starts anew, and so does the wait after each piece.
      if (turn.text.length !== length || wasOver) quietSince = now;
      length = turn.text.length;
      const quiet = now - quietSince;
      const next = phaseOf(turn, quiet);
      const age = now - phaseSince;
      const isHeld = !!phase && !!next && next !== phase && !turn.text && age < HOLD_MS;
      if (next !== phase && !isHeld) {
        phase = next;
        phaseSince = now;
      }
      if (isOver || document.hidden) return phase;

      const steps = turn.text ? [STALL_MS] : [SLOW_MS, LONG_MS];
      const waits = steps.map((step) => step - quiet);
      if (isHeld) waits.push(HOLD_MS - age);
      if (phase && !said.has(phase)) {
        const left = said.size ? SAY_MS - (now - phaseSince) : 0;
        if (left <= 0) {
          said.add(phase);
          say(phase);
        } else waits.push(left);
      }
      const due = waits.filter((ms) => ms > 0);
      if (due.length) timer = setTimeout(changed, Math.ceil(Math.min(...due)));
      return phase;
    },
  };
}
