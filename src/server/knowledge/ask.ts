import type { Guard, Llm, LlmEvent, LlmRequest, Site } from '../contracts.ts';
import { Meter, mostTokens } from '../llm/meter.ts';
import { withDeadline } from './deadline.ts';

export interface Answer {
  text: string;
  /** Null when the model ended without a word about it. */
  stopReason: Extract<LlmEvent, { type: 'end' }>['stopReason'] | null;
}

/**
 * One question to the model, paid for with today's tokens for preparing: they are reserved before it starts and settled
 * however it ends. Null when there are not enough left.
 */
export async function ask(
  { llm, guard }: { llm: Llm; guard: Pick<Guard, 'reserveTokens'> },
  site: Site,
  request: LlmRequest,
  { timeoutMs, stop }: { timeoutMs: number; stop: AbortSignal },
): Promise<Answer | null> {
  const settle = guard.reserveTokens(site, mostTokens(request), 'prep');
  if (!settle) return null;
  const meter = new Meter(request);
  const answer: Answer = { text: '', stopReason: null };
  const signal = AbortSignal.any([stop, AbortSignal.timeout(timeoutMs)]);
  const receive = async () => {
    for await (const event of llm.stream(request, signal)) {
      meter.see(event);
      if (event.type === 'text') answer.text += event.text;
      else {
        answer.stopReason = event.stopReason;
        return;
      }
    }
  };
  try {
    await withDeadline(receive(), timeoutMs + 1000, stop);
    return answer;
  } catch (err) {
    meter.failed(err);
    throw err;
  } finally {
    const { tokensIn, tokensOut } = meter.total();
    settle(tokensIn + tokensOut);
  }
}
