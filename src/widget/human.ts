import type {
  ChatMessage,
  HumanRequest,
  HumanResponse,
  HumanState,
  LiveEvent,
  LiveRequest,
  PageContext,
  SayRequest,
  SayResponse,
  TypingRequest,
} from '../shared/api.ts';
import { type Client, RequestError } from './client.ts';
import { type Conversation, type TabMessage, type Turn, written } from './conversation.ts';
import type { Session } from './session.ts';

/** How long "is typing" stays after the last sign of it, and how often the visitor's own typing is reported. */
const TYPING_SHOWN_MS = 6000;
const TYPING_SENT_MS = 3000;
/** After a connection that held this long, the next pause is short again. */
const STABLE_MS = 10_000;
const MAX_PAUSE_MS = 30_000;
/** How often a connection that only waits for staff to step in is tried again. */
const MAX_WATCH_FAILURES = 4;
/** Everything else is an answer: trying again would not change it. */
const TEMPORARY = ['network', 'rate_limited', 'busy', 'internal', 'upstream_error'];

export interface HumanOptions {
  client: Client;
  session: Session;
  chat: Conversation;
  page(): PageContext;
  changed(): void;
  /** The state is another one, and not because of another tab. */
  moved(): void;
  /** A message that is new here. */
  arrived(message: ChatMessage): void;
  broadcast(message: TabMessage): void;
}

/**
 * What else there is to show. requesting: a person was asked for just now. failed: that did not get through.
 * offline: the connection is being restored. typing: staff is writing.
 */
export type Note = 'requesting' | 'failed' | 'offline' | 'typing';

/** Talking to a person. The messages are in the conversation; this keeps the state and the connection. */
export interface Human {
  /** Null while the assistant answers. */
  readonly state: HumanState | null;
  readonly note: Note | null;
  /** Puts back what the previous page knew, until load(). */
  restore(state: HumanState | null): void;
  /** The server's view. `last` is the newest message it came with; undefined when they were not used. */
  load(state: HumanState | null, last: string | undefined): void;
  /** Asks for a person. False: nobody is available. */
  request(): Promise<boolean>;
  /** Back to the assistant, from the queue or from a conversation. */
  leave(): Promise<void>;
  /** Stays connected while the assistant answers, because staff may step in. The server knows when that is over. */
  watch(): void;
  say(text: string): void;
  /** Sends a message that is not in the conversation yet. */
  send(turn: Turn): void;
  /** The visitor is typing. */
  typed(): void;
  /** Browsers allow about six connections to a server, so a tab that nobody sees gives its one back. */
  pause(): void;
  resume(): void;
  receive(message: TabMessage): void;
  clear(): void;
}

export function createHuman(opts: HumanOptions): Human {
  const { client, session, chat, changed, broadcast } = opts;
  let state: HumanState | null = null;
  /** `state` may be out of date: the stream begins with the truth. */
  let unsure = false;
  let watching = false;
  let note: Note | null = null;
  let typingTimer: ReturnType<typeof setTimeout>;
  let typedAt = 0;
  let connection: AbortController | null = null;
  /** Newest message from the stream or a page load. Messages that came another way do not count: some may be missing. */
  let cursor: string | undefined;
  let flushing = false;
  /** Counts the conversations on this page: an answer that was meant for an earlier one is of no use. */
  let life = 0;
  let held: ChatMessage[] = [];
  const sleepers = new Set<() => void>();

  const rest = (attempt: number, retryAfter = 0) =>
    new Promise<void>((resolve) => {
      const pause = Math.min(MAX_PAUSE_MS, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2);
      const wake = () => {
        clearTimeout(timer);
        sleepers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, Math.max(pause, retryAfter * 1000));
      sleepers.add(wake);
    });
  const wakeAll = () => {
    for (const wake of Array.from(sleepers)) wake();
  };

  const setNote = (next: Note | null) => {
    if (note === next) return;
    note = next;
    changed();
  };
  const endNote = (which: Note) => {
    if (note === which) setNote(null);
  };

  const disconnect = () => {
    connection?.abort();
    connection = null;
    endNote('offline');
    endNote('typing');
  };

  const setState = (next: HumanState | null, mine = true) => {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    note = null;
    // When it is over the server ends the stream, after the notice that says so.
    if (next) void connect();
    if (mine) {
      broadcast({ type: 'human', human: next });
      opts.moved();
    }
    changed();
  };

  const take = (message: ChatMessage, mine: boolean) => {
    // The stream may bring the visitor's own message back before /v1/say has told its id.
    if (flushing && message.role === 'user') {
      held.push(message);
      return;
    }
    if (!chat.add(message)) return;
    if (message.mode === 'human') endNote('typing');
    if (mine) broadcast({ type: 'said', message });
    opts.arrived(message);
  };

  const apply = (event: LiveEvent) => {
    if (event.type === 'typing') {
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => endNote('typing'), TYPING_SHOWN_MS);
      if (state?.stage === 'active') setNote('typing');
    } else if (event.type === 'message') {
      cursor = event.message.id;
      take(event.message, true);
    } else {
      unsure = false;
      setState(event.human);
    }
  };

  /** The server does not know this token. Signing in may have brought another one: false if there is none. */
  const isReplaced = (token: string) => {
    session.drop(token);
    return !!session.token;
  };

  async function connect(): Promise<void> {
    if (connection || document.hidden) return;
    const own = new AbortController();
    connection = own;
    const { signal } = own;
    const isTalk = () => !!state || unsure;
    for (let failures = 0; (isTalk() || watching) && session.token; failures++) {
      const since = Date.now();
      const { token } = session;
      let retryAfter: number | undefined;
      try {
        const body: LiveRequest = { token, after: cursor, watch: watching };
        for await (const event of client.stream<LiveEvent>('live', body, signal)) {
          if (signal.aborted) return;
          if (note === 'offline') {
            setNote(null);
            // What could not be sent has no reason to wait any longer.
            wakeAll();
          }
          apply(event);
        }
        // Ended at once: nobody can step in.
        if (!signal.aborted && Date.now() - since < STABLE_MS) watching = false;
      } catch (err) {
        if (signal.aborted) return;
        const error = failure(err);
        retryAfter = error.retryAfter;
        if (!TEMPORARY.includes(error.code) && !(error.code === 'invalid_token' && isReplaced(token))) {
          unsure = false;
          watching = false;
          setState(null);
        }
      }
      if (signal.aborted) return;
      if (Date.now() - since > STABLE_MS) failures = 0;
      if (!isTalk() && (!watching || failures === MAX_WATCH_FAILURES)) break;
      if (failures && isTalk()) setNote('offline');
      await rest(failures, retryAfter);
      if (signal.aborted) return;
    }
    if (connection === own) connection = null;
  }

  const verify = () => {
    unsure = true;
    void connect();
  };

  /** Sends what is waiting, one after the other, so that messages arrive in the order they were written. */
  async function flush(): Promise<void> {
    if (flushing) return;
    flushing = true;
    for (let failures = 0; ; ) {
      const turn = chat.turns.find(({ delivery }) => delivery && delivery !== 'failed');
      if (!turn) break;
      const token = session.token!;
      try {
        const body: SayRequest = {
          token,
          text: turn.text,
          clientId: turn.clientId!,
          page: { url: turn.pageUrl!, title: turn.pageTitle! },
        };
        const { message } = await client.post<SayResponse>('say', body);
        failures = 0;
        // Not after the conversation was deleted in the meantime.
        if (chat.turns.includes(turn)) {
          chat.deliver(turn, message);
          broadcast({ type: 'said', message });
        }
      } catch (err) {
        const { code, retryAfter } = failure(err);
        const isGone = code === 'invalid_token';
        if (isGone && isReplaced(token)) continue;
        const temporary = TEMPORARY.includes(code);
        turn.delivery = temporary ? 'waiting' : 'failed';
        changed();
        if (temporary) await rest(failures++, retryAfter);
        // Nobody is there any more. The stream has the notice that says so.
        else if (code === 'conflict') verify();
        else if (isGone) {
          disconnect();
          setState(null);
        }
      }
    }
    flushing = false;
    for (const message of held.splice(0)) take(message, false);
  }

  async function request(): Promise<boolean> {
    if (state || note === 'requesting') return true;
    setNote('requesting');
    const own = life;
    let token = '';
    try {
      token = await session.ensure();
      if (own !== life) return true;
      const body: HumanRequest = { token, action: 'request', page: opts.page() };
      const { human } = await client.post<HumanResponse>('human', body);
      if (own !== life) return true;
      setNote(null);
      setState(human);
      return !!human;
    } catch (err) {
      // The next attempt starts a new conversation.
      if (failure(err).code === 'invalid_token') session.drop(token);
      if (own === life) setNote('failed');
      return true;
    }
  }

  const send = (turn: Turn) => {
    chat.queue({ ...turn, delivery: 'sending' });
    void flush();
    if (!state) verify();
  };

  const clear = () => {
    life++;
    state = null;
    unsure = false;
    watching = false;
    note = null;
    cursor = undefined;
    held = [];
    disconnect();
    wakeAll();
    changed();
  };

  return {
    get state() {
      return state;
    },
    get note() {
      return note;
    },
    request,
    send,

    restore(next) {
      state = next;
    },

    load(next, last) {
      if (last) cursor = last;
      // Something may have happened since the server wrote this.
      unsure = !next && !!state;
      state = next ?? state;
      disconnect();
      void connect();
      void flush();
      changed();
    },

    async leave() {
      setNote(null);
      if (!state) return;
      const { token } = session;
      setState(null);
      const body: HumanRequest = { token: token!, action: 'leave', page: opts.page() };
      await client.post('human', body).catch(() => session.token === token && verify());
    },

    watch() {
      watching = true;
      void connect();
    },

    say: (text) => send(written(text, opts.page())),

    typed() {
      if (state?.stage !== 'active' || Date.now() - typedAt < TYPING_SENT_MS) return;
      typedAt = Date.now();
      client.post('typing', { token: session.token! } satisfies TypingRequest).catch(() => {});
    },

    pause: disconnect,

    resume() {
      // After a change of network the old connection may be dead without knowing it.
      disconnect();
      wakeAll();
      void connect();
      void flush();
    },

    receive(message) {
      if (message.type === 'human') setState(message.human, false);
      else if (message.type === 'said') take(message.message, false);
      else if (message.type === 'reset') clear();
    },

    clear,
  };
}

const failure = (err: unknown) => (err instanceof RequestError ? err : new RequestError('network'));
