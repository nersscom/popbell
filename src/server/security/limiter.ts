interface Counter {
  window: number;
  current: number;
  previous: number;
}

/**
 * Sliding-window counter: the previous window counts in proportion to how much of it is still in view.
 * Each key costs three numbers, however many requests it makes, and the number of keys is capped.
 */
export class SlidingWindow {
  private readonly counters = new Map<string, Counter>();
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(windowMs: number, maxKeys = 50_000) {
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  get size(): number {
    return this.counters.size;
  }

  count(key: string): number {
    const c = this.read(key);
    return c ? c.current + c.previous * (1 - this.elapsed()) : 0;
  }

  hit(key: string): void {
    const c = this.read(key) ?? { window: this.window(), current: 0, previous: 0 };
    c.current++;
    // Re-inserting keeps the map ordered by last use, so the first key is always the best one to drop.
    this.counters.delete(key);
    this.counters.set(key, c);
    if (this.counters.size > this.maxKeys) this.evict();
  }

  /** Takes one hit back, for a request that turned out to be fine. */
  release(key: string): void {
    const c = this.read(key);
    if (!c) return;
    if (c.current > 0) c.current--;
    else c.previous = Math.max(0, c.previous - 1);
  }

  reset(key: string): void {
    this.counters.delete(key);
  }

  /** Seconds until one more hit stays within the limit, or 0 when it already does. */
  retryAfter(key: string, limit: number): number {
    const c = this.read(key);
    // The margin absorbs floating-point noise, so that waiting exactly this long is enough.
    if (!c || this.count(key) + 1 <= limit + 1e-6) return 0;
    const room = limit - 1;
    const windows =
      c.current <= room
        ? 1 - (room - c.current) / c.previous - this.elapsed()
        : 1 - this.elapsed() + Math.max(0, 1 - room / c.current);
    return Math.max(1, Math.ceil(Math.round(windows * this.windowMs) / 1000));
  }

  private window(): number {
    return Math.floor(Date.now() / this.windowMs);
  }

  private elapsed(): number {
    return (Date.now() % this.windowMs) / this.windowMs;
  }

  private read(key: string): Counter | undefined {
    const c = this.counters.get(key);
    if (!c) return undefined;
    const now = this.window();
    if (c.window !== now) {
      c.previous = c.window === now - 1 ? c.current : 0;
      c.current = 0;
      c.window = now;
    }
    return c;
  }

  /** In batches: a Map gets slow when single entries are removed from its front again and again. */
  private evict(): void {
    let excess = Math.ceil(this.maxKeys / 10);
    for (const key of this.counters.keys()) {
      if (excess-- <= 0) break;
      this.counters.delete(key);
    }
  }
}
