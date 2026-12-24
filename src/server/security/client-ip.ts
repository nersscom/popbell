import type { HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import type { Config } from '../contracts.ts';
import { limitKey } from './address.ts';

/**
 * Each trusted proxy appends the address it saw to X-Forwarded-For. With N proxies only the last N entries were
 * written by them; everything further left came from the client and is ignored.
 */
export function pickClientIp(
  socketAddress: string | undefined,
  forwardedFor: string | undefined,
  hops: number,
): string {
  const direct = limitKey(socketAddress ?? '') ?? 'unknown';
  if (hops <= 0 || !forwardedFor) return direct;
  const entries = forwardedFor.split(',');
  const entry = entries[Math.max(0, entries.length - hops)]!.trim();
  return limitKey(entry) ?? limitKey(withoutPort(entry)) ?? direct;
}

/** Some proxies write "1.2.3.4:5678" or "[2001:db8::1]:5678". */
function withoutPort(entry: string): string {
  return entry.startsWith('[') ? entry.slice(1).split(']')[0]! : entry.split(':')[0]!;
}

/** The visitor's address as a limit key: IPv4, or the /64 network for IPv6. */
export function clientIp(c: Context, config: Pick<Config, 'trustProxy'>): string {
  // Absent when a request is handled in memory, as in tests.
  const incoming = (c.env as Partial<HttpBindings> | undefined)?.incoming;
  return pickClientIp(incoming?.socket?.remoteAddress, c.req.header('x-forwarded-for'), config.trustProxy);
}
