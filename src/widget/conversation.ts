import type {
  AskRequest,
  ChatMessage,
  ErrorCode,
  HumanState,
  PageContext,
  PowSolution,
  StreamEvent,
} from '../shared/api.ts';
import { type Client, failure, RequestError } from './client.ts';
import { solve } from './pow.ts';
import type { Session } from './session.ts';

export interface Failure {
  code: ErrorCode | 'network';
  /** Epoch ms before which asking again is pointless. */
  retryAt?: number;
}

/** A message plus what only this page knows about it. */
export interface Turn extends ChatMessage {
  /** Stable across the switch from the client id to the server id. */
  key: string;
  clientId?: string;
  quote?: string;
  /** What is known about an answer that is being written. Undefined when the server has not said it. */
  stage?: 'sending' | 'verifying' | 'searching' | 'writing' | 'reconnecting';
  failure?: Failure;
  /** What the visitor typed as a way to reach them. Not kept beyond this page. */
  contact?: string;
  /** A message to staff that the server does not have yet. */
  delivery?: 'sending' | 'waiting' | 'failed';
}

/** Sent between the tabs of one site. */
export type TabMessage =
  | { type: 'token' }
  | { type: 'turn'; user: ChatMessage; answerId: string }
  | { type: 'message'; message: ChatMessage }
  /** Whether a person is involved, and a new message in such a conversation. */
  | { type: 'human'; human: HumanState | null }
  | { type: 'said'; message: ChatMessage }
  /** `signedOut`: whoever was signed in on the website no longer is. */
  | { type: 'reset'; signedOut?: boolean };

export interface ConversationOptions {
  client: Client;
  session: Session;
  /** The tag of the window, and whether the visitor has picked it. */
  lang(): string;
  chosen?(): boolean;
  /** Reads the page at the moment of asking. */
  page(quote?: string): PageContext;
  changed(): void;
  answered(turn: Turn): void;
  /** The server refused this question: the conversation is with a person now. */
  withHuman(question: Turn): void;
  broadcast(message: TabMessage): void;
}

interface Run {
  turn: Turn;
  abort: AbortController;
  /** Asked on this page, as opposed to resumed. */
  asked: boolean;
  /** Stopped before the server named the answer. */
  stopping: boolean;
}

const RESUME_DELAYS = [300, 1000, 2500, 5000];

function uuid(): string {
  // crypto.randomUUID needs a secure context.
  const bytes = Array.from(crypto.getRandomValues(new Uint8Array(16)));
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4}).(...).(...)/, '$1-$2-4$3-8$4-');
}

/** A message of the visitor, before the server has given it an id. */
export function written(text: string, page: PageContext, quote?: string): Turn {
  const clientId = uuid();
  return {
    key: clientId,
    id: clientId,
    clientId,
    role: 'user',
    text,
    status: 'done',
    createdAt: Date.now(),
    pageUrl: page.url,
    pageTitle: page.title,
    quote,
  };
}

export interface Conversation {
  readonly turns: Turn[];
  readonly busy: boolean;
  /** Grows with everything the visitor says on this page. */
  readonly said: number;
  /**
   * Replaces the content with the server's view, keeping identities so the display does not jump. `asOf`: what `said`
   * was when the server was asked. Returns false when the visitor was faster and the list is out of date.
   */
  load(messages: ChatMessage[], activeId: string | null, asOf: number): boolean;
  /** Shows messages kept from the previous page until load() brings the server's view. */
  restore(messages: ChatMessage[]): void;
  /** Returns false while another answer is being written. */
  ask(text: string, quote?: string): boolean;
  /** Asks the question behind a failed answer again. */
  retry(answer: Turn): void;
  /** Continues an answer that is being written on the server, after navigation or from another tab. */
  follow(): void;
  /** `visibleText` is what the visitor has seen: stopping must not make more appear. */
  stop(visibleText: string): void;
  receive(message: TabMessage): void;
  /** Takes in a message that was not asked for here, such as one from staff. Returns false when it is known. */
  add(message: ChatMessage): boolean;
  /** Shows a message to staff that is still to be sent. */
  queue(turn: Turn): void;
  /** The server has a queued message and calls it this. */
  deliver(turn: Turn, message: ChatMessage): void;
  /** Removes a message that could not be sent. */
  drop(turn: Turn): void;
  /** Forgets everything on this page. */
  clear(): void;
}

type Open = (signal: AbortSignal) => AsyncGenerator<StreamEvent>;

export function createConversation(opts: ConversationOptions): Conversation {
  const { client, session, changed, broadcast } = opts;
  let turns: Turn[] = [];
  let running: Run | null = null;
  let said = 0;

  const writing = () => turns.find((turn) => turn.status === 'streaming');
  const cancel = () => {
    running?.abort.abort();
    running = null;
  };

  const fail = (answer: Turn, code: Failure['code'], retryAfter?: number) => {
    answer.status = 'error';
    answer.stage = undefined;
    answer.failure = retryAfter ? { code, retryAt: Date.now() + retryAfter * 1000 } : { code };
  };

  const apply = (answer: Turn, event: StreamEvent) => {
    if (event.type === 'meta') {
      answer.id = event.messageId;
      // The visitor's clock may be wrong, and messages from staff are placed by time.
      answer.createdAt = event.userMessage.createdAt;
    } else if (event.type === 'status') answer.stage = event.stage;
    else if (event.type === 'sources') answer.sources = event.sources;
    else if (event.type === 'error') fail(answer, event.code);
    else if (event.type === 'delta') {
      answer.stage = undefined;
      answer.text += event.text;
    } else {
      Object.assign(answer, event.message, event.type === 'done' && { contact: event.contact });
      answer.stage = undefined;
      if (answer.status !== 'streaming') {
        broadcast({ type: 'message', message: event.message });
        if (answer.status === 'error') fail(answer, 'upstream_error');
        else opts.answered(answer);
      }
    }
    changed();
  };

  const stopOnServer = (run: Run, messageId: string) => {
    client.post('stop', { token: session.token, messageId }).catch(() => {});
    run.abort.abort();
  };

  const resume = (answer: Turn, signal: AbortSignal) =>
    client.stream<StreamEvent>('resume', { token: session.token, messageId: answer.id }, signal);

  async function run(answer: Turn, asked: boolean, open: Open): Promise<void> {
    const abort = new AbortController();
    const { signal } = abort;
    const own: Run = { turn: answer, abort, asked, stopping: false };
    running = own;
    for (let failures = 0; ; failures++) {
      let error: unknown;
      try {
        for await (const event of open(signal)) {
          if (signal.aborted) return;
          if (own.stopping) {
            if (event.type !== 'meta') continue;
            return stopOnServer(own, event.messageId);
          }
          if (event.type === 'delta') failures = 0;
          apply(answer, event);
          if (answer.status !== 'streaming') {
            running = null;
            return;
          }
        }
      } catch (err) {
        error = err;
      }
      if (signal.aborted || own.stopping) return;
      const { code, retryAfter } = failure(error);
      if (code === 'with_human') {
        running = null;
        const [question] = turns.splice(turns.indexOf(answer) - 1, 2);
        return opts.withHuman(question!);
      }
      if (!answer.id || code !== 'network' || failures >= RESUME_DELAYS.length) {
        running = null;
        fail(answer, code, retryAfter);
        return changed();
      }
      // The connection broke but the server keeps writing: pick the answer up where it is. That mostly works at once.
      if (failures) {
        answer.stage = 'reconnecting';
        changed();
      }
      await new Promise((resolve) => setTimeout(resolve, RESUME_DELAYS[failures]));
      open = () => resume(answer, signal);
    }
  }

  const revive = (answer: Turn) => {
    answer.status = 'streaming';
    answer.failure = undefined;
    answer.stage = 'reconnecting';
    changed();
  };

  const follow = () => {
    const newest = turns[turns.length - 1];
    // The server went on writing while there was no connection.
    if (newest?.id && newest.status === 'error' && newest.failure?.code === 'network') revive(newest);
    const answer = writing();
    if (!answer?.id || running || document.hidden) return;
    void run(answer, false, (signal) => resume(answer, signal));
  };

  async function* request(user: Turn, answer: Turn, page: PageContext, signal: AbortSignal) {
    let pow: PowSolution | undefined;
    for (let attempt = 0; ; attempt++) {
      const token = await session.ensure();
      // In the meantime the visitor may have started a new conversation or signed out.
      if (!turns.includes(user)) return;
      try {
        const body: AskRequest = {
          token,
          text: user.text,
          clientId: user.clientId!,
          page,
          lang: opts.lang(),
          chosen: opts.chosen?.(),
          pow,
        };
        for await (const event of client.stream<StreamEvent>('ask', body, signal)) {
          if (event.type === 'meta') {
            Object.assign(user, event.userMessage);
            broadcast({ type: 'turn', user: event.userMessage, answerId: event.messageId });
          }
          yield event;
        }
        return;
      } catch (err) {
        if (!(err instanceof RequestError) || attempt === 2) throw err;
        if (err.code === 'invalid_token') session.drop(token);
        else if (err.code === 'challenge_required' && err.challenge) {
          answer.stage = 'verifying';
          changed();
          pow = await solve(err.challenge);
          answer.stage = 'sending';
          changed();
        } else throw err;
      }
    }
  }

  const start = (user: Turn, page: PageContext) => {
    const answer: Turn = {
      ...user,
      key: uuid(),
      id: '',
      role: 'assistant',
      text: '',
      quote: undefined,
      status: 'streaming',
      stage: 'sending',
      pageUrl: page.url,
      pageTitle: page.title,
    };
    turns.push(answer);
    said++;
    changed();
    void run(answer, true, (signal) => request(user, answer, page, signal));
  };

  return {
    get turns() {
      return turns;
    },
    get busy() {
      return !!writing();
    },
    get said() {
      return said;
    },
    follow,

    restore(messages) {
      // What the previous page knew about an answer in the making is out of date.
      turns = messages.map((message) => ({ ...message, key: message.id, stage: undefined }));
    },

    load(messages, activeId, asOf) {
      // The server's list does not have this question yet, even if the answer is here already.
      if (running?.asked || said !== asOf) return false;
      cancel();
      const known = new Map(turns.map((turn) => [turn.id, turn]));
      const unsent = turns.filter((turn) => turn.delivery);
      turns = messages.map((message) => {
        const old = known.get(message.id);
        const turn = { ...message };
        // The page before this one may have shown more than the server's last save.
        if (old && turn.status === 'streaming' && old.text.length > turn.text.length) turn.text = old.text;
        if (turn.status === 'streaming' && turn.id !== activeId) turn.status = 'stopped';
        return Object.assign(old ?? { key: turn.id }, turn);
      });
      turns.push(...unsent);
      changed();
      follow();
      return true;
    },

    ask(text, quote) {
      if (writing()) return false;
      const page = opts.page(quote);
      const user = written(text, page, quote);
      turns.push(user);
      start(user, page);
      return true;
    },

    retry(answer) {
      const at = turns.indexOf(answer);
      const user = turns[at - 1];
      if (writing() || !user) return;
      if (answer.id && answer.failure?.code === 'network') {
        revive(answer);
        return follow();
      }
      // Without a server id the question may or may not have arrived: the same client id cannot duplicate it.
      if (answer.id) user.clientId = uuid();
      turns.splice(at - 1, 2);
      turns.push(user);
      start(user, opts.page(user.quote));
    },

    stop(visibleText) {
      const answer = writing();
      if (!answer) return;
      const own = running;
      running = null;
      answer.status = 'stopped';
      answer.stage = undefined;
      answer.text = visibleText;
      // Without an id the question is still on its way: run() stops the answer as soon as it has a name.
      if (own && answer.id) stopOnServer(own, answer.id);
      else if (own) own.stopping = true;
      changed();
    },

    receive(message) {
      if (message.type === 'reset') {
        cancel();
        turns = [];
      } else if (message.type === 'turn') {
        const { user, answerId } = message;
        if (turns.some((turn) => turn.id === user.id)) return;
        turns.push(
          { ...user, key: user.id },
          { ...user, key: answerId, id: answerId, role: 'assistant', text: '', status: 'streaming' },
        );
        follow();
      } else if (message.type === 'message') {
        const turn = turns.find((x) => x.id === message.message.id);
        if (!turn) return;
        if (running?.turn === turn) cancel();
        Object.assign(turn, message.message, { key: turn.key, stage: undefined });
      }
      changed();
    },

    add(message) {
      const same = turns.find((turn) => turn.id === message.id);
      if (same) {
        // The translation of a message can come later than the message.
        if (message.translation) {
          Object.assign(same, message);
          changed();
        }
        return false;
      }
      // Unsent messages stay last. Others keep the server's order, also when they arrive late.
      let at = turns.length;
      for (; at > 0; at--) {
        const { delivery, id, clientId, createdAt } = turns[at - 1]!;
        const known = id && id !== clientId;
        if (!delivery && !(known && createdAt > message.createdAt)) break;
      }
      turns.splice(at, 0, { ...message, key: message.id });
      changed();
      follow();
      return true;
    },

    queue(turn) {
      turns.push(turn);
      changed();
    },

    deliver(turn, message) {
      // After a lost response it may be here already, from the stream or from a page load.
      turns = turns.filter((other) => other === turn || other.id !== message.id);
      Object.assign(turn, message, { delivery: undefined });
      said++;
      changed();
    },

    drop(turn) {
      turns = turns.filter((other) => other !== turn);
      changed();
    },

    clear() {
      cancel();
      turns = [];
      changed();
    },
  };
}
