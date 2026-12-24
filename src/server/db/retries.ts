import type { Logger } from '../contracts.ts';

const EVERY_MS = 5000;
/** Busy, locked, out of memory, read-only, a failing disk, a full one, and a file that cannot be opened. */
const PASSING = new Set([5, 6, 7, 8, 10, 13, 14]);

/** Whether the same statement may work later: the database is fine, but could not be written just now. */
export function isPassing(err: unknown): boolean {
  const code = (err as { errcode?: unknown } | null)?.errcode;
  // The lowest byte is the kind, the rest are details.
  return typeof code === 'number' && PASSING.has(code & 0xff);
}

/**
 * For writes that say how something has ended. When the disk is full, they are repeated until they succeed: otherwise it
 * would look unfinished until the next start of the server.
 */
export class Retries {
  private readonly waiting = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly log: Logger,
    private readonly everyMs = EVERY_MS,
  ) {}

  /** Writes now, or as soon as that is possible. Throws when `write` fails for a reason that will not pass. */
  run(what: string, write: () => void, saved = () => {}): void {
    try {
      write();
    } catch (err) {
      if (!isPassing(err)) throw err;
      this.log.error('The database cannot be written, trying again', { what, error: String(err) });
      const attempt = () => {
        write();
        saved();
      };
      this.waiting.add(attempt);
      this.timer ??= setInterval(() => this.flush(), this.everyMs).unref();
      return;
    }
    saved();
  }

  /** The last attempt. */
  close(): void {
    this.flush();
    this.waiting.clear();
    clearInterval(this.timer);
  }

  private flush(): void {
    for (const attempt of this.waiting) {
      try {
        attempt();
      } catch (err) {
        // The others would fail as well.
        if (isPassing(err)) return;
        this.log.error('A delayed write failed for good', { error: String(err) });
      }
      this.waiting.delete(attempt);
    }
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
