import './browser.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calls,
  connectLive,
  groups,
  inboxChanges,
  link,
  live,
  markSeen,
  openStream,
  resumed,
  setAvailable,
  unread,
  withMessage,
} from '../../../src/admin/lib/live.ts';
import { parseRoute, route } from '../../../src/admin/lib/router.ts';
import { callout, lang, setMe, toast, toasts } from '../../../src/admin/lib/store.ts';
import type { AdminLiveEvent } from '../../../src/shared/api.ts';
import { conversation, message, state } from './live-fakes.ts';

/** The part of EventSource that the console relies on. */
class FakeSource {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  static get last(): FakeSource {
    return FakeSource.all.at(-1)!;
  }
  readyState = 1;
  onmessage: (event: { data: string }) => void = () => {};
  onerror: () => void = () => {};
  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }
  close(): void {
    this.readyState = 2;
  }
  send(event: AdminLiveEvent): void {
    this.onmessage({ data: JSON.stringify(event) });
  }
  /** What the browser does after an HTTP error: it gives up. */
  refuse(): void {
    this.readyState = 2;
    this.onerror();
  }
}

const mine = { stage: 'active', agentId: 'usr_me', agentName: 'Li' } as const;
let focused: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSource.all = [];
  focused = true;
  vi.stubGlobal('EventSource', FakeSource);
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('document', {
    addEventListener: () => {},
    removeEventListener: () => {},
    hasFocus: () => focused,
  });
  setMe({
    state: 'ready',
    csrf: 'c',
    version: '1',
    demo: false,
    user: { id: 'usr_me', login: 'li', name: 'Li', role: 'agent' },
  });
});
afterEach(() => {
  vi.useRealTimers();
  toasts.value = [];
  route.value = { page: 'home' };
});

describe('the connection', () => {
  const states: string[] = [];
  const follow = (ready: () => Promise<unknown> = async () => {}) =>
    openStream({ event: () => {}, state: (s) => states.push(s), ready });
  beforeEach(() => {
    states.length = 0;
  });

  it('leaves a dropped connection to the browser, which tries again by itself', async () => {
    const close = follow();
    FakeSource.last.readyState = 0;
    FakeSource.last.onerror();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states).toEqual(['lost']);
    expect(FakeSource.all).toHaveLength(1);
    close();
  });

  it('checks the session after a refusal, waits longer each time, and starts afresh once it works', async () => {
    const ready = vi.fn(async () => {});
    const close = follow(ready);
    for (const wait of [1000, 2000, 4000]) {
      FakeSource.last.refuse();
      const before = FakeSource.all.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(FakeSource.all).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSource.all).toHaveLength(before + 1);
    }
    expect(ready).toHaveBeenCalledTimes(3);
    FakeSource.last.send({ type: 'live', live: state() });
    expect(states.at(-1)).toBe('open');
    FakeSource.last.refuse();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSource.all).toHaveLength(5);
    close();
  });

  it('says the language of the console, and connects again when it changes', () => {
    lang.value = 'zh';
    const close = follow();
    expect(FakeSource.all.map(({ url }) => url)).toEqual([expect.stringMatching(/stream\?lang=zh$/)]);
    lang.value = 'en';
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[0]!.readyState).toBe(FakeSource.CLOSED);
    expect(FakeSource.last.url).toMatch(/lang=en$/);
    close();
    lang.value = 'zh';
    expect(FakeSource.all).toHaveLength(2);
    expect(states).toEqual([]);
  });

  it('keeps trying while the server cannot be reached', async () => {
    let up = false;
    const close = follow(async () => {
      if (!up) throw new Error('down');
    });
    FakeSource.last.refuse();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSource.all).toHaveLength(1);
    up = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeSource.all).toHaveLength(2);
    close();
  });

  it('connects again after the computer was asleep, although nothing reported an error', async () => {
    const close = follow();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(FakeSource.all).toHaveLength(1);
    vi.setSystemTime(Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[0]!.readyState).toBe(2);
    expect(states).toEqual(['lost']);
    close();
  });

  it('is over when it is closed, even while a retry is under way', async () => {
    let answer = () => {};
    const close = follow(() => new Promise<void>((resolve) => (answer = resolve)));
    FakeSource.last.refuse();
    await vi.advanceTimersByTimeAsync(1000);
    close();
    answer();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(FakeSource.all).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('who calls', () => {
  let close: () => void;
  beforeEach(() => {
    close = connectLive();
  });
  afterEach(() => close());
  const show = (...args: Parameters<typeof state>) =>
    FakeSource.last.send({ type: 'live', live: state(...args) });

  it('sorts conversations by whose they are', () => {
    show(
      conversation({ id: 'w' }),
      conversation({ id: 'old', ...mine, lastAt: 1 }),
      conversation({ id: 'new', ...mine, lastAt: 2 }),
      conversation({ id: 'other', stage: 'active', agentId: 'usr_wang' }),
    );
    const ids = (list: { id: string }[]) => list.map((c) => c.id);
    expect(ids(groups.value.waiting)).toEqual(['w']);
    expect(ids(groups.value.mine)).toEqual(['new', 'old']);
    expect(ids(groups.value.others)).toEqual(['other']);
  });

  it('shows a new lead on every page but the list itself, and refreshes whatever is on screen', () => {
    const before = inboxChanges.value;
    route.value = parseRoute('#/sites/s1/knowledge');
    FakeSource.last.send({ type: 'contacts', siteId: 's1', added: 'lead' });
    expect(toasts.value).toMatchObject([{ text: '有新线索', tone: 'call' }]);
    toasts.value[0]!.action!.run();
    expect(location.hash).toBe('#/sites/s1/leads');
    toasts.value = [];
    route.value = parseRoute('#/sites/s1/leads');
    FakeSource.last.send({ type: 'contacts', siteId: 's1', added: 'lead' });
    expect(toasts.value).toEqual([]);
    FakeSource.last.send({ type: 'contacts', siteId: 's1', added: 'message' });
    expect(toasts.value).toMatchObject([{ text: '有新留言' }]);
    // A colleague has dealt with one: nothing to announce.
    toasts.value = [];
    FakeSource.last.send({ type: 'contacts', siteId: 's1' });
    expect(toasts.value).toEqual([]);
    expect(inboxChanges.value - before).toBe(4);
  });

  it('announces each waiting visitor once, also after a reconnect', () => {
    show(conversation());
    expect(toasts.value).toHaveLength(1);
    expect(callout.value).toBe('(1) 有访客在等');
    toasts.value = [];
    show(conversation({ lastText: 'changed' }));
    FakeSource.last.onerror();
    show(conversation({ lastText: 'changed' }));
    expect(toasts.value).toHaveLength(0);
    show(conversation(), conversation({ id: 'ses_2' }));
    expect(toasts.value).toHaveLength(1);
    show();
    expect(callout.value).toBe('');
  });

  it('takes the calls away on the page that lists the visitors, and nothing else', () => {
    show(conversation());
    toast('saved');
    expect(toasts.value).toHaveLength(2);
    route.value = parseRoute('#/sites/demo/live');
    expect(toasts.value.map((item) => item.text)).toEqual(['saved']);
  });

  it('leaves a person who rests alone', () => {
    FakeSource.last.send({ type: 'live', live: { ...state(conversation()), available: false } });
    expect(calls.value.waiting).toBe(1);
    expect(toasts.value).toHaveLength(0);
    expect(callout.value).toBe('');
  });

  it('counts what was not read, and starts again after a reply', () => {
    const c = conversation({ ...mine, unanswered: 2 });
    show(c);
    expect(unread(c)).toBe(2);
    expect(callout.value).toBe('(1) 访客发来新消息');
    markSeen(c);
    expect(calls.value.unread).toBe(0);
    show({ ...c, unanswered: 3 });
    expect(unread(live.value!.conversations[0]!)).toBe(1);
    show({ ...c, unanswered: 0 });
    show({ ...c, unanswered: 1 });
    expect(unread(live.value!.conversations[0]!)).toBe(1);
  });

  it('adds a translation without a second call, and does not show it for the next message', () => {
    route.value = parseRoute('#/sites/demo/overview');
    show(conversation({ ...mine }));
    const said = message({ role: 'user', text: 'How much?', createdAt: Date.now() + 1000 });
    const translation = { lang: 'zh-Hans', text: '多少钱？', state: 'ok' as const };
    FakeSource.last.send({ type: 'message', conversationId: 'ses_1', message: said });
    expect(toasts.value).toHaveLength(1);
    toasts.value = [];
    FakeSource.last.send({ type: 'changed', conversationId: 'ses_1', message: { ...said, translation } });
    expect(toasts.value).toEqual([]);
    expect(live.value!.conversations[0]!.unanswered).toBe(1);
    show(conversation({ ...mine, lastText: said.text, translation }));
    const next = { ...said, id: 'msg_next', text: 'Hello?', createdAt: said.createdAt + 5000 };
    FakeSource.last.send({ type: 'message', conversationId: 'ses_1', message: next });
    expect(live.value!.conversations[0]).toMatchObject({ lastText: 'Hello?', translation: undefined });
  });

  it('asks for what was said while it connected again in another language', () => {
    show();
    const before = resumed.value;
    lang.value = 'en';
    show();
    show();
    expect(resumed.value).toBe(before + 1);
    lang.value = 'zh';
  });

  it('updates the list with a message, once', () => {
    const before = state(conversation({ ...mine, unanswered: 1, lastAt: 5, pageUrl: 'https://a.example/' }));
    const said = message({ text: 'news', createdAt: 9, pageUrl: 'https://a.example/b', pageTitle: 'B' });
    const after = withMessage(before, 'ses_1', said);
    const expected = { unanswered: 2, lastText: 'news', pageUrl: 'https://a.example/b', pageTitle: 'B' };
    expect(after.conversations[0]).toMatchObject(expected);
    expect(withMessage(after, 'ses_1', said)).toEqual(after);
    const reply = message({ role: 'assistant', mode: 'human', text: 'ok', createdAt: 10 });
    expect(withMessage(after, 'ses_1', reply).conversations[0]).toMatchObject({
      unanswered: 0,
      pageUrl: 'https://a.example/b',
    });
    const notice = message({ role: 'assistant', mode: 'notice', text: 'human.left', createdAt: 11 });
    expect(withMessage(after, 'ses_1', notice)).toBe(after);
  });

  it('says when the connection is lost, and asks for what was missed once it is back', () => {
    show();
    expect(link.value).toBe('open');
    const before = resumed.value;
    FakeSource.last.onerror();
    expect(link.value).toBe('lost');
    show();
    expect([link.value, resumed.value]).toEqual(['open', before + 1]);
    show();
    expect(resumed.value).toBe(before + 1);
  });

  it('puts the switch back when the server refuses', async () => {
    show();
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
    const change = setAvailable(false);
    expect(live.value!.available).toBe(false);
    await expect(change).rejects.toThrow();
    expect(live.value!.available).toBe(true);
  });

  it('leaves nothing behind for the next person at this computer', () => {
    show(conversation());
    close();
    expect([live.value, link.value, callout.value]).toEqual([null, 'connecting', '']);
    expect(FakeSource.last.readyState).toBe(2);
  });
});
