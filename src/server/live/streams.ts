import { HttpError } from '../contracts.ts';

/** Room for the events of a slow reader, on top of what a stream starts with. */
const MAX_WAITING = 200;

/**
 * What one open stream still has to send. Nobody waits for a slow reader: one that falls too far behind is cut off,
 * comes back by itself and asks for what it missed.
 */
class Mailbox<T> {
  private readonly queue: T[] = [];
  private room = MAX_WAITING;
  private closed = false;
  private wake = () => {};

  constructor(readonly holder: string) {}

  open(events: T[]): void {
    this.queue.push(...events);
    this.room += events.length;
  }

  /** False when the reader was too slow and is cut off. */
  put(event: T): boolean {
    if (this.queue.length >= this.room) {
      this.queue.length = 0;
      this.close();
      return false;
    }
    this.queue.push(event);
    this.wake();
    return true;
  }

  /** The reader leaves after what is already here. */
  close(): void {
    this.closed = true;
    this.wake();
  }

  async *read(signal: AbortSignal): AsyncGenerator<T> {
    while (!signal.aborted) {
      const event = this.queue.shift();
      if (event !== undefined) yield event;
      else if (this.closed) return;
      else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    }
  }
}

/** A stream that is over after these events. */
export async function* replay<T>(events: T[]): AsyncGenerator<T> {
  yield* events;
}

/** The open streams of each visitor or member of staff. */
export class Streams<T> {
  private readonly open = new Map<string, Set<Mailbox<T>>>();
  private closed = false;

  constructor(
    /** For each holder, see subscribe(). */
    private readonly perHolder: number,
    /**
     * What happens to one stream too many. "replace": the oldest gives way, which is often one whose network died
     * without a word. "refuse": for clients that come back by themselves and would push each other out for ever.
     */
    private readonly whenFull: 'replace' | 'refuse',
    /** The last stream of this key is gone. */
    private readonly onGone: (key: string) => void = () => {},
  ) {}

  get keys(): string[] {
    return [...this.open.keys()];
  }

  has(key: string): boolean {
    return this.open.has(key);
  }

  /**
   * Registers at once, before `opening` is read and before anyone iterates, so that nothing gets lost in between.
   * `holder`: who has it open, when several share a key. Each of them has the full number of streams.
   */
  subscribe(key: string, opening: () => T[], signal: AbortSignal, holder = key): AsyncIterable<T> {
    const box = new Mailbox<T>(holder);
    if (this.closed || signal.aborted) box.close();
    else {
      const boxes = this.open.get(key) ?? new Set();
      const held = [...boxes].filter((other) => other.holder === holder);
      const isFull = held.length >= this.perHolder;
      if (isFull && this.whenFull === 'refuse') {
        throw new HttpError(429, 'rate_limited', 'This is already open in too many tabs');
      }
      this.open.set(key, boxes.add(box));
      if (isFull) this.drop(key, held[0]!);
      signal.addEventListener('abort', () => this.drop(key, box), { once: true });
      box.open(opening());
    }
    return box.read(signal);
  }

  send(key: string, event: T): void {
    for (const box of [...(this.open.get(key) ?? [])]) if (!box.put(event)) this.drop(key, box);
  }

  sendAll(event: T): void {
    for (const key of this.keys) this.send(key, event);
  }

  /** Ends all streams of a key after what was sent. */
  end(key: string): void {
    for (const box of [...(this.open.get(key) ?? [])]) this.drop(key, box);
  }

  close(): void {
    this.closed = true;
    for (const key of this.keys) this.end(key);
  }

  private drop(key: string, box: Mailbox<T>): void {
    box.close();
    const boxes = this.open.get(key);
    if (!boxes?.delete(box) || boxes.size > 0) return;
    this.open.delete(key);
    this.onGone(key);
  }
}
