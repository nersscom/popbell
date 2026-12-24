import { setTimeout as sleep } from 'node:timers/promises';
import type { Lang } from '../../shared/api.ts';
import type { LlmRequest, Services, Site } from '../contracts.ts';
import { readJsonAnswer } from '../llm/complete.ts';
import { LlmError } from '../llm/http.ts';
import { Meter, mostTokens } from '../llm/meter.ts';
import type { Prompt } from './prompts.ts';

/** Visitors' questions go to the same service, so preparing never takes more than this. */
const CALLS = 3;
const TURN_MS = 100;
const CALM_MS = 60_000;
/** An overloaded service recovers in seconds, a restarted one in minutes. */
const PAUSES = [2_000, 15_000, 60_000, 180_000];
const MAX_PAUSE = 10 * 60_000;

/** Today's tokens for preparing are used up. */
export class OutOfTokens extends Error {}

export interface AskContext {
  site: Site;
  signal: AbortSignal;
  /** The language of the owner's console, in which reasons are written. Unknown for runs from before it was stored. */
  lang?: Lang | undefined;
  /** Receives the tokens of every call, also of failed ones. */
  spent(tokens: number): void;
}

export type Ask = <T>(prompt: Prompt<T>, context: AskContext) => Promise<T | null>;

/** Calls the model: a few at a time, within the daily tokens, and patient with a service that is down. */
export function createAsk(
  deps: Pick<Services, 'llm' | 'guard' | 'log'> & { pauses?: number[] | undefined },
): Ask {
  const { llm, guard, log, pauses = PAUSES } = deps;
  let underWay = 0;
  /** After a failed call: the service may be overloaded, and visitors need it too. */
  let oneAtATimeUntil = 0;
  const room = () => (llm.crowded?.() || Date.now() < oneAtATimeUntil ? 1 : CALLS);
  /** Calls under way for each site, and who waits for what they have reserved but do not need. */
  const running = new Map<string, { calls: number; waiting: (() => void)[] }>();

  async function reserve(site: Site, estimate: number, signal: AbortSignal): Promise<(used: number) => void> {
    for (;;) {
      signal.throwIfAborted();
      const settle = guard.reserveTokens(site, estimate, 'prep');
      const others = running.get(site.id) ?? { calls: 0, waiting: [] };
      if (settle) {
        others.calls++;
        running.set(site.id, others);
        return (used) => {
          settle(used);
          if (--others.calls === 0) running.delete(site.id);
          for (const wake of others.waiting.splice(0)) wake();
        };
      }
      if (others.calls === 0) throw new OutOfTokens();
      await new Promise<void>((resolve) => others.waiting.push(resolve));
    }
  }

  /** One request. Its cost is reserved before it starts and settled however it ends. */
  async function call(request: LlmRequest, { signal, spent }: AskContext, settle: (used: number) => void) {
    const meter = new Meter(request);
    let text = '';
    try {
      for await (const event of llm.stream(request, signal)) {
        meter.see(event);
        if (event.type === 'text') text += event.text;
      }
    } catch (err) {
      meter.failed(err);
      throw err;
    } finally {
      const { tokensIn, tokensOut } = meter.total();
      settle(tokensIn + tokensOut);
      if (tokensIn + tokensOut > 0) spent(tokensIn + tokensOut);
    }
    return text;
  }

  async function patiently(request: LlmRequest, context: AskContext): Promise<string> {
    const { site, signal } = context;
    for (let tries = 0; ; tries++) {
      signal.throwIfAborted();
      while (underWay >= room()) await sleep(TURN_MS, undefined, { signal });
      underWay++;
      let wait: number;
      try {
        return await call(request, context, await reserve(site, mostTokens(request), signal));
      } catch (err) {
        signal.throwIfAborted();
        // A refused key or an unknown model stays that way. Everything else may be an outage.
        const mayRecover = err instanceof LlmError && (err.retryable || err.status === 0);
        if (mayRecover) oneAtATimeUntil = Date.now() + CALM_MS;
        const pause = request.think ? pauses[tries] : undefined;
        if (!mayRecover || pause === undefined || err.retryAfterMs > MAX_PAUSE) throw err;
        wait = Math.max(pause, err.retryAfterMs);
      } finally {
        underWay--;
      }
      await sleep(wait, undefined, { signal });
    }
  }

  return async (prompt, context) => {
    const request: LlmRequest = {
      use: 'prep',
      think: !prompt.quick,
      system: prompt.system,
      messages: [{ role: 'user', content: prompt.prompt }],
      maxTokens: prompt.maxTokens,
      json: prompt.json,
    };
    // Models fail to keep to a format now and then, but rarely twice.
    for (let tries = prompt.quick ? 1 : 0; tries < 2; tries++) {
      const text = await patiently(request, context);
      const value = prompt.read(readJsonAnswer(text) ?? readCutJson(text));
      if (value !== null) return value;
      log.warn('prep: the model did not answer in the expected form', {
        asked: prompt.json.name,
        chars: text.length,
      });
    }
    return null;
  };
}

/** The complete part of a JSON answer that ended early, for example at the length limit. */
export function readCutJson(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  const open: string[] = [];
  /** Where an entry of a list ended, and what was still open there. */
  let end = 0;
  let closing = '';
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '\\') i++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') open.push(char === '{' ? '}' : ']');
    else if (char === '}' || char === ']') {
      open.pop();
      if (open.at(-1) === ']' && open.length === 2) {
        end = i + 1;
        closing = open.toReversed().join('');
      }
    }
  }
  if (end === 0) return undefined;
  try {
    return JSON.parse(text.slice(start, end) + closing);
  } catch {
    return undefined;
  }
}
