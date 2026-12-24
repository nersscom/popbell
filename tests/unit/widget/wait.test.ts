import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Turn } from '../../../src/widget/conversation.ts';
import {
  createWait,
  HOLD_MS,
  LONG_MS,
  type Phase,
  phaseOf,
  SLOW_MS,
  STALL_MS,
} from '../../../src/widget/wait.ts';

type Watched = Pick<Turn, 'status' | 'stage' | 'text' | 'sources'>;
const source = { n: 1, title: 'Pricing', url: null, heading: null, snippet: '' };
const turnOf = (over: Partial<Watched> = {}): Watched => ({ status: 'streaming', text: '', ...over });

const page = { hidden: false };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', page);
  page.hidden = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Looks whenever the wait asks for it, as the answer does, and writes down what there is to see and to hear. */
function watch(turn: Watched) {
  const seen: (Phase | null)[] = [];
  const said: Phase[] = [];
  const look = () => {
    const phase = wait.look();
    if (phase !== seen.at(-1)) seen.push(phase);
  };
  const wait = createWait(turn, look, (phase) => said.push(phase));
  look();
  const set = (next: Partial<Watched>) => {
    Object.assign(turn, next);
    look();
  };
  return { seen, said, look, set, rest: wait.rest };
}

describe('what the visitor waits for', () => {
  it.each<[Partial<Watched>, number, Phase | null]>([
    [{ stage: 'sending' }, 0, 'sending'],
    [{ stage: 'verifying' }, 0, 'verifying'],
    [{ stage: 'searching' }, 0, 'searching'],
    [{ stage: 'searching', sources: [source] }, 0, 'reading'],
    [{ stage: 'writing', sources: [source] }, 0, 'thinking'],
    // After a change of page nobody knows what the server is doing.
    [{}, 0, 'preparing'],
    [{ stage: 'writing' }, SLOW_MS, 'slow'],
    [{ stage: 'writing' }, LONG_MS, 'long'],
    [{ stage: 'reconnecting' }, LONG_MS, 'reconnecting'],
    [{ text: 'Yes' }, STALL_MS - 1, null],
    [{ text: 'Yes' }, STALL_MS, 'stalled'],
    [{ text: 'Yes', stage: 'reconnecting' }, 0, 'reconnecting'],
    [{ text: 'Yes', status: 'done' }, LONG_MS, null],
    [{ status: 'stopped' }, LONG_MS, null],
    [{ status: 'error' }, LONG_MS, null],
  ])('%j after %i ms: %s', (turn, quiet, phase) => {
    expect(phaseOf(turnOf(turn), quiet)).toBe(phase);
  });
});

describe('waiting', () => {
  it('begins at once and says each thing once', () => {
    const { seen, said, set } = watch(turnOf({ stage: 'sending' }));
    expect([seen, said]).toEqual([['sending'], ['sending']]);
    vi.advanceTimersByTime(HOLD_MS);
    set({ stage: 'writing' });
    // Read out only after it has stood for a while.
    expect(said).toEqual(['sending']);
    vi.advanceTimersByTime(60_000);
    expect(seen).toEqual(['sending', 'thinking', 'slow', 'long']);
    expect(said).toEqual(seen);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not flicker when one thing follows the other quickly', () => {
    const { seen, set } = watch(turnOf({ stage: 'sending' }));
    vi.advanceTimersByTime(50);
    set({ stage: 'searching' });
    vi.advanceTimersByTime(50);
    set({ stage: 'writing' });
    expect(seen).toEqual(['sending']);
    vi.advanceTimersByTime(HOLD_MS);
    expect(seen).toEqual(['sending', 'thinking']);
  });

  it('is over with the first word, and shows when the text stops coming', () => {
    const { seen, said, set } = watch(turnOf({ stage: 'sending' }));
    set({ stage: undefined, text: 'Yes' });
    expect(seen).toEqual(['sending', null]);
    vi.advanceTimersByTime(STALL_MS - 1);
    set({ text: 'Yes, you' });
    vi.advanceTimersByTime(STALL_MS - 1);
    expect(seen).toEqual(['sending', null]);
    vi.advanceTimersByTime(1);
    set({ text: 'Yes, you can' });
    vi.advanceTimersByTime(STALL_MS + 5000);
    expect(seen).toEqual(['sending', null, 'stalled', null, 'stalled']);
    expect(said).toEqual(['sending', 'stalled']);
    set({ text: 'Yes, you can.', status: 'done' });
    expect(seen.at(-1)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stopped', 'error'] as const)('leaves no timer behind when the answer is %s', (status) => {
    const { seen, set } = watch(turnOf({ stage: 'writing' }));
    set({ status, stage: undefined });
    expect(seen).toEqual(['thinking', null]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rests while nobody looks, and is right afterwards', () => {
    const { seen, said, look, rest } = watch(turnOf({ stage: 'writing' }));
    rest();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(LONG_MS);
    expect(seen).toEqual(['thinking']);
    page.hidden = true;
    look();
    expect(vi.getTimerCount()).toBe(0);
    expect(said).toEqual(['thinking']);
    page.hidden = false;
    look();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual(['thinking', 'long']);
    expect(said).toEqual(['thinking', 'long']);
  });

  it('counts anew when a failed answer is tried again', () => {
    const { seen, set } = watch(turnOf({ stage: 'writing' }));
    vi.advanceTimersByTime(LONG_MS);
    set({ status: 'error', stage: undefined });
    vi.advanceTimersByTime(LONG_MS);
    set({ status: 'streaming', stage: 'reconnecting' });
    vi.advanceTimersByTime(HOLD_MS);
    set({ stage: undefined });
    expect(seen.slice(-3)).toEqual([null, 'reconnecting', 'preparing']);
  });
});

it('follows the same rules in the mini program', async () => {
  const { createRequire } = await import('node:module');
  const load = createRequire(import.meta.url);
  const mini = load('../../../integrations/wechat-miniprogram/popbell/lib/wait.js');
  const stages = [undefined, 'sending', 'verifying', 'searching', 'writing', 'reconnecting'] as const;
  for (const stage of stages)
    for (const status of ['streaming', 'done'] as const)
      for (const text of ['', 'Yes'])
        for (const sources of [undefined, [source]])
          for (const quiet of [0, STALL_MS, SLOW_MS, LONG_MS]) {
            const turn = { stage, status, text, sources };
            expect(mini.phaseOf(turn, quiet), JSON.stringify([turn, quiet])).toBe(phaseOf(turn, quiet) ?? '');
          }
});
