import type { HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import type { Logger } from '../contracts.ts';

const PING_MS = 15_000;
/** A reader who takes nothing for this many pings is gone, although the connection still looks open. */
const MAX_MISSED_PINGS = 4;

/**
 * Server-sent events. The next event is taken only when the connection has room for it, so a slow reader holds up
 * its own source and nothing piles up here. `gone` is aborted when the reader leaves.
 */
export function eventStream<T>(
  c: Context,
  log: Logger,
  events: AsyncIterable<T>,
  gone: AbortController,
  options: {
    /** The frame without the empty line that ends it. */
    frame: (event: T) => string;
    /** Asked at each ping. False ends the stream. */
    mayStay?: () => boolean;
  },
): Response {
  const encoder = new TextEncoder();
  const source = events[Symbol.asyncIterator]();
  // Asked for at once: some sources start to listen only now.
  let waiting: Promise<IteratorResult<T>> | null = source.next();
  /** Wakes a pull that has nothing to send. */
  let nudge: (() => void) | null = null;
  let missed = 0;
  let ping: NodeJS.Timeout | undefined;
  const leave = () => {
    clearInterval(ping);
    gone.abort();
  };
  // Absent when a request is handled in memory, as in tests.
  const connection = (c.env as Partial<HttpBindings> | undefined)?.outgoing;
  const end = (out: ReadableStreamDefaultController) => {
    leave();
    out.close();
    // Closing waits until everything is delivered. Whoever takes nothing would keep the connection for ever.
    if (!nudge) connection?.destroy();
  };
  const body = new ReadableStream<Uint8Array>({
    start(out) {
      ping = setInterval(() => {
        if (options.mayStay?.() === false) end(out);
        else if (nudge) nudge();
        else if (++missed > MAX_MISSED_PINGS) end(out);
      }, PING_MS);
    },
    async pull(out) {
      missed = 0;
      waiting ??= source.next();
      const quiet = new Promise<null>((resolve) => {
        nudge = () => resolve(null);
      });
      try {
        const next = await Promise.race([waiting, quiet]);
        if (gone.signal.aborted) return;
        if (next) waiting = null;
        if (!next) out.enqueue(encoder.encode(': ping\n\n'));
        else if (!next.done) out.enqueue(encoder.encode(`${options.frame(next.value)}\n\n`));
        else {
          leave();
          out.close();
        }
      } catch (err) {
        log.error('An event stream failed', { error: String(err) });
        leave();
        out.close();
      } finally {
        nudge = null;
      }
    },
    cancel: leave,
  });
  return c.body(body, 200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
}

export const dataFrame = (event: unknown) => `data: ${JSON.stringify(event)}`;
