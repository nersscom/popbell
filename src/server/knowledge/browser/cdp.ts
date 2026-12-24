import type { Readable, Writable } from 'node:stream';

export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

interface Answer extends Partial<CdpEvent> {
  id?: number;
  result?: unknown;
  error?: { message: string };
}

export type Cdp = ReturnType<typeof connect>;

/** A page decides how long its addresses and texts are, so one message has a limit. */
const MAX_MESSAGE = 32_000_000;

/**
 * The Chrome DevTools Protocol over two pipes: JSON messages that end with a zero byte. Unlike the usual port, nobody
 * else on the machine can connect to them.
 */
export function connect(input: Writable, output: Readable, onEvent: (event: CdpEvent) => void) {
  const waiting = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>();
  let nextId = 1;
  let closed: Error | null = null;
  let parts: Buffer[] = [];
  let size = 0;

  function close(reason: string): void {
    if (closed) return;
    closed = new Error(reason);
    for (const { reject } of waiting.values()) reject(closed);
    waiting.clear();
    parts = [];
    input.destroy();
    output.destroy();
  }

  function receive(text: string): void {
    const message = JSON.parse(text) as Answer;
    if (message.id === undefined) {
      onEvent(message as CdpEvent);
      return;
    }
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(new Error(message.error.message));
    else call?.resolve(message.result);
  }

  output.on('data', (chunk: Buffer) => {
    let from = 0;
    for (let end = chunk.indexOf(0); end >= 0 && !closed; end = chunk.indexOf(0, from)) {
      parts.push(chunk.subarray(from, end));
      const text = Buffer.concat(parts).toString();
      parts = [];
      size = 0;
      from = end + 1;
      receive(text);
    }
    if (closed) return;
    parts.push(chunk.subarray(from));
    size += chunk.length - from;
    if (size > MAX_MESSAGE) close('The browser sent too much at once');
  });
  // Both pipes break when the browser ends.
  for (const pipe of [input, output]) {
    pipe.on('error', () => close('The browser has ended'));
    pipe.on('close', () => close('The browser has ended'));
  }

  return {
    /** Rejects when the browser refuses the command or ends before it answers. */
    send<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
      if (closed) return Promise.reject(closed);
      const id = nextId++;
      return new Promise<T>((resolve, reject) => {
        waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
        input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
      });
    },
    close,
  };
}
