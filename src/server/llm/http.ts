import type { LlmEvent } from '../contracts.ts';

export interface Timeouts {
  /** Until response headers arrive. */
  connectMs: number;
  /** Between two data events. Keep-alive comments do not count. */
  idleMs: number;
  /** Whole request. */
  totalMs: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = {
  connectMs: 20_000,
  idleMs: 30_000,
  totalMs: 150_000,
};

/** Nobody waits for these answers. A local model may read a long prompt for a minute before its first word. */
export const PREP_TIMEOUTS: Timeouts = {
  connectMs: 120_000,
  idleMs: 120_000,
  totalMs: 600_000,
};

/** `message` is safe to show; `detail` is a trimmed upstream reason for logs and the admin console. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly detail = '',
    private readonly more: {
      retryable?: boolean;
      retryAfterMs?: number;
      free?: boolean;
      status?: number;
    } = {},
  ) {
    super(message);
  }

  get retryable(): boolean {
    return this.more.retryable === true;
  }
  get retryAfterMs(): number {
    return this.more.retryAfterMs ?? 0;
  }
  /** HTTP status of a refused request, else 0. */
  get status(): number {
    return this.more.status ?? 0;
  }
  /** The service will not take this request, now or later. */
  get refused(): boolean {
    return this.status >= 400 && !this.retryable;
  }
  /** The service refused the request or never got it, so it cost nothing. */
  get free(): boolean {
    return this.more.free === true;
  }
  /** The same, after another service had already taken the request. */
  butPaid(): LlmError {
    return new LlmError(this.message, this.detail, { ...this.more, free: false });
  }
}

/** A gateway answered in place of the service, which may have worked on the request until then, or still does. */
const FROM_GATEWAY = new Set([502, 504, 524]);
/** There was no connection, so nothing was sent. After any other failure the request may have arrived. */
const NOT_SENT = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const MAX_LINE = 1_000_000;
const RETRY_PAUSE = 400;

/** Incremental server-sent-events reader. Returns the data payload of each complete event. */
class SseParser {
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private data: string[] = [];

  push(bytes: Uint8Array): string[] {
    this.buffer += this.decoder.decode(bytes, { stream: true });
    const events: string[] = [];
    let start = 0;
    for (let nl = this.buffer.indexOf('\n'); nl >= 0; nl = this.buffer.indexOf('\n', start)) {
      this.line(this.buffer.slice(start, nl).replace(/\r$/, ''), events);
      start = nl + 1;
    }
    this.buffer = this.buffer.slice(start);
    if (this.buffer.length > MAX_LINE) throw new LlmError('The model service sent an unreadable response');
    return events;
  }

  /** Some servers omit the blank line after the last event. */
  end(): string[] {
    const events: string[] = [];
    this.line((this.buffer + this.decoder.decode()).replace(/\r$/, ''), events);
    this.line('', events);
    return events;
  }

  private line(line: string, events: string[]) {
    if (line === '') {
      if (this.data.length) events.push(this.data.join('\n'));
      this.data = [];
    } else if (line.startsWith('data:')) {
      this.data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
}

export interface HttpRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  /** Removed from anything that is logged. */
  apiKey: string;
}

/** POSTs JSON and yields the data payload of every event in the streamed response. */
export async function* postSse(
  req: HttpRequest,
  signal: AbortSignal,
  timeouts: Timeouts,
): AsyncGenerator<string> {
  const scope = new Scope(signal, timeouts.totalMs);
  try {
    const res = await send(req, scope, timeouts.connectMs);
    if (!res.body || !/event-stream/i.test(res.headers.get('content-type') ?? '')) {
      throw new LlmError('The model service did not stream its answer', await excerpt(res, req.apiKey));
    }
    scope.expireIn(timeouts.idleMs);
    const parser = new SseParser();
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await scope.guard(reader.read());
      const events = done ? parser.end() : parser.push(value);
      if (events.length) scope.expireIn(timeouts.idleMs);
      yield* events;
      if (done) return;
    }
  } finally {
    scope.close();
  }
}

/** POSTs JSON and parses a JSON response. */
export async function postJson(req: HttpRequest, timeoutMs: number): Promise<unknown> {
  const scope = new Scope(new AbortController().signal, timeoutMs);
  try {
    const res = await send(req, scope, timeoutMs);
    return JSON.parse(await scope.guard(res.text()));
  } catch (err) {
    throw err instanceof SyntaxError ? new LlmError('The model service sent an unreadable response') : err;
  } finally {
    scope.close();
  }
}

/** Joins the caller's signal with our deadlines and tears the connection down when the reader leaves. */
class Scope {
  private readonly controller = new AbortController();
  private readonly total: NodeJS.Timeout;
  private timer: NodeJS.Timeout | undefined;
  private readonly forward = () => this.controller.abort(this.parent.reason);

  constructor(
    private readonly parent: AbortSignal,
    totalMs: number,
  ) {
    this.total = setTimeout(() => this.expire(), totalMs);
    if (parent.aborted) this.forward();
    else parent.addEventListener('abort', this.forward, { once: true });
  }

  get signal() {
    return this.controller.signal;
  }

  expireIn(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.expire(), ms);
  }

  /** Turns network failures into LlmError and keeps the abort reason. */
  async guard<T>(work: Promise<T>, connected = true, apiKey = ''): Promise<T> {
    try {
      return await work;
    } catch (err) {
      if (this.signal.aborted) throw this.signal.reason;
      const cause = ((err as Error).cause ?? err) as NodeJS.ErrnoException;
      throw new LlmError(
        connected ? 'The model service closed the connection' : 'The model service could not be reached',
        // A key that cannot be sent is quoted in the error.
        scrub(String(cause.message), apiKey),
        { retryable: true, free: NOT_SENT.has(cause.code ?? '') },
      );
    }
  }

  close() {
    clearTimeout(this.total);
    clearTimeout(this.timer);
    this.parent.removeEventListener('abort', this.forward);
    this.controller.abort();
  }

  private expire() {
    this.controller.abort(new LlmError('The model service took too long to answer'));
  }
}

async function send(req: HttpRequest, scope: Scope, connectMs: number): Promise<Response> {
  scope.expireIn(connectMs);
  const res = await scope.guard(
    fetch(req.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...req.headers },
      body: JSON.stringify(req.body),
      signal: scope.signal,
      // Following a redirect could hand the API key to another host.
      redirect: 'manual',
    }),
    false,
    req.apiKey,
  );
  if (res.ok) return res;
  const retryAfter = Number(res.headers.get('retry-after')) * 1000 || 0;
  const reason = await excerpt(res, req.apiKey);
  const status = res.status === 400 ? statusBehind400(reason) : res.status;
  throw new LlmError(statusMessage(status), `${res.status} ${reason}`.trim(), {
    retryable: status === 429 || status >= 500,
    retryAfterMs: retryAfter,
    free: !FROM_GATEWAY.has(status),
    status,
  });
}

/**
 * Gemini calls it a bad request when the key is wrong, and when the account may not use the service, for example
 * without billing in some countries. That would look as if another request could succeed.
 */
function statusBehind400(reason: string): number {
  if (/\bAPI key\b/i.test(reason)) return 401;
  return reason.startsWith(NOT_ALLOWED) ? 403 : 400;
}

function statusMessage(status: number): string {
  if (status === 401 || status === 403) return 'The model service rejected the API key';
  if (status === 402) return 'The model account has no credit left';
  if (status === 404) return 'The model or the endpoint was not found';
  if (status === 429) return 'The model service is rate limiting requests';
  if (status >= 500) return 'The model service is unavailable';
  if (status >= 300 && status < 400) return 'The model endpoint redirects; use its final address';
  return 'The model service rejected the request';
}

/** Google's name for a request that this account may not make. */
const NOT_ALLOWED = 'FAILED_PRECONDITION';

async function excerpt(res: Response, apiKey: string): Promise<string> {
  const text = await res.text().catch(() => '');
  let reason = text;
  try {
    type Reason = { error?: { message?: string; status?: string } | string; message?: string };
    // Gemini puts it into a list.
    const { error, message } = [JSON.parse(text) as Reason | Reason[]].flat()[0]!;
    reason = (typeof error === 'string' ? error : error?.message) ?? message ?? text;
    if (typeof error === 'object' && error.status === NOT_ALLOWED) reason = `${NOT_ALLOWED}: ${reason}`;
  } catch {}
  return scrub(reason, apiKey);
}

export const toBase64 = (data: Uint8Array) =>
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');

export function scrub(text: string, apiKey: string): string {
  const clean = apiKey ? text.replaceAll(apiKey, '***') : text;
  return clean
    .replace(/\b(sk|key|Bearer)[-_ ][\w-]{8,}/g, '***')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

const MAX_RETRY_WAIT = 2_000;

/** Retries once, and only while nothing has been shown yet. */
export async function* withRetry(
  attempt: () => AsyncIterable<LlmEvent>,
  signal: AbortSignal,
  pauseMs = RETRY_PAUSE,
): AsyncGenerator<LlmEvent> {
  for (let tries = 0; ; tries++) {
    let started = false;
    try {
      for await (const event of attempt()) {
        // A model that has only reasoned so far has shown nothing yet.
        started ||= event.type === 'end' || event.text !== '';
        yield event;
      }
      return;
    } catch (err) {
      const again =
        err instanceof LlmError &&
        err.retryable &&
        !started &&
        tries === 0 &&
        err.retryAfterMs <= MAX_RETRY_WAIT;
      if (!again || signal.aborted) throw err;
      await pause(Math.max(pauseMs, err.retryAfterMs), signal);
    }
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
