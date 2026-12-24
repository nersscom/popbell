import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmEvent, LlmRequest } from '../../../src/server/contracts.ts';
import { reasoningRoom } from '../../../src/server/llm/anthropic.ts';
import { LlmError } from '../../../src/server/llm/http.ts';
import { Meter, mostTokens } from '../../../src/server/llm/meter.ts';

/** 10 tokens in, at most 100 of text out. */
const REQUEST: LlmRequest = {
  system: '十'.repeat(4),
  messages: [{ role: 'user', content: '问'.repeat(6) }],
  maxTokens: 100,
};
const MOST_OUT = 100 + reasoningRoom(REQUEST);
const text = (value: string, more = {}): LlmEvent => ({ type: 'text', text: value, ...more });

describe('Meter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('believes what the service reports', () => {
    const meter = new Meter(REQUEST);
    meter.see(text('很长的回答'));
    meter.see({ type: 'end', tokensIn: 12, tokensOut: 7, stopReason: 'end' });
    vi.advanceTimersByTime(60_000);
    expect(meter.total()).toEqual({ tokensIn: 12, tokensOut: 7 });
  });

  it('adds up the pieces of an answer that was stopped', () => {
    const meter = new Meter(REQUEST);
    for (const piece of ['ab', 'cd', '好']) meter.see(text(piece));
    expect(meter.total()).toEqual({ tokensIn: 10, tokensOut: 2 });
  });

  it('counts a silent model by the time it had, up to the most it can write', () => {
    const meter = new Meter(REQUEST);
    vi.advanceTimersByTime(2000);
    expect(meter.total()).toEqual({ tokensIn: 10, tokensOut: 400 });
    vi.advanceTimersByTime(600_000);
    expect(meter.total()).toEqual({ tokensIn: 10, tokensOut: MOST_OUT });
    expect(mostTokens(REQUEST)).toBe(10 + MOST_OUT);
  });

  it('counts reasoning that the service does not show', () => {
    const meter = new Meter(REQUEST);
    meter.see(text('', { tokensOut: 50, hidden: 300 }));
    vi.advanceTimersByTime(1000);
    expect(meter.total().tokensOut).toBe(250);
    vi.advanceTimersByTime(60_000);
    expect(meter.total().tokensOut).toBe(350);
  });

  it('counts nothing for a request that was refused, and the full time for one that broke off', () => {
    const refused = new Meter(REQUEST);
    const broken = new Meter(REQUEST);
    vi.advanceTimersByTime(1000);
    refused.failed(new LlmError('Bad key', '', { status: 401, free: true }));
    broken.failed(new LlmError('Gone', '', { retryable: true }));
    expect(refused.total()).toEqual({ tokensIn: 0, tokensOut: 0 });
    expect(broken.total()).toEqual({ tokensIn: 10, tokensOut: 200 });
  });
});
