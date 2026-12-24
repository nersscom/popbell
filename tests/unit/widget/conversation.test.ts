import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, StreamEvent } from '../../../src/shared/api.ts';
import { type Client, createClient, RequestError } from '../../../src/widget/client.ts';
import { createConversation, type TabMessage } from '../../../src/widget/conversation.ts';
import { createSession, type Session } from '../../../src/widget/session.ts';
import type { Store } from '../../../src/widget/storage.ts';

beforeAll(() => void vi.stubGlobal('document', { hidden: false }));

type Script = (StreamEvent | Error)[];

const message = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'assistant',
  text: '',
  status: 'streaming',
  createdAt: 1,
  pageUrl: null,
  pageTitle: null,
  ...over,
});
const meta: StreamEvent = {
  type: 'meta',
  userMessage: message('u1', { role: 'user', text: 'hi', status: 'done' }),
  messageId: 'a1',
};
const done = (text: string): StreamEvent => ({
  type: 'done',
  message: message('a1', { text, status: 'done' }),
});

function setup(scripts: Script[], session: Partial<Session> = {}, chosen?: () => boolean) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const client: Client = {
    async post<T>(path: string, body: unknown) {
      calls.push({ path, body: body as Record<string, unknown> });
      return { ok: true } as T;
    },
    async *stream<T>(path: string, body: unknown) {
      calls.push({ path, body: body as Record<string, unknown> });
      for (const step of scripts.shift() ?? []) {
        await Promise.resolve();
        if (step instanceof Error) throw step;
        yield step as T;
      }
    },
  };
  let token: string | null = 't1';
  const sent: TabMessage[] = [];
  const chat = createConversation({
    client,
    session: {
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
        token ??= 't2';
        return token;
      },
      refresh: () => token,
      setChallenge() {},
      prepare() {},
      ...session,
    } as Session,
    lang: () => 'en',
    chosen,
    page: () => ({ url: 'https://a.com/', title: 'A' }),
    changed() {},
    answered: vi.fn(),
    withHuman: vi.fn(),
    broadcast: (m) => sent.push(m),
  });
  const settled = () => vi.waitFor(() => expect(chat.busy).toBe(false), { timeout: 3000 });
  return { chat, calls, sent, settled };
}

describe('Conversation', () => {
  it('keeps a question that was asked and answered while the list of the server was on its way', async () => {
    const { chat, settled } = setup([[meta, done('Hello')]]);
    const asOf = chat.said;
    chat.ask('hi');
    await settled();
    expect(chat.load([], null, asOf)).toBe(false);
    expect(chat.turns.map((turn) => turn.text)).toEqual(['hi', 'Hello']);
    // A list that was asked for afterwards is up to date.
    expect(chat.load([], null, chat.said)).toBe(true);
    expect(chat.turns).toEqual([]);
  });

  it('streams an answer and tells the other tabs', async () => {
    const { chat, sent, settled } = setup([
      [meta, { type: 'delta', text: 'Hel' }, { type: 'delta', text: 'lo' }, done('Hello')],
    ]);
    expect(chat.ask('hi')).toBe(true);
    expect(chat.ask('again')).toBe(false);
    await settled();
    expect(chat.turns.map((t) => [t.id, t.text])).toEqual([
      ['u1', 'hi'],
      ['a1', 'Hello'],
    ]);
    expect(sent.map((m) => m.type)).toEqual(['turn', 'message']);
  });

  it('resumes when the connection breaks and never repeats text', async () => {
    const { chat, calls, settled } = setup([
      [meta, { type: 'delta', text: 'Hel' }],
      [
        { type: 'snapshot', message: message('a1', { text: 'Hello wo' }) },
        { type: 'delta', text: 'rld' },
        done('Hello world'),
      ],
    ]);
    chat.ask('hi');
    await settled();
    expect(calls.map((c) => c.path)).toEqual(['ask', 'resume']);
    expect(chat.turns[1]!.text).toBe('Hello world');
  });

  it('retries with the same client id while it is unknown whether the question arrived', async () => {
    const { chat, calls, settled } = setup([[new RequestError('network')], [meta, done('ok')]]);
    chat.ask('hi');
    await settled();
    expect(chat.turns[1]).toMatchObject({ status: 'error', failure: { code: 'network' } });
    chat.retry(chat.turns[1]!);
    await settled();
    expect(calls[0]!.body.clientId).toBe(calls[1]!.body.clientId);
    expect(chat.turns.map((t) => t.text)).toEqual(['hi', 'ok']);
  });

  it('uses a new client id when the server failed to answer', async () => {
    const { chat, calls, settled } = setup([
      [meta, { type: 'error', code: 'upstream_error', message: '' }],
      [meta, done('ok')],
    ]);
    chat.ask('hi');
    await settled();
    chat.retry(chat.turns[1]!);
    await settled();
    expect(calls[0]!.body.clientId).not.toBe(calls[1]!.body.clientId);
  });

  it('solves a challenge and asks again', async () => {
    const { chat, calls, settled } = setup([
      [new RequestError('challenge_required', '', undefined, { c: 'x', bits: 4 })],
      [meta, done('ok')],
    ]);
    chat.ask('hi');
    await settled();
    expect(calls[1]!.body.pow).toMatchObject({ c: 'x' });
    expect(chat.turns[1]!.text).toBe('ok');
  });

  it('starts a new session when the token is no longer valid', async () => {
    const { chat, calls, settled } = setup([[new RequestError('invalid_token')], [meta, done('ok')]]);
    chat.ask('hi');
    await settled();
    expect(calls.map((c) => c.body.token)).toEqual(['t1', 't2']);
  });

  it('asks again with the token that has replaced the refused one', async () => {
    let token = 'guest';
    const session = {
      ensure: async () => token,
      // Signing in, here or in another tab, has given this conversation a new token.
      drop: () => {
        token = 'member';
      },
    };
    const { chat, calls, settled } = setup(
      [[new RequestError('invalid_token')], [meta, done('ok')]],
      session,
    );
    chat.ask('hi');
    await settled();
    expect(calls.map((c) => c.body.token)).toEqual(['guest', 'member']);
  });

  it('reports how long to wait after rate limiting', async () => {
    const { chat, settled } = setup([[new RequestError('rate_limited', '', 30)]]);
    chat.ask('hi');
    await settled();
    expect(chat.turns[1]!.failure!.retryAt! - Date.now()).toBeGreaterThan(28_000);
  });

  it('keeps only the visible text when stopped, and stops on the server even before the answer has an id', async () => {
    const { chat, calls, settled } = setup([[meta, { type: 'delta', text: 'late' }, done('late')]]);
    chat.ask('hi');
    chat.stop('');
    await settled();
    await vi.waitFor(() => expect(calls.map((c) => c.path)).toEqual(['ask', 'stop']));
    expect(calls[1]!.body.messageId).toBe('a1');
    expect(chat.turns[1]).toMatchObject({ status: 'stopped', text: '' });
  });

  it('picks up a running answer after navigation, starting from the cached text', async () => {
    const { chat, calls, settled } = setup([
      [{ type: 'snapshot', message: message('a1', { text: 'Hello wo' }) }, done('Hello world')],
    ]);
    chat.load(
      [message('u1', { role: 'user', status: 'done' }), message('a1', { text: 'Hel' })],
      'a1',
      chat.said,
    );
    await settled();
    expect(calls[0]).toMatchObject({ path: 'resume', body: { messageId: 'a1' } });
    expect(chat.turns[1]!.text).toBe('Hello world');
  });

  it('mirrors a question asked in another tab', async () => {
    const { chat, settled } = setup([
      [{ type: 'snapshot', message: message('a1', { text: 'x' }) }, done('xyz')],
    ]);
    const turn: TabMessage = {
      type: 'turn',
      user: (meta as { userMessage: ChatMessage }).userMessage,
      answerId: 'a1',
    };
    chat.receive(turn);
    chat.receive(turn);
    await settled();
    expect(chat.turns.map((t) => t.text)).toEqual(['hi', 'xyz']);
    chat.receive({ type: 'reset' });
    expect(chat.turns).toEqual([]);
  });

  it('puts a late message where the server has it, and before what is not sent yet', async () => {
    const { chat } = setup([]);
    const at = (id: string, createdAt: number) => message(id, { status: 'done', createdAt, mode: 'human' });
    chat.load([at('a', 10), at('c', 30)], null, chat.said);
    chat.queue({ ...at('unsent', 5), key: 'k', clientId: 'unsent', role: 'user', delivery: 'waiting' });
    expect(chat.add(at('d', 40))).toBe(true);
    expect(chat.add(at('b', 20))).toBe(true);
    expect(chat.add(at('b', 20))).toBe(false);
    expect(chat.turns.map((t) => t.id)).toEqual(['a', 'b', 'c', 'd', 'unsent']);
    // A page load has it already, under the id that the lost response would have told.
    chat.load([at('a', 10), at('m1', 50)], null, chat.said);
    expect(chat.turns.map((t) => t.id)).toEqual(['a', 'm1', 'unsent']);
    chat.deliver(chat.turns[2]!, at('m1', 50));
    expect(chat.turns.map((t) => t.id)).toEqual(['a', 'm1']);
  });

  it('takes in a translation that comes after the message', () => {
    const { chat } = setup([]);
    const said = message('s1', { mode: 'human', text: '你好', status: 'done' });
    chat.add(said);
    const [turn] = chat.turns;
    expect(
      chat.add({ ...said, translation: { lang: 'en', text: 'Hello', state: 'ok' } }),
      'it is not a new message',
    ).toBe(false);
    expect(chat.turns).toHaveLength(1);
    expect(chat.turns[0]).toBe(turn);
    expect(turn!.translation?.text).toBe('Hello');
    // One that is late itself takes nothing away.
    chat.add(said);
    expect(turn!.translation?.text).toBe('Hello');
  });

  it('tells the server whether the visitor has picked the language', async () => {
    let isChosen = false;
    const { chat, calls, settled } = setup(
      [
        [meta, done('Hello')],
        [meta, done('Hello')],
      ],
      {},
      () => isChosen,
    );
    chat.ask('hi');
    await settled();
    isChosen = true;
    chat.ask('hi');
    await settled();
    const asked = calls.filter(({ path }) => path === 'ask').map(({ body }) => [body.lang, body.chosen]);
    expect(asked).toEqual([
      ['en', false],
      ['en', true],
    ]);
  });

  it('gives up resuming after a few attempts', async () => {
    vi.useFakeTimers();
    try {
      const snapshot: StreamEvent = { type: 'snapshot', message: message('a1', { text: 'x' }) };
      const { chat, calls } = setup([[meta], ...Array.from({ length: 20 }, () => [snapshot])]);
      chat.ask('hi');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(chat.turns[1]!.failure).toEqual({ code: 'network' });
      expect(calls.length).toBeLessThan(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fetches the rest of an answer that it had given up, when there is a connection again', async () => {
    const lost = () => [new RequestError('network')];
    const scripts: Script[] = [[meta], ...Array.from({ length: 20 }, lost)];
    const { chat, calls, settled } = setup(scripts);
    vi.useFakeTimers();
    try {
      chat.ask('hi');
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    expect(chat.turns[1]).toMatchObject({ status: 'error', failure: { code: 'network' } });
    const before = calls.length;
    scripts.splice(0, scripts.length, [done('Hello')]);
    chat.follow();
    expect(chat.turns[1]).toMatchObject({ status: 'streaming', failure: undefined });
    await settled();
    expect(calls.slice(before).map((c) => c.path)).toEqual(['resume']);
    expect(chat.turns[1]).toMatchObject({ status: 'done', text: 'Hello' });
  });
});

describe('createClient', () => {
  it('sends nothing for a stream that was given up before', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const events = createClient('https://a.com').stream('ask', {}, AbortSignal.abort());
    expect(await events.next()).toMatchObject({ done: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('treats the error page of a proxy as a lost connection', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(createClient('https://a.com').post('boot', {})).rejects.toMatchObject({ code: 'network' });
  });
});

describe('createSession', () => {
  // Newer versions of Node have Web Locks, but unlike a browser no `origin`.
  beforeEach(() => void vi.stubGlobal('navigator', {}));

  const queue = () => {
    let last: Promise<unknown> = Promise.resolve();
    return vi.fn((_: string, fn: () => Promise<unknown>) => {
      last = last.then(fn);
      return last;
    });
  };
  const memory = (): Store & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return {
      data,
      get: (k) => data.get(k) ?? null,
      set: (k, v) => void (v === null ? data.delete(k) : data.set(k, v)),
    };
  };
  const make = (store: Store, client: Partial<Client>, onToken = vi.fn()) =>
    createSession({
      client: client as Client,
      store,
      prefix: 'popbell:s:',
      site: () => 's',
      describe: () => ({ page: { url: '', title: '' }, lang: 'en' }),
      onToken,
    });

  it.each([
    ['without Web Locks', undefined, 'https://a.com', 0],
    ['with Web Locks', queue(), 'https://a.com', 2],
    ['in a sandboxed frame, which may not use them', queue(), 'null', 0],
  ])('creates one session for concurrent calls and for two tabs %s', async (_, request, origin, locked) => {
    vi.stubGlobal('navigator', request ? { locks: { request } } : {});
    vi.stubGlobal('origin', origin);
    const store = memory();
    let created = 0;
    const client = {
      post: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return { token: `t${++created}` };
      },
    } as unknown as Client;
    const onTokenB = vi.fn();
    const a = make(store, client);
    const b = make(store, client, onTokenB);
    const tokens = await Promise.all([a.ensure(), a.ensure(), b.ensure()]);
    expect(new Set(tokens).size).toBe(1);
    expect(created).toBe(1);
    expect(request?.mock.calls.length ?? 0).toBe(locked);
  });

  it('solves the challenge from boot, and a fresh one when that has expired', async () => {
    const seen: unknown[] = [];
    vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
      const { site, pow } = JSON.parse(init.body);
      seen.push([site, pow?.c]);
      if (pow?.c === 'new') return Response.json({ token: 'ok' });
      const challenge = { c: 'new', bits: 4 };
      return Response.json(
        { error: { code: 'challenge_required', message: '', challenge } },
        { status: 403 },
      );
    });
    const session = make(memory(), createClient(''));
    session.setChallenge({ c: 'old', bits: 4 });
    session.prepare();
    expect(await session.ensure()).toBe('ok');
    expect(seen).toEqual([
      ['s', 'old'],
      ['s', 'new'],
    ]);
    vi.unstubAllGlobals();
  });

  it('allows another attempt after a failure', async () => {
    let calls = 0;
    const client = {
      post: async () => {
        if (++calls === 1) throw new RequestError('network');
        return { token: 'ok' };
      },
    } as unknown as Client;
    const session = make(memory(), client);
    await expect(session.ensure()).rejects.toMatchObject({ code: 'network' });
    expect(await session.ensure()).toBe('ok');
  });
});
