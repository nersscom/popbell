import type { ChatMessage, Source, StreamEvent } from '../../shared/api.ts';

/** One running answer and everyone who watches it. It never waits for its watchers. */
export class LiveAnswer {
  readonly controller: AbortController;
  /** Tokens of all requests made for this answer. */
  readonly cost: { tokensIn: number; tokensOut: number };
  /** There are first words, whether or not the visitor sees them yet. */
  hasBegun = false;
  private readonly watchers = new Set<(event: StreamEvent) => void>();
  /** Set once sources were announced, so that late watchers get them too. */
  private announced = false;
  private stage: 'searching' | 'writing' = 'searching';
  private readonly startedAt = performance.now();

  constructor(
    readonly question: ChatMessage,
    readonly message: ChatMessage,
    /** False for one that somebody only tries out: then nothing about it goes into the database. */
    readonly isKept = true,
    /** This one is a sheet for that answer, see `sheet`. */
    private readonly answer: LiveAnswer | null = null,
  ) {
    this.controller = answer?.controller ?? new AbortController();
    this.cost = answer?.cost ?? { tokensIn: 0, tokensOut: 0 };
  }

  /**
   * For words that have to be checked before anybody sees them. Whoever stops the answer stops the sheet, and what it costs counts
   * for the answer.
   */
  sheet(): LiveAnswer {
    return new LiveAnswer(this.question, { ...this.message, text: '', sources: [] }, false, this);
  }

  get watcherCount(): number {
    return this.watchers.size;
  }

  get elapsedMs(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  writing(): void {
    this.answer?.writing();
    this.stage = 'writing';
    this.send({ type: 'status', stage: 'writing' });
  }

  announce(sources: Source[]): void {
    this.message.sources = sources;
    this.announced = true;
    this.send({ type: 'sources', sources });
  }

  append(text: string): void {
    if (!text) return;
    this.hasBegun = true;
    if (this.answer) this.answer.hasBegun = true;
    this.message.firstTokenMs ??= this.elapsedMs;
    this.message.text += text;
    this.send({ type: 'delta', text });
  }

  /** The last event. Watchers leave after it. */
  finish(event: StreamEvent): void {
    this.send(event);
    this.watchers.clear();
  }

  /** What a new watcher needs before it can follow the live events. */
  private opening(resume: boolean): StreamEvent[] {
    const { question, message } = this;
    if (resume) return [{ type: 'snapshot', message: structuredClone(message) }];
    const events: StreamEvent[] = [
      { type: 'meta', userMessage: question, messageId: message.id },
      { type: 'status', stage: this.stage },
    ];
    if (this.announced) events.push({ type: 'sources', sources: message.sources ?? [] });
    if (message.text) events.push({ type: 'delta', text: message.text });
    return events;
  }

  async *watch(resume: boolean, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const queue = this.opening(resume);
    let wake = () => {};
    const receive = (event: StreamEvent) => {
      queue.push(event);
      wake();
    };
    const leave = () => wake();
    this.watchers.add(receive);
    signal.addEventListener('abort', leave);
    try {
      while (!signal.aborted) {
        const event = queue.shift();
        if (event) {
          yield event;
          if (event.type === 'done' || event.type === 'error') return;
        } else {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
    } finally {
      this.watchers.delete(receive);
      signal.removeEventListener('abort', leave);
    }
  }

  private send(event: StreamEvent): void {
    for (const watcher of this.watchers) watcher(event);
  }
}

/** Limits how many model calls run at once. Waiting is short: a visitor is better served by a quoted passage. */
export class Slots {
  private free: number;
  private readonly waiting: (() => void)[] = [];

  constructor(
    count: number,
    private readonly queueLimit: number,
    private readonly maxWaitMs: number,
  ) {
    this.free = count;
  }

  /** False when the queue is full or the wait was too long. */
  acquire(signal: AbortSignal): Promise<boolean> {
    if (this.free > 0) {
      this.free--;
      return Promise.resolve(true);
    }
    if (this.waiting.length >= this.queueLimit) return Promise.resolve(false);
    return new Promise((resolve) => {
      const leave = (result: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', giveUp);
        const at = this.waiting.indexOf(enter);
        if (at >= 0) this.waiting.splice(at, 1);
        resolve(result);
      };
      const enter = () => leave(true);
      const giveUp = () => leave(false);
      const timer = setTimeout(giveUp, this.maxWaitMs);
      signal.addEventListener('abort', giveUp, { once: true });
      this.waiting.push(enter);
    });
  }

  release(): void {
    const next = this.waiting[0];
    if (next) next();
    else this.free++;
  }
}
