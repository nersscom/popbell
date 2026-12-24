import type { ServerResponse } from 'node:http';
import { type Handler, type Received, startUpstream } from '../chat/upstream.ts';

/**
 * Stand-ins for DeepSeek and Gemini that accept and send what their documentation described on December 23, 2026, and
 * refuse everything else. Where the documentation is silent, a comment says so.
 *
 * https://api-docs.deepseek.com/api/create-chat-completion, /guides/thinking_mode, /guides/json_mode,
 * /quick_start/error_codes, /quick_start/rate_limit
 * https://aistudio.google.com/docs/openai, /docs/api-errors?generate-content=true, /docs/thinking, /docs/embeddings
 */
export const DEEPSEEK_URL = 'https://api.deepseek.com';
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const DEEPSEEK_KEY = `sk-${'0123456789abcdef'.repeat(2)}`;
export const GEMINI_KEY = 'AIzaSy-0123456789abcdefghijklmnopqrstu';

export interface Script {
  /** The pieces of the answer. */
  says?: string[];
  thinks?: string[];
  finish?: string;
  /** Comments that DeepSeek sends while a request waits for its turn. */
  keepAlives?: number;
  /** The connection breaks after the last piece. */
  breaks?: boolean;
  /** Refuses with this status. */
  error?: { status: number; message: string; code?: string };
}

const wrong = (status: number, message: string, code = '') => ({ status, message, code });

function openStream(res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  return (chunk: object | string) =>
    res.write(typeof chunk === 'string' ? chunk : `data: ${JSON.stringify(chunk)}\n\n`);
}

const hasImage = ({ body }: Received) =>
  body.messages.some(
    ({ content }: { content: unknown }) =>
      Array.isArray(content) && content.some((part) => part.type === 'image_url'),
  );

const DEEPSEEK_FIELDS = new Set(
  'messages model thinking reasoning_effort max_tokens response_format stop stream stream_options temperature top_p tools tool_choice safety_check title logprobs top_logprobs user_id frequency_penalty presence_penalty'.split(
    ' ',
  ),
);

function refusalOfDeepSeek(request: Received) {
  const { path, headers, body } = request;
  if (path !== '/chat/completions') return wrong(404, 'Not Found');
  if (headers.authorization !== `Bearer ${DEEPSEEK_KEY}`) {
    return wrong(401, 'Authentication Fails, Your api key is invalid', 'invalid_request_error');
  }
  if (!['deepseek-flash', 'deepseek-v4-pro'].includes(body.model)) return wrong(400, 'Model Not Exist');
  const unknown = Object.keys(body).find((name) => !DEEPSEEK_FIELDS.has(name));
  if (unknown) return wrong(422, `unknown field ${unknown}`);
  if (body.response_format && !['text', 'json_object'].includes(body.response_format.type)) {
    return wrong(422, 'response_format.type must be one of text or json_object');
  }
  if (body.response_format?.type === 'json_object' && !/json/i.test(JSON.stringify(body.messages))) {
    return wrong(400, "Prompt must contain the word 'json'");
  }
  if (body.max_tokens < 1 || body.max_tokens > 393_216) return wrong(422, 'Invalid max_tokens');
  if (body.stream_options && !body.stream) return wrong(400, 'stream_options needs stream');
  if (hasImage(request) && body.model !== 'deepseek-flash') return wrong(400, 'This model has no vision');
  return null;
}

/** The documentation names the codes of errors and not the shape of their body; this is the one of OpenAI. */
function deepSeek(script: () => Script): Handler {
  return (res, request) => {
    const { says = ['Hello'], thinks = ['Hmm. '], finish = 'stop', keepAlives = 0, breaks, error } = script();
    const refusal = error ?? refusalOfDeepSeek(request);
    if (refusal) {
      const { status, message, code } = refusal;
      const body = { error: { message, type: code || 'invalid_request_error', param: null, code } };
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      return;
    }
    const { thinking, reasoning_effort: effort, model } = request.body;
    const isThinking = thinking ? thinking.type === 'enabled' : effort !== 'none';
    const send = openStream(res);
    const chunk = (delta: object, finish_reason: string | null = null, usage: object | null = null) =>
      send({
        id: '071f229d',
        object: 'chat.completion.chunk',
        created: 1793084907,
        model,
        system_fingerprint: 'e72d3c7f',
        choices: [{ index: 0, delta, logprobs: null, finish_reason }],
        usage,
      });
    for (let i = 0; i < keepAlives; i++) send(': keep-alive\n\n');
    chunk({ role: 'assistant', content: '' });
    if (isThinking) for (const piece of thinks) chunk({ content: null, reasoning_content: piece });
    for (const piece of says) chunk({ content: piece });
    if (breaks) return void setTimeout(() => res.destroy(), 20);
    // The usage comes with the last piece and not in one of its own.
    chunk({ content: '' }, finish, {
      prompt_tokens: 7,
      completion_tokens: 11,
      total_tokens: 18,
      prompt_tokens_details: { cached_tokens: 0 },
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 7,
    });
    send('data: [DONE]\n\n');
    res.end();
  };
}

const EFFORTS: Record<string, string[]> = {
  'gemini-helium': ['minimal', 'low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-3.8-flash': ['low', 'medium', 'high'],
  'gemini-3.5-flash-lite': ['minimal', 'low', 'medium', 'high'],
  'gemini-2.5-flash-lite': ['none', 'minimal', 'low', 'medium', 'high'],
};

function refusalOfGemini({ path, headers, body }: Received) {
  if (!path.startsWith('/v1beta/openai/')) return wrong(404, 'Not found', 'NOT_FOUND');
  if (headers.authorization !== `Bearer ${GEMINI_KEY}`) {
    return wrong(400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT');
  }
  if (path.endsWith('/embeddings')) return null;
  const efforts = EFFORTS[body.model];
  if (!efforts) return wrong(404, `models/${body.model} is not found for API version v1beta`, 'NOT_FOUND');
  if (body.reasoning_effort && !efforts.includes(body.reasoning_effort)) {
    return wrong(400, `Thinking level ${body.reasoning_effort} is not supported`, 'INVALID_ARGUMENT');
  }
  return null;
}

/**
 * Not documented for this interface: what a blocked answer looks like, and whether the usage counts the reasoning. Here
 * only the total does.
 */
function gemini(script: () => Script): Handler {
  return (res, request) => {
    const { says = ['Hello'], finish = 'stop', breaks, error } = script();
    const refusal = error ?? refusalOfGemini(request);
    if (refusal) {
      const { status, message, code } = refusal;
      const body = { error: { code: status, message, status: code, details: [] } };
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      return;
    }
    const { model, input } = request.body;
    if (request.path.endsWith('/embeddings')) {
      // "For a list of strings, Gemini Embedding 2 produces a single aggregated embedding."
      const texts: string[] = model === 'gemini-embedding-2' ? [[input].flat().join('')] : [input].flat();
      const data = texts.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: [text.length, 1, 0],
      }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data, model }));
      return;
    }
    const send = openStream(res);
    const usage = { prompt_tokens: 7, completion_tokens: 11, total_tokens: 48 };
    const chunk = (delta: object, finish_reason: string | null = null) =>
      send({
        choices: [{ index: 0, delta, ...(finish_reason && { finish_reason }) }],
        created: 1793084907,
        model,
        object: 'chat.completion.chunk',
        usage,
      });
    for (const content of says) chunk({ role: 'assistant', content });
    if (breaks) return void setTimeout(() => res.destroy(), 20);
    chunk({ role: 'assistant' }, finish);
    send('data: [DONE]\n\n');
    res.end();
  };
}

/** Starts both. Requests to their real addresses end up here, so that every part of the address is tested as well. */
export async function startProviders() {
  const scripts: { deepSeek: Script; gemini: Script } = { deepSeek: {}, gemini: {} };
  const services = {
    deepSeek: await startUpstream(deepSeek(() => scripts.deepSeek)),
    gemini: await startUpstream(gemini(() => scripts.gemini)),
  };
  const before = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = String(input);
    const local = url
      .replace(new URL(DEEPSEEK_URL).origin, services.deepSeek.url)
      .replace(new URL(GEMINI_URL).origin, services.gemini.url);
    return before(local, init);
  };
  return {
    scripts,
    requests: { deepSeek: services.deepSeek.requests, gemini: services.gemini.requests },
    async close() {
      globalThis.fetch = before;
      await services.deepSeek.close();
      await services.gemini.close();
    },
  };
}
