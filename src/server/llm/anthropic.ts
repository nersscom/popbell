import type { LlmEvent, LlmPart, LlmRequest } from '../contracts.ts';
import { LlmError, postSse, scrub, type Timeouts, toBase64 } from './http.ts';
import type { Endpoint, LlmProgress } from './index.ts';
import { negotiate } from './negotiate.ts';
import { describeShape, withoutLimits } from './schema.ts';
import { estimateTokens } from './tokens.ts';

export const ANTHROPIC_URL = 'https://api.anthropic.com';
export const ANTHROPIC_MODEL = 'claude-opus-5-6';

/** Thinking counts towards max_tokens, so the visible answer needs room on top. */
export const REASONING_ROOM = 4000;
/** With `think`. */
const THINKING_ROOM = 16_000;

/** The most that a request can use on top of `maxTokens`. Reserve it as well. */
export function reasoningRoom({ think }: Pick<LlmRequest, 'think'>): number {
  return think ? THINKING_ROOM : REASONING_ROOM;
}

/** The sizes to try, for models whose context is too small for the largest. */
export const roomsFor = ({ think }: LlmRequest) =>
  think ? [THINKING_ROOM, REASONING_ROOM] : [REASONING_ROOM];

/** Models released before the effort setting reject it. */
const NO_EFFORT = /^claude-(3|haiku-4|sonnet-4(?!-6)|opus-4(?!-[5-8]))/;
/** Models whose safety classifiers may decline a request, and for which the API offers a stand-in. */
const HAS_FALLBACK = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/;

interface AnthropicEvent {
  type: string;
  message?: {
    usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  };
  content_block?: { type?: string };
  delta?: { type?: string; text?: string; stop_reason?: string | null };
  usage?: { output_tokens?: number };
  error?: { type?: string; message?: string };
}

function messagesUrl(baseUrl: string): string {
  return `${(baseUrl || ANTHROPIC_URL).replace(/\/+$/, '').replace(/\/v1(\/messages)?$/, '')}/v1/messages`;
}

export async function* streamAnthropic(
  endpoint: Endpoint,
  req: LlmRequest,
  signal: AbortSignal,
  timeouts: Timeouts,
): AsyncGenerator<LlmEvent | LlmProgress> {
  const { model, apiKey } = endpoint;
  const { json } = req;
  const url = messagesUrl(endpoint.baseUrl);
  const isClaude = model.startsWith('claude-');
  const hasEffort = isClaude && !NO_EFFORT.test(model);
  const fallback = HAS_FALLBACK.test(model) && url.startsWith(ANTHROPIC_URL);
  const longest = req.maxTokens + reasoningRoom(req);
  const messages = req.messages.map(({ role, content }) => ({ role, content: toContent(content) }));

  const post = ({ think, enforce }: { think: boolean; enforce: boolean }, room: number) => {
    const output = {
      // Visitors wait for the first word: short grounded answers do not need deep thinking.
      ...(hasEffort && { effort: think ? 'medium' : 'low' }),
      ...(json && enforce && { format: { type: 'json_schema', schema: withoutLimits(json.schema) } }),
    };
    const system = json && !enforce ? `${req.system}\n\n${describeShape(json)}` : req.system;
    return postSse(
      {
        url,
        apiKey,
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2026-10-21',
          ...(fallback && { 'anthropic-beta': 'server-side-fallback-2026-07-01' }),
        },
        body: {
          model,
          max_tokens: req.maxTokens + room,
          stream: true,
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          messages,
          ...(think && { thinking: { type: 'adaptive' } }),
          ...(Object.keys(output).length > 0 && { output_config: output }),
          ...(fallback && { fallbacks: 'default' }),
        },
      },
      signal,
      timeouts,
    );
  };
  const variants = (req.think && hasEffort ? [true, false] : [false]).flatMap((think) =>
    (json && isClaude ? [true, false] : [false]).map((enforce) => ({ think, enforce })),
  );
  const events = negotiate(post, variants, roomsFor(req), `${url} ${model} ${req.think} ${json?.name}`);

  let generated = 0;
  let hidden = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let stopReason: string | null = null;
  for await (const data of events) {
    const event = parse(data);
    if (event.type === 'message_start') {
      const usage = event.message?.usage;
      tokensIn =
        (usage?.input_tokens ?? 0) +
        (usage?.cache_creation_input_tokens ?? 0) +
        (usage?.cache_read_input_tokens ?? 0);
    } else if (event.type === 'content_block_start' && event.content_block?.type?.includes('thinking')) {
      // The length of the reasoning is reported only at the end.
      hidden = longest;
      yield { type: 'text', text: '', tokensOut: generated, hidden };
    } else if (
      event.type === 'content_block_delta' &&
      event.delta?.type === 'text_delta' &&
      event.delta.text
    ) {
      generated += estimateTokens(event.delta.text);
      yield { type: 'text', text: event.delta.text, tokensOut: generated, hidden };
    } else if (event.type === 'message_delta') {
      stopReason = event.delta?.stop_reason ?? stopReason;
      tokensOut = event.usage?.output_tokens ?? tokensOut;
    } else if (event.type === 'message_stop') {
      yield { type: 'end', tokensIn, tokensOut, stopReason: mapStop(stopReason) };
      return;
    } else if (event.type === 'error') {
      const kind = event.error?.type ?? '';
      throw new LlmError(
        'The model service reported an error',
        scrub(`${kind} ${event.error?.message ?? ''}`, apiKey),
        { retryable: ['overloaded_error', 'api_error', 'rate_limit_error'].includes(kind) },
      );
    }
  }
  throw new LlmError('The model service ended the answer early', '', { retryable: true });
}

function toContent(content: string | LlmPart[]) {
  if (typeof content === 'string') return content;
  return content.map((part) =>
    part.type === 'text'
      ? part
      : { type: 'image', source: { type: 'base64', media_type: part.mime, data: toBase64(part.data) } },
  );
}

function parse(data: string): AnthropicEvent {
  try {
    return JSON.parse(data) as AnthropicEvent;
  } catch {
    throw new LlmError('The model service sent an unreadable response', data.slice(0, 80));
  }
}

function mapStop(reason: string | null) {
  if (reason === 'end_turn' || reason === 'stop_sequence') return 'end';
  if (reason === 'max_tokens' || reason === 'model_context_window_exceeded') return 'length';
  // "other" includes schema_enforcement_failed: the text so far is not the JSON that was asked for.
  return reason === 'refusal' ? 'refusal' : 'other';
}
