import type { Logger } from './contracts.ts';

/**
 * Closes all parts at once. Never rejects: what goes wrong in one of them must not keep the others from ending, nor the
 * database from being closed.
 */
export async function closeAll(
  log: Logger,
  parts: Record<string, { close(): Promise<void> } | undefined>,
): Promise<void> {
  const names = Object.keys(parts);
  const ended = await Promise.allSettled(names.map((name) => parts[name]?.close()));
  ended.forEach((end, i) => {
    if (end.status === 'rejected') log.error('closing failed', { part: names[i], error: String(end.reason) });
  });
}
