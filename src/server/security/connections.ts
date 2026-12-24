import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Config, Logger } from '../contracts.ts';
import { isPublicAddress, limitKey } from './address.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Below the 4096 open files that some systems allow a process. Every open stream is one connection. */
const MAX_CONNECTIONS = 3000;
/** One address must not take all of them. A large office can be behind one, so this is generous. */
const MAX_PER_ADDRESS = 500;
const TELL_EVERY_MS = 10 * MINUTE;

/** How often Node looks for requests that take too long. An option of the constructor. */
export const CHECK_CONNECTIONS_MS = 10 * SECOND;

/** Whoever opens connections and then sends or reads nothing must not keep them. Streams go on: see eventStream(). */
export function limitConnections(
  server: Server,
  { trustProxy }: Pick<Config, 'trustProxy'>,
  log: Logger,
  { total = MAX_CONNECTIONS, perAddress = MAX_PER_ADDRESS } = {},
): void {
  server.headersTimeout = 20 * SECOND;
  // With its body. A large file over a slow line takes minutes.
  server.requestTimeout = 5 * MINUTE;
  // Nothing sent and nothing taken. Longer than the console waits for the test of a slow model; streams send pings.
  server.timeout = 11 * MINUTE;
  // Longer than nginx and Caddy keep an unused connection. Otherwise they now and then send a request into one that is
  // just being closed, and the visitor gets an error 502.
  server.keepAliveTimeout = trustProxy > 0 ? 130 * SECOND : 5 * SECOND;
  server.maxConnections = total;

  let told = Number.NEGATIVE_INFINITY;
  const tell = (from: string) => {
    if (performance.now() - told < TELL_EVERY_MS) return;
    told = performance.now();
    log.warn('Too many open connections, new ones are refused', { from });
  };
  server.on('drop', () => tell('everywhere'));

  // All connections come from the proxy then.
  if (trustProxy > 0) return;
  const open = new Map<string, number>();
  server.on('connection', (socket: Socket) => {
    const address = socket.remoteAddress ?? '';
    const key = limitKey(address);
    // A private address may still be a proxy that nobody has told us about, or Docker's own network.
    if (!key || !(isPublicAddress(address) || isPublicAddress(key))) return;
    const count = open.get(key) ?? 0;
    if (count >= perAddress) {
      tell('one address');
      socket.destroy();
      return;
    }
    open.set(key, count + 1);
    socket.once('close', () => {
      const left = open.get(key)! - 1;
      if (left > 0) open.set(key, left);
      else open.delete(key);
    });
  });
}
