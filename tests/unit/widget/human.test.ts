import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, HumanState, LiveEvent } from '../../../src/shared/api.ts';
import { type Client, RequestError } from '../../../src/widget/client.ts';
import { createConversation, type TabMessage } from '../../../src/widget/conversation.ts';
import { createHuman } from '../../../src/widget/human.ts';
import type { Session } from '../../../src/widget/session.ts';

const page = { url: 'https://a.com/', title: 'A' };
const document = { hidden: false };
const waiting: HumanState = { stage: 'waiting', since: 1, position: 3 };
const active: HumanState = { stage: 'active', since: 2, agent: 'Li' };

let clock = 0;
const message = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'assistant',
  mode: 'human',
  author: 'Li',
  text: id,
  status: 'done',
  createdAt: ++clock,
  pageUrl: null,
  pageTitle: null,
  ...over,
});
const own = (id: string, text: string) => message(id, { role: 'user', text, mode: undefined });
const notice = (id: string, text: string) => message(id, { mode: 'notice', text });

/** One connection to /v1/live that the test holds in its hand. */
interface Line {
  after?: string;
  watch?: boolean;
  open: boolean;
  push(...events: LiveEvent[]): Promise<void>;
  end(): Promise<void>;
}
type Reply = (body: Record<string, unknown>) => unknown;

/** Lets everything that is ready run, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** A tab: the real conversation and live connection, with a server made of `replies` and `lines`. */
function tab(replies: Record<string, Reply> = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const lines: Line[] = [];
  const others: ((message: TabMessage) => void)[] = [];
  const down = { live: false };
  const client: Client = {
    async post<T>(path: string, body: unknown) {
      calls.push({ path, body: body as Record<string, unknown> });
      const result = await replies[path]?.(body as Record<string, unknown>);
      if (result instanceof Error) throw result;
      return result as T;
    },
    async *stream<T>(path: string, body: unknown, signal: AbortSignal) {
      calls.push({ path, body: body as Record<string, unknown> });
      if (path !== 'live') throw replies[path]?.(body as Record<string, unknown>);
      if (down.live) throw new RequestError('network');
      const queue: (LiveEvent | null)[] = [];
      let wake = () => {};
      const push = async (...events: (LiveEvent | null)[]) => {
        queue.push(...events);
        wake();
        await settle();
      };
      const line: Line = {
        ...(body as { after?: string; watch?: boolean }),
        open: true,
        push,
        end: () => push(null),
      };
      lines.push(line);
      signal.addEventListener('abort', () => void push(null));
      try {
        for (;;) {
          for (const event of queue.splice(0)) {
            if (!event) return;
            yield event as T;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
            if (queue.length) resolve();
          });
        }
      } finally {
        line.open = false;
      }
    },
  };
  let token: string | null = 't';
  const session = {
    get token() {
      return token;
    },
    set: (next) => {
      token = next;
    },
    drop: (refused) => {
      if (token === refused) token = null;
    },
    ensure: async () => {
      await replies.session?.({});
      token ??= 'new';
      return token;
    },
  } as Session;
  const broadcast = (m: TabMessage) => {
    for (const receive of others) receive(structuredClone(m));
  };
  const arrived = vi.fn();
  const changed = () => {};
  const chat = createConversation({
    client,
    session,
    lang: () => 'en',
    page: () => page,
    changed,
    answered: vi.fn(),
    withHuman: (question) => human.send(question),
    broadcast,
  });
  const human = createHuman({
    client,
    session,
    chat,
    page: () => page,
    changed,
    moved: vi.fn(),
    arrived,
    broadcast,
  });
  const texts = () => chat.turns.map((turn) => turn.text);
  const sent = (path: string) => calls.filter((call) => call.path === path).map((call) => call.body);
  return { human, chat, calls, sent, lines, down, texts, arrived, others, token: () => token };
}

beforeEach(() => {
  document.hidden = false;
  vi.stubGlobal('document', document);
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(1);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A tab in a conversation with Li. */
async function talking(replies: Record<string, Reply> = {}) {
  const t = tab(replies);
  t.human.load(active, undefined);
  await settle();
  await t.lines[0]!.push({ type: 'state', human: active });
  return t;
}

describe('asking for a person', () => {
  it('goes from the queue to a conversation and back, with one connection', async () => {
    const t = tab({ human: () => ({ human: waiting }) });
    expect(await t.human.request()).toBe(true);
    await settle();
    expect(t.human.state).toEqual(waiting);
    const line = t.lines[0]!;
    await line.push(
      { type: 'state', human: waiting },
      { type: 'message', message: notice('n1', 'human.waiting') },
      { type: 'state', human: { ...waiting, position: 1 } },
      { type: 'message', message: notice('n2', 'human.joined') },
      { type: 'state', human: active },
      { type: 'typing' },
    );
    expect(t.human.note).toBe('typing');
    await line.push({ type: 'message', message: message('hello') });
    expect(t.human.note).toBeNull();
    // The state may come before the notice that explains it.
    await line.push({ type: 'state', human: null }, { type: 'message', message: notice('n3', 'human.left') });
    await line.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.human.state).toBeNull();
    expect(t.texts()).toEqual(['human.waiting', 'human.joined', 'hello', 'human.left']);
    expect(t.lines).toHaveLength(1);
  });

  it('says when nobody is available, and opens no connection', async () => {
    const t = tab({ human: () => ({ human: null }) });
    expect(await t.human.request()).toBe(false);
    await settle();
    expect(t.human.note).toBeNull();
    expect(t.lines).toHaveLength(0);
  });

  it('keeps a failed request apart from nobody being there', async () => {
    const t = tab({ human: () => new RequestError('network') });
    expect(await t.human.request()).toBe(true);
    expect(t.human).toMatchObject({ state: null, note: 'failed' });
    await t.human.leave();
    expect(t.human.note).toBeNull();
    expect(t.sent('human')).toHaveLength(1);
  });

  it('does not ask in the next conversation when this one ends first', async () => {
    let create = () => {};
    const t = tab({
      session: () => new Promise<void>((resolve) => (create = resolve)),
      human: () => ({ human: waiting }),
    });
    const asked = t.human.request();
    t.human.clear();
    create();
    await asked;
    expect(t.sent('human')).toEqual([]);
    expect(t.human).toMatchObject({ state: null, note: null });
  });

  it('does not wait in the next conversation when the answer was for the last one', async () => {
    let answer = (_: unknown) => {};
    const t = tab({ human: () => new Promise((resolve) => (answer = resolve)) });
    const asked = t.human.request();
    await settle();
    t.human.clear();
    answer({ human: waiting });
    await asked;
    expect(t.human).toMatchObject({ state: null, note: null });
    expect(t.lines).toHaveLength(0);
  });

  it('asks once, however often the button is pressed', async () => {
    const t = tab({ human: () => ({ human: waiting }) });
    await Promise.all([t.human.request(), t.human.request()]);
    await t.human.request();
    expect(t.sent('human')).toHaveLength(1);
  });

  it('shows the truth again when leaving did not get through', async () => {
    const t = await talking({ human: () => new RequestError('network') });
    await t.lines[0]!.end();
    await t.human.leave();
    await vi.advanceTimersByTimeAsync(2000);
    await t.lines[1]!.push({ type: 'state', human: active });
    expect(t.human.state).toEqual(active);
  });
});

describe('the connection', () => {
  it('comes back after the last message it brought, with growing pauses, and repeats nothing', async () => {
    const t = await talking();
    await t.lines[0]!.push({ type: 'message', message: message('one') });
    t.down.live = true;
    await t.lines[0]!.end();
    const attempts: number[] = [];
    for (let second = 0; second < 40; second++) {
      const before = t.sent('live').length;
      await vi.advanceTimersByTimeAsync(1000);
      if (t.sent('live').length > before) attempts.push(second + 1);
    }
    expect(attempts).toEqual([1, 3, 7, 15, 31]);
    expect(t.human.note).toBe('offline');
    t.down.live = false;
    t.human.resume();
    await settle();
    const line = t.lines[1]!;
    expect(line.after).toBe('one');
    await line.push(
      { type: 'state', human: active },
      { type: 'message', message: { ...message('one'), id: 'one' } },
      { type: 'message', message: message('two') },
    );
    expect(t.texts()).toEqual(['one', 'two']);
    expect(t.human.note).toBeNull();
  });

  it('is open only while the tab is visible', async () => {
    const t = await talking();
    document.hidden = true;
    t.human.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.lines.map((line) => line.open)).toEqual([false]);
    document.hidden = false;
    t.human.resume();
    await settle();
    expect(t.lines.map((line) => line.open)).toEqual([false, true]);
  });

  it('ends for good when the server refuses it', async () => {
    const t = await talking({ human: () => ({ human: null }) });
    vi.spyOn(t.lines, 'push').mockImplementation(() => {
      throw new RequestError('invalid_token');
    });
    await t.lines[0]!.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.human.state).toBeNull();
    expect(t.sent('live')).toHaveLength(2);
  });

  it('asks again instead of believing a page load that is older than the request', async () => {
    const t = tab();
    t.human.restore(waiting);
    t.human.load(null, 'm1');
    await settle();
    expect(t.lines[0]!.after).toBe('m1');
    await t.lines[0]!.push({ type: 'state', human: active });
    expect(t.human.state).toEqual(active);
    t.human.load(null, 'm1');
    await settle();
    await t.lines[1]!.push({ type: 'state', human: null });
    expect(t.human.state).toBeNull();
  });
});

describe('staff who step in', () => {
  const nobody: LiveEvent = { type: 'state', human: null };

  it('are there at once, and may come back after they left', async () => {
    const t = tab();
    t.human.watch();
    await settle();
    expect(t.lines[0]!.watch).toBe(true);
    await t.lines[0]!.push(nobody);
    await vi.advanceTimersByTimeAsync(60_000);
    await t.lines[0]!.push(
      { type: 'message', message: notice('n1', 'human.joined') },
      { type: 'state', human: active },
      { type: 'message', message: message('hello') },
    );
    expect(t.human.state).toEqual(active);
    expect(t.arrived).toHaveBeenCalledTimes(2);
    await t.lines[0]!.push({ type: 'message', message: notice('n2', 'human.left') }, nobody);
    await t.lines[0]!.end();
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.lines.map(({ open, after }) => ({ open, after }))).toEqual([
      { open: false, after: undefined },
      { open: true, after: 'n2' },
    ]);
  });

  it('are not waited for once the server ends the connection at once', async () => {
    const t = tab();
    t.human.watch();
    await settle();
    await t.lines[0]!.push(nobody);
    await t.lines[0]!.end();
    await vi.advanceTimersByTimeAsync(60_000);
    t.human.resume();
    await settle();
    expect(t.lines).toHaveLength(1);
    // Until the next answer.
    t.human.watch();
    await settle();
    expect(t.lines).toHaveLength(2);
  });

  it('are waited for without a word about the connection, and not for ever without one', async () => {
    const t = tab();
    t.down.live = true;
    t.human.watch();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.human.note).toBeNull();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(t.sent('live')).toHaveLength(5);
    t.down.live = false;
    t.human.resume();
    await settle();
    expect(t.lines[0]!.open).toBe(true);
  });

  it('need no connection of a tab that nobody sees', async () => {
    const t = tab();
    document.hidden = true;
    t.human.watch();
    await settle();
    expect(t.lines).toHaveLength(0);
    document.hidden = false;
    t.human.resume();
    await settle();
    expect(t.lines[0]!.watch).toBe(true);
  });
});

describe('messages to staff', () => {
  it('shows a message once when it comes back before the server has answered', async () => {
    let answer = (_: unknown) => {};
    const t = await talking({ say: () => new Promise((resolve) => (answer = resolve)) });
    t.human.say('hi');
    await settle();
    const mine = own('m1', 'hi');
    await t.lines[0]!.push(
      { type: 'message', message: mine },
      { type: 'message', message: message('hello') },
    );
    expect(t.texts()).toEqual(['hello', 'hi']);
    answer({ message: mine });
    await settle();
    expect(t.texts()).toEqual(['hello', 'hi']);
    expect(t.chat.turns[1]).toMatchObject({ id: 'm1', delivery: undefined });
  });

  it('keeps what was written offline and sends it in order, each under its own id', async () => {
    let offline = true;
    const t = await talking({
      say: ({ text }) => (offline ? new RequestError('network') : { message: own(`s-${text}`, `${text}`) }),
    });
    t.human.say('first');
    t.human.say('second');
    await vi.advanceTimersByTimeAsync(8000);
    expect(t.chat.turns.map((turn) => turn.delivery)).toEqual(['waiting', 'sending']);
    offline = false;
    t.human.resume();
    await settle();
    expect(t.chat.turns.map((turn) => [turn.id, turn.delivery])).toEqual([
      ['s-first', undefined],
      ['s-second', undefined],
    ]);
    const bodies = t.sent('say');
    const ids = (text: string) => new Set(bodies.filter((b) => b.text === text).map((b) => b.clientId));
    expect(ids('first').size).toBe(1);
    expect(ids('second').size).toBe(1);
    expect(bodies.slice(-2).map((b) => b.text)).toEqual(['first', 'second']);
  });

  it('sends what is waiting as soon as the connection is back', async () => {
    const t = await talking({
      say: () => (t.down.live ? new RequestError('network') : { message: own('s', 'late') }),
    });
    t.down.live = true;
    await t.lines[0]!.end();
    await vi.advanceTimersByTimeAsync(2000);
    t.human.say('late');
    // Both have paused for longer and longer; the message would be tried again two seconds after the connection.
    await vi.advanceTimersByTimeAsync(40_000);
    t.down.live = false;
    await vi.advanceTimersByTimeAsync(19_500);
    expect(t.chat.turns[0]!.delivery).toBe('waiting');
    await t.lines[1]!.push({ type: 'state', human: active });
    expect(t.chat.turns[0]).toMatchObject({ id: 's', delivery: undefined });
  });

  it('keeps the text when the person has left in the meantime', async () => {
    const t = await talking({ say: () => new RequestError('conflict') });
    t.human.say('are you there?');
    await settle();
    expect(t.chat.turns).toMatchObject([{ text: 'are you there?', delivery: 'failed' }]);
    expect(t.sent('say')).toHaveLength(1);
  });

  it('goes on without the person when the conversation was deleted', async () => {
    const t = await talking({ say: () => new RequestError('invalid_token') });
    t.human.say('are you there?');
    await settle();
    expect(t.chat.turns).toMatchObject([{ text: 'are you there?', delivery: 'failed' }]);
    // Sending it again now asks the assistant, in a new conversation.
    expect(t.human.state).toBeNull();
    expect(t.token()).toBeNull();
    expect(t.lines[0]!.open).toBe(false);
  });

  it('sends a question to staff when another tab has started a conversation with them', async () => {
    const t = tab({
      ask: () => new RequestError('with_human'),
      say: ({ text }) => ({ message: own('m1', `${text}`) }),
    });
    t.chat.ask('Can I change plans?');
    await settle();
    expect(t.chat.turns).toMatchObject([{ id: 'm1', role: 'user', text: 'Can I change plans?' }]);
    expect(t.sent('say')[0]!.clientId).toBe(t.sent('ask')[0]!.clientId);
    await t.lines[0]!.push({ type: 'state', human: active });
    expect(t.human.state).toEqual(active);
  });

  it('reports typing at most every three seconds, and only to a person', async () => {
    const t = tab({ typing: () => ({ ok: true }) });
    t.human.restore(waiting);
    t.human.typed();
    expect(t.sent('typing')).toHaveLength(0);
    t.human.restore(active);
    for (let i = 0; i < 50; i++) {
      t.human.typed();
      vi.advanceTimersByTime(100);
    }
    expect(t.sent('typing')).toHaveLength(2);
  });
});

describe('two tabs', () => {
  it('share the state and the messages; the hidden one has no connection and later no duplicates', async () => {
    const front = tab({ human: () => ({ human: waiting }) });
    const back = tab();
    front.others.push((m) => {
      document.hidden = true;
      back.human.receive(m);
      document.hidden = false;
    });
    const echoed = vi.fn();
    back.others.push(echoed);
    await front.human.request();
    await settle();
    const hello = message('hello');
    await front.lines[0]!.push({ type: 'state', human: active }, { type: 'message', message: hello });
    expect(back.human.state).toEqual(active);
    expect(back.texts()).toEqual(['hello']);
    expect(back.arrived).toHaveBeenCalledTimes(1);
    expect(back.lines).toHaveLength(0);
    expect(echoed).not.toHaveBeenCalled();

    back.human.resume();
    await settle();
    await back.lines[0]!.push({ type: 'state', human: active }, { type: 'message', message: hello });
    expect(back.texts()).toEqual(['hello']);

    back.human.receive({ type: 'reset' });
    await settle();
    expect(back.human.state).toBeNull();
    expect(back.lines[0]!.open).toBe(false);
  });

  it('hands a late translation on to the other tabs, and does not call it news', async () => {
    const t = await talking();
    const told: TabMessage[] = [];
    t.others.push((m) => told.push(m));
    const said = message('s9', { text: '你好' });
    const line = t.lines.at(-1)!;
    await line.push({ type: 'message', message: said });
    const news = t.arrived.mock.calls.length;
    const late = {
      ...said,
      lang: 'en',
      text: 'Hello',
      translation: { lang: 'zh', text: '你好', state: 'ok' as const },
    };
    await line.push({ type: 'message', message: late });
    expect(t.arrived).toHaveBeenCalledTimes(news);
    expect(told.filter(({ type }) => type === 'said')).toEqual([
      { type: 'said', message: said },
      { type: 'said', message: late },
    ]);
  });
});
