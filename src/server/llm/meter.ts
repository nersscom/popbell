import type { LlmEvent, LlmRequest } from '../contracts.ts';
import { reasoningRoom } from './anthropic.ts';
import { LlmError } from './http.ts';
import type { LlmProgress } from './index.ts';
import { promptTokens, tokenWeight } from './tokens.ts';

/** About as fast as models write. Bounds the cost of reasoning that nobody saw. */
const MAX_TOKENS_PER_SECOND = 200;

const mostOut = (request: LlmRequest) => request.maxTokens + reasoningRoom(request);

/** The most that a request can cost. Reserve it before the request starts. */
export const mostTokens = (request: LlmRequest) => promptTokens(request) + mostOut(request);

/**
 * Counts what a request costs. One that is stopped or breaks off is paid for as well, although nobody reports its
 * usage. Create it when the request starts.
 */
export class Meter {
  private readonly longest: number;
  private readonly startedAt = Date.now();
  private tokensIn: number;
  private tokensOut = 0;
  private visible = 0;
  /** What the model may have written unseen. Until its first sign of life that can be everything. */
  private hidden: number;
  private isReported = false;

  constructor(request: LlmRequest) {
    this.longest = mostOut(request);
    this.hidden = this.longest;
    this.tokensIn = promptTokens(request);
  }

  see(event: LlmEvent): void {
    if (event.type === 'end') {
      ({ tokensIn: this.tokensIn, tokensOut: this.tokensOut } = event);
      this.isReported = true;
      return;
    }
    this.visible += tokenWeight(event.text);
    const { tokensOut = Math.ceil(this.visible), hidden = 0 } = event as LlmProgress;
    this.tokensOut = tokensOut;
    this.hidden = hidden;
  }

  failed(err: unknown): void {
    if (err instanceof LlmError && err.free) this.tokensIn = this.hidden = 0;
  }

  /** Once the request has ended, in whatever way. */
  total(): { tokensIn: number; tokensOut: number } {
    const { tokensIn, tokensOut, longest } = this;
    if (this.isReported) return { tokensIn, tokensOut };
    const seconds = (Date.now() - this.startedAt) / 1000;
    const unseen = Math.min(this.hidden, Math.ceil(seconds * MAX_TOKENS_PER_SECOND));
    return { tokensIn, tokensOut: Math.max(tokensOut, Math.min(longest, tokensOut + unseen)) };
  }
}
