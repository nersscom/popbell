import type { LlmEvent, LlmPart, LlmRequest } from '../contracts.ts';
import { reasoningRoom, roomsFor } from './anthropic.ts';
import { LlmError, postJson, postSse, scrub, type Timeouts, toBase64 } from './http.ts';
import type { Endpoint, LlmProgress } from './index.ts';
import { negotiate } from './negotiate.ts';
import { describeShape } from './schema.ts';
import { ThinkFilter } from './think.ts';
import { estimateTokens } from './tokens.ts';

export const OPENAI_URL = 'https://api.openai.com/v1';

const DEEPSEEK_HOST = 'api.deepseek.com';
const GEMINI_HOST = 'generativelanguage.googleapis.com';
/** Qwen from Alibaba Cloud: the old addresses, and the new ones with the number of a workspace in front. */
const ALIBABA = /(^|[.-])(dashscope[a-z-]*|maas)\.aliyuncs\.com$/;

/** Chat templates of these models open the reasoning block themselves (vLLM or llama.cpp without a parser). */
const IMPLICIT_THINK = /deepseek-r1|qwq|qwen3.*thinking/i;

/**
 * Turns reasoning on or off. Off matters where models reason unless told otherwise: a visitor would stare at an
 * empty bubble meanwhile, and answering from supplied passages does not need it.
 */
export function reasoning(base: string, on: boolean, model = ''): Record<string, unknown> {
  const { hostname, port } = new URL(base);
  // Only the 2.5 models can do without. The others get as little as each of them allows.
  if (hostname === GEMINI_HOST) {
    return { reasoning_effort: on ? 'medium' : /-2\.5-/.test(model) ? 'none' : 'minimal' };
  }
  if (hostname === DEEPSEEK_HOST) return { thinking: { type: on ? 'enabled' : 'disabled' } };
  if (ALIBABA.test(hostname)) return { enable_thinking: on };
  if (port === '11434') return { reasoning_effort: on ? 'medium' : 'none' }; // Ollama
  if (!on) return {};
  return base === OPENAI_URL ? { reasoning_effort: 'medium' } : { enable_thinking: true };
}

/** OpenAI's own service streams nothing at all while these models reason. */
const REASONS_SILENTLY = /^(o\d|gpt-[5-9])(?!.*chat)/;

/** What DeepSeek gives as the reason when it could not finish. */
const BROKEN_OFF = new Set(['insufficient_system_resource', 'aborted']);

interface OpenAiChunk {
  choices?: {
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
  error?: { message?: string; code?: unknown } | string;
}

/**
 * Accepts "http://localhost:11434", ".../v1" or a full ".../chat/completions". Most services have their interface under
 * /v1. DeepSeek documents it without, and Google in a place that nobody guesses.
 */
function openAiBase(baseUrl: string): string {
  const base = (baseUrl || OPENAI_URL).replace(/\/+$/, '').replace(/\/(chat\/completions|embeddings)$/, '');
  if (!URL.canParse(base)) return base;
  const { origin, hostname, pathname } = new URL(base);
  if (hostname === GEMINI_HOST) return `${origin}/v1beta/openai`;
  return pathname === '/' && hostname !== DEEPSEEK_HOST ? `${base}/v1` : base;
}

/** What to ask for, from the most to the least: enforced JSON goes before reasoning does. */
function variantsOf(
  { json, exact }: LlmRequest,
  thinking: Record<string, unknown>,
  base: string,
): Record<string, unknown>[] {
  const { hostname } = new URL(base);
  const formats: Record<string, unknown>[] = [{}];
  if (json) {
    formats.unshift({ response_format: { type: 'json_object' } });
    // DeepSeek has nothing stricter.
    if (hostname !== DEEPSEEK_HOST) {
      formats.unshift({
        response_format: {
          type: 'json_schema',
          json_schema: { name: json.name, strict: true, schema: json.schema },
        },
      });
    }
  }
  const switches = Object.keys(thinking).length > 0 ? [thinking, {}] : [{}];
  // The next step up, before a model thinks as much as it likes.
  if (thinking.reasoning_effort === 'minimal') switches.splice(1, 0, { reasoning_effort: 'low' });
  const variants = switches.flatMap((fields) => formats.map((format) => ({ ...format, ...fields })));
  // OpenAI's newer models refuse the field, and Google advises against it for its own.
  const isFixed = base === OPENAI_URL || hostname === GEMINI_HOST;
  return exact && !isFixed ? [{ ...variants[0], temperature: 0 }, ...variants] : variants;
}

function toContent(content: string | LlmPart[]) {
  if (typeof content === 'string') return content;
  return content.map((part) =>
    part.type === 'text'
      ? part
      : { type: 'image_url', image_url: { url: `data:${part.mime};base64,${toBase64(part.data)}` } },
  );
}

export async function* streamOpenAi(
  endpoint: Endpoint,
  req: LlmRequest,
  signal: AbortSignal,
  timeouts: Timeouts,
): AsyncGenerator<LlmEvent | LlmProgress> {
  const { model, apiKey } = endpoint;
  const base = openAiBase(endpoint.baseUrl);
  const limit = base === OPENAI_URL ? 'max_completion_tokens' : 'max_tokens';
  const longest = req.maxTokens + reasoningRoom(req);
  const system = req.json ? `${req.system}\n\n${describeShape(req.json)}` : req.system;
  const messages = [
    { role: 'system', content: system },
    ...req.messages.map(({ role, content }) => ({ role, content: toContent(content) })),
  ];
  const post = (extras: Record<string, unknown>, room: number) =>
    postSse(
      {
        url: `${base}/chat/completions`,
        apiKey,
        headers: auth(apiKey),
        body: {
          model,
          [limit]: req.maxTokens + room,
          stream: true,
          stream_options: { include_usage: true },
          messages,
          ...extras,
        },
      },
      signal,
      timeouts,
    );
  const variants = variantsOf(req, reasoning(base, req.think === true, model), base);
  const events = negotiate(
    post,
    variants,
    roomsFor(req),
    `${base} ${model} ${req.think} ${req.exact} ${req.json?.name}`,
  );

  // Once reasoning is asked for, any chat template may open the block itself.
  const think = new ThinkFilter(req.think === true || IMPLICIT_THINK.test(model));
  const hidden = base === OPENAI_URL && REASONS_SILENTLY.test(model) ? longest : 0;
  let generated = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let finish: string | null = null;
  for await (const data of events) {
    if (data.trim() === '[DONE]') {
      finish ??= 'stop';
      break;
    }
    const chunk = parse(data);
    if (chunk.error) {
      const reason = typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? '');
      throw new LlmError('The model service reported an error', scrub(reason, apiKey), { retryable: true });
    }
    if (chunk.usage) {
      const { prompt_tokens = tokensIn, completion_tokens = tokensOut, total_tokens = 0 } = chunk.usage;
      tokensIn = prompt_tokens;
      // Gemini leaves its reasoning out of the second number, but not out of the total.
      tokensOut = Math.max(completion_tokens, total_tokens - prompt_tokens);
    }
    const choice = chunk.choices?.[0];
    const reasoning = choice?.delta?.reasoning_content || choice?.delta?.reasoning;
    const content = typeof choice?.delta?.content === 'string' ? choice.delta.content : '';
    if (reasoning || content) {
      generated += estimateTokens(content) + (typeof reasoning === 'string' ? estimateTokens(reasoning) : 0);
      const text = (reasoning ? think.trust() : '') + think.push(content);
      yield { type: 'text', text, tokensOut: generated, hidden };
    }
    finish = choice?.finish_reason || finish;
  }
  if (!finish || BROKEN_OFF.has(finish)) {
    throw new LlmError('The model service ended the answer early', finish ?? '', { retryable: true });
  }
  const rest = think.end(finish !== 'length');
  if (rest) yield { type: 'text', text: rest, tokensOut: generated, hidden };
  yield { type: 'end', tokensIn, tokensOut, stopReason: mapFinish(finish) };
}

const EMBED_BATCH = 64;
/** Alibaba Cloud accepts at most ten texts per call. */
const EMBED_BATCH_ALIBABA = 10;
const EMBED_CHARS = 6000;
/** Requests at once where every text needs its own. */
const EMBED_CALLS = 4;
/** Models that make one vector of a whole list. Google says so of gemini-embedding-2. */
const oneAtATime = new Set<string>();

export async function embedOpenAi(
  endpoint: Endpoint,
  texts: string[],
  timeoutMs: number,
): Promise<Float32Array[]> {
  const base = openAiBase(endpoint.baseUrl);
  const size = ALIBABA.test(new URL(base).hostname) ? EMBED_BATCH_ALIBABA : EMBED_BATCH;
  const key = `${base} ${endpoint.model}`;
  const inputs = texts.map((t) => t.slice(0, EMBED_CHARS) || ' ');
  const vectors: Float32Array[] = [];
  while (vectors.length < inputs.length) {
    const rest = inputs.slice(vectors.length);
    if (oneAtATime.has(key)) {
      const calls = rest.slice(0, EMBED_CALLS).map((text) => embedList(base, endpoint, [text], timeoutMs));
      vectors.push(...(await Promise.all(calls)).flat());
      continue;
    }
    const list = rest.slice(0, size);
    const batch = await embedList(base, endpoint, list, timeoutMs);
    if (batch.length === list.length) vectors.push(...batch);
    else if (batch.length === 1) oneAtATime.add(key);
    else throw incomplete();
  }
  return vectors;
}

const incomplete = () => new LlmError('The embedding service returned an incomplete result');

async function embedList(
  base: string,
  { model, apiKey }: Endpoint,
  input: string[],
  timeoutMs: number,
): Promise<Float32Array[]> {
  const res = (await postJson(
    { url: `${base}/embeddings`, apiKey, headers: auth(apiKey), body: { model, input } },
    timeoutMs,
  )) as { data?: { index?: number; embedding?: number[] }[] };
  const vectors: Float32Array[] = [];
  res.data?.forEach((row, at) => {
    if (Array.isArray(row.embedding)) vectors[row.index ?? at] = normalise(row.embedding);
  });
  if (vectors.length === 0 || vectors.includes(undefined as never)) throw incomplete();
  return vectors;
}

function normalise(values: number[]): Float32Array {
  const vector = Float32Array.from(values);
  const length = Math.hypot(...vector) || 1;
  return vector.map((v) => v / length);
}

function auth(apiKey: string): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {};
}

function parse(data: string): OpenAiChunk {
  try {
    return JSON.parse(data) as OpenAiChunk;
  } catch {
    throw new LlmError('The model service sent an unreadable response', data.slice(0, 80));
  }
}

function mapFinish(reason: string) {
  if (reason === 'stop') return 'end';
  if (reason === 'length') return 'length';
  return reason === 'content_filter' ? 'refusal' : 'other';
}
