import './browser.ts';
import type { ComponentChildren, VNode } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  draftOf,
  forgetTalks,
  loadTalk,
  mergeMessages,
  outbox,
  propose,
  receive,
  resend,
  send,
  showTyping,
  talks,
  type,
  typing,
  undoProposal,
} from '../../../src/admin/lib/talk.ts';
import { NoticeLine, talkRows } from '../../../src/admin/screens/LiveTalk.tsx';
import type { ChatMessage } from '../../../src/shared/api.ts';
import { message } from './live-fakes.ts';

const ID = 'ses_1';
interface Sent {
  path: string;
  body: { text: string; clientId: string };
  answer: (status: number, body: unknown) => void;
}
let sent: Sent[];
const to = (end: string) => sent.filter(({ path }) => path.endsWith(end));
const settled = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  sent = [];
  vi.stubGlobal(
    'fetch',
    (path: string, init: RequestInit) =>
      new Promise<Response>((resolve) => {
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        sent.push({ path, body, answer: (status, data) => resolve(Response.json(data, { status })) });
      }),
  );
});
afterEach(forgetTalks);

const staff = (text: string, change: Partial<ChatMessage> = {}) =>
  message({ role: 'assistant', mode: 'human', author: 'Li', text, ...change });
const failure = (code: string) => ({ error: { code, message: code } });
const texts = () => talks.value.get(ID)!.items.map((m) => m.text);

async function openTalk(...items: ChatMessage[]): Promise<void> {
  const loading = loadTalk(ID, new AbortController().signal);
  sent.at(-1)!.answer(200, { startedAt: 1, items });
  await loading;
}

describe('the history', () => {
  it('keeps what the stream says while it is being fetched', async () => {
    const first = message({ text: 'first' });
    const loading = loadTalk(ID, new AbortController().signal);
    receive(ID, message({ text: 'second' }));
    sent[0]!.answer(200, { startedAt: 1, items: [first] });
    await loading;
    expect(texts()).toEqual(['first', 'second']);
  });

  it('never goes back from a finished answer to an unfinished one', () => {
    const half = message({ role: 'assistant', text: 'Yes, b', status: 'streaming' });
    const whole = { ...half, text: 'Yes, but', status: 'done' } as const;
    expect(mergeMessages([half], [whole])).toEqual([whole]);
    expect(mergeMessages([half], [{ ...half, text: 'Yes, bu' }])[0]!.text).toBe('Yes, bu');
    expect(mergeMessages([whole], [half])).toEqual([whole]);
  });
});

describe('sending', () => {
  beforeEach(() => openTalk());

  it('sends one message after the other and shows each once, whichever way it comes back first', async () => {
    type(ID, 'ok');
    const first = send(ID);
    type(ID, 'ok');
    const second = send(ID);
    expect(draftOf(ID).text).toBe('');
    await settled();
    expect(to('/messages')).toHaveLength(1);
    // The stream is faster than the response.
    const one = staff('ok');
    receive(ID, one);
    expect(outbox.value.get(ID)).toHaveLength(1);
    to('/messages')[0]!.answer(200, { message: one });
    await first;
    expect(outbox.value.get(ID)).toHaveLength(1);
    // The response is faster than the stream.
    const two = staff('ok');
    await settled();
    to('/messages')[1]!.answer(200, { message: two });
    await second;
    receive(ID, two);
    expect(outbox.value.get(ID)).toEqual([]);
    expect(texts()).toEqual(['ok', 'ok']);
  });

  it('is not confused by a visitor who writes the same', () => {
    type(ID, 'ok');
    send(ID);
    receive(ID, message({ mode: 'human', text: 'ok' }));
    expect(outbox.value.get(ID)).toHaveLength(1);
  });

  it('marks what failed and tries again under the same number', async () => {
    type(ID, 'hello');
    const sending = send(ID);
    await settled();
    to('/messages')[0]!.answer(500, failure('internal'));
    await sending;
    const [entry] = outbox.value.get(ID)!;
    expect(entry).toMatchObject({ text: 'hello', failed: true });
    const again = resend(ID, entry!);
    await settled();
    const [before, after] = to('/messages');
    expect(after!.body).toEqual(before!.body);
    after!.answer(200, { message: staff('hello') });
    await again;
    expect(outbox.value.get(ID)).toEqual([]);
  });

  it('gives the text back when the conversation went to somebody else', async () => {
    type(ID, 'first line');
    const sending = send(ID);
    type(ID, 'second line');
    await settled();
    to('/messages')[0]!.answer(409, failure('conflict'));
    await sending;
    expect(outbox.value.get(ID)).toEqual([]);
    expect(draftOf(ID).text).toBe('first line\nsecond line');
  });

  it('does not send blank text', async () => {
    type(ID, ' \n ');
    await send(ID);
    expect(to('/messages')).toHaveLength(0);
  });
});

describe('typing', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('tells the visitor at most every 3 seconds', () => {
    for (let i = 0; i < 30; i++) {
      type(ID, 'x'.repeat(i + 1));
      vi.advanceTimersByTime(200);
    }
    expect(to('/typing')).toHaveLength(2);
  });

  it('shows that the visitor is typing until a message comes or nothing more does', () => {
    showTyping(ID);
    vi.advanceTimersByTime(4000);
    showTyping(ID);
    vi.advanceTimersByTime(4000);
    expect(typing.value.has(ID)).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(typing.value.has(ID)).toBe(false);
    showTyping(ID);
    receive(ID, message());
    expect(typing.value.has(ID)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a proposal', () => {
  const sources = [{ n: 1, title: 'Shipping', url: null, heading: null, snippet: 'Two days.' }];

  it('replaces the text without marks, and can be taken back', async () => {
    type(ID, 'mine');
    const proposing = propose(ID);
    to('/draft')[0]!.answer(200, { text: 'Two days [1]. By courier [12].', sources });
    expect(await proposing).toBe(true);
    expect(draftOf(ID)).toEqual({
      text: 'Two days. By courier.',
      proposal: { sources, replaced: 'mine' },
    });
    undoProposal(ID);
    expect(draftOf(ID)).toEqual({ text: 'mine' });
  });

  it('shows the closest passages when there is no answer, and leaves the text alone', async () => {
    type(ID, 'mine');
    const proposing = propose(ID);
    to('/draft')[0]!.answer(200, { text: '', sources });
    expect(await proposing).toBe(true);
    expect(draftOf(ID)).toEqual({ text: 'mine', proposal: { sources } });
    type(ID, 'mine, and more');
    undoProposal(ID);
    expect(draftOf(ID)).toEqual({ text: 'mine, and more' });
  });

  it('leaves the text alone when there is none, when it fails, and when something was sent meanwhile', async () => {
    type(ID, 'mine');
    const nothing = propose(ID);
    to('/draft')[0]!.answer(200, { text: '', sources: [] });
    expect(await nothing).toBe(false);
    const broken = propose(ID);
    to('/draft')[1]!.answer(502, failure('upstream_error'));
    await expect(broken).rejects.toThrow();
    expect(draftOf(ID)).toMatchObject({ text: 'mine', busy: false });
    const late = propose(ID);
    send(ID);
    to('/draft')[2]!.answer(200, { text: 'too late', sources });
    await late;
    expect(draftOf(ID).text).toBe('');
  });
});

describe('the conversation on screen', () => {
  it('shows pauses, page changes and events between the messages', () => {
    const minute = 60_000;
    const at = 1_000_000;
    const page = { pageUrl: 'https://a.example/', pageTitle: 'A' };
    const rows = talkRows([
      message({ ...page, createdAt: at }),
      message({ ...page, createdAt: at + 1 }),
      message({ role: 'assistant', mode: 'llm', createdAt: at + 2 }),
      message({ role: 'assistant', mode: 'notice', text: 'human.joined', createdAt: at + 3 }),
      staff('hi', { createdAt: at + 4 }),
      staff('there', { createdAt: at + 10 * minute }),
      message({ pageUrl: 'https://a.example/b', createdAt: at + 11 * minute }),
    ]);
    expect(rows.map((row) => (row.kind === 'message' ? row.first : row.kind))).toEqual([
      'time',
      'page',
      true,
      false,
      true,
      'notice',
      true,
      'time',
      true,
      'page',
      true,
    ]);
  });

  it('words events, and says nothing about one it does not know', () => {
    const line = (text: string) =>
      NoticeLine({ message: message({ mode: 'notice', text, author: '王磊' }) }) as VNode<{
        children: ComponentChildren;
      }> | null;
    expect(line('human.joined')!.props.children).toBe('王磊 开始接待');
    expect(line('constructor')).toBeNull();
    expect(line('human.unknown')).toBeNull();
  });
});
