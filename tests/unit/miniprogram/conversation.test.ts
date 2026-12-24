import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChatMessage, DEFAULT_SETTINGS, type HumanState } from '../../../src/shared/api.ts';
import { type Any, type Call, frame, startPhone } from './phone.ts';

const SERVER = 'https://popbell.example.com';
let clock = 0;
const message = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: 'assistant',
  text: '',
  status: 'streaming',
  createdAt: ++clock,
  pageUrl: null,
  pageTitle: null,
  ...over,
});
const question = (id: string, text: string) => message(id, { role: 'user', text, status: 'done' });

const config = {
  siteId: 'demo',
  siteName: '咕噜焙',
  appearance: DEFAULT_SETTINGS.appearance,
  handoff: { enabled: true, text: '', url: '', live: true },
  maxQuestionChars: 500,
  linkHosts: ['shop.example.com'],
  hidden: false,
  staffOnline: true,
};

/** The server: what boot answers, and by default one that gives everybody a conversation. */
let session: Any;
let staff: HumanState | null;
let replies: Record<string, (call: Call) => void>;
/** Open streams by path, newest last. */
let streams: Call[];
let phone: ReturnType<typeof startPhone>;

function server(call: Call) {
  const reply = replies[call.path];
  if (reply) reply(call);
  else if (call.enableChunked) {
    streams.push(call);
    if (call.path === 'live') call.piece(frame({ type: 'state', human: staff }));
  } else {
    const known: Record<string, unknown> = {
      boot: {
        config,
        suggestions: [],
        session: call.body.token ? session : null,
        challenge: { c: 'x', bits: 1 },
      },
      session: { token: 't1.secret' },
      human: { human: staff },
    };
    call.success(200, known[call.path] ?? { ok: true });
  }
}

const restart = (storage?: Map<string, unknown>) => {
  phone = startPhone(server, storage);
  return phone.require('lib/assistant').assistantFor(SERVER, 'demo');
};
/** Lets everything that is ready run. */
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const texts = (app: Any) => app.chat.turns.map((turn: Any) => turn.text);
const statuses = (app: Any) => app.chat.turns.map((turn: Any) => turn.status);
const line = () => streams.at(-1) as Call;
const meta = (text = '保修多久？', id = 'a1') =>
  frame({ type: 'meta', userMessage: question('u1', text), messageId: id });
const done = (text: string, over: Partial<ChatMessage> = {}) =>
  frame({ type: 'done', message: message('a1', { text, status: 'done', ...over }) });

let app: Any;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  session = { messages: [], activeMessageId: null, human: null };
  staff = null;
  replies = {};
  streams = [];
  app = restart();
  await app.start();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('asking', () => {
  it('starts a conversation with the first question and shows the answer as it comes', async () => {
    app.visit({ url: '', title: 'G2 滚筒烘焙机', vars: { sku: 'G2' } });
    app.ask('保修多久？');
    expect(texts(app)).toEqual(['保修多久？', '']);
    await settle(50);
    expect(phone.sent('session')[0]).toMatchObject({ site: 'demo', pow: { c: 'x' } });
    expect(phone.sent('ask')[0]).toMatchObject({
      token: 't1.secret',
      text: '保修多久？',
      page: { title: 'G2 滚筒烘焙机', vars: { sku: 'G2' } },
      lang: 'zh',
    });
    line().piece(meta() + frame({ type: 'delta', text: '保修 ' }));
    expect(texts(app)).toEqual(['保修多久？', '保修 ']);
    line().piece(done('保修 2 年。'));
    line().success(200);
    expect(statuses(app)).toEqual(['done', 'done']);
    expect(app.chat.busy).toBe(false);
  });

  it('continues an interrupted answer where the server is', async () => {
    app.ask('保修多久？');
    await settle(50);
    line().piece(meta() + frame({ type: 'delta', text: '保修' }));
    line().fail('request:fail interrupted');
    await settle(400);
    expect(phone.sent('resume')).toEqual([{ token: 't1.secret', messageId: 'a1' }]);
    line().piece(
      frame({ type: 'snapshot', message: message('a1', { text: '保修 2' }) }) + done('保修 2 年。'),
    );
    expect(texts(app)).toEqual(['保修多久？', '保修 2 年。']);
  });

  it('waits with that while the mini program is in the background', async () => {
    app.ask('保修多久？');
    await settle(50);
    line().piece(meta());
    phone.emit('hide');
    line().fail('request:fail interrupted');
    await settle(60_000);
    expect(phone.sent('resume')).toHaveLength(0);
    phone.emit('show');
    await settle();
    expect(phone.sent('resume')).toHaveLength(1);
  });

  it('gives up after a while and lets the visitor try again, without asking twice', async () => {
    replies.ask = (call) => call.fail('request:fail timeout');
    app.ask('保修多久？');
    await settle(50);
    const [, failed] = app.chat.turns;
    expect(failed).toMatchObject({ status: 'error', failure: { code: 'network' } });
    delete replies.ask;
    app.chat.retry(failed);
    await settle(50);
    const [first, second] = phone.sent('ask');
    expect(second.clientId).toBe(first.clientId);
    expect(texts(app)).toEqual(['保修多久？', '']);
  });

  it('keeps only what was on the screen when it is stopped, and tells the server', async () => {
    app.ask('保修多久？');
    await settle(50);
    line().piece(meta() + frame({ type: 'delta', text: '保修 2 年，加热管 3 年' }));
    app.chat.turns[1].shown = 6;
    app.chat.stop();
    expect(app.chat.turns[1]).toMatchObject({ status: 'stopped', text: '保修 2 年' });
    expect(line().aborted).toBe(true);
    expect(phone.sent('stop')).toEqual([{ token: 't1.secret', messageId: 'a1' }]);
  });

  it('tells the server as soon as it can when it was stopped before that', async () => {
    app.ask('保修多久？');
    app.chat.stop();
    await settle(50);
    expect(phone.sent('stop')).toHaveLength(0);
    line()?.piece(meta());
    await settle();
    expect(phone.sent('stop')).toHaveLength(1);
    expect(statuses(app)).toEqual(['done', 'stopped']);
  });

  it('starts a new conversation when the server has forgotten the old one', async () => {
    let refused = 0;
    replies.ask = (call) => {
      if (refused++) streams.push(call);
      else call.success(401, { error: { code: 'invalid_token', message: '' } });
    };
    app.ask('保修多久？');
    await settle(50);
    expect(phone.sent('session')).toHaveLength(2);
    expect(phone.sent('ask')).toHaveLength(2);
  });
});

describe('the same conversation everywhere', () => {
  it('is shared by all pages and is there again after a restart', async () => {
    const other = phone.require('lib/assistant').assistantFor(`${SERVER}/`, 'demo');
    expect(other).toBe(app);

    app.ask('保修多久？');
    await settle(50);
    line().piece(meta() + done('保修 2 年。'));
    app.draft = '还有';
    await settle(2000);

    session = {
      messages: [question('u1', '保修多久？'), message('a1', { text: '保修 2 年。', status: 'done' })],
      activeMessageId: null,
      human: null,
    };
    app = restart(phone.storage);
    // Before the server has said anything.
    expect(texts(app)).toEqual(['保修多久？', '保修 2 年。']);
    expect(app.draft).toBe('还有');
    await app.start();
    expect(phone.sent('boot')[0].token).toBe('t1.secret');
    expect(texts(app)).toEqual(['保修多久？', '保修 2 年。']);
  });

  it('follows an answer that was being written when the mini program was closed', async () => {
    phone.storage.set('popbell:demo:token', 't1.secret');
    session = {
      messages: [question('u1', 'x'), message('a1', { text: '保' })],
      activeMessageId: 'a1',
      human: null,
    };
    app = restart(phone.storage);
    await app.start();
    await settle();
    expect(phone.sent('resume')).toEqual([{ token: 't1.secret', messageId: 'a1' }]);
  });

  it('is deleted on the server when the visitor starts over', async () => {
    app.ask('保修多久？');
    await settle(50);
    line().piece(meta() + done('保修 2 年。'));
    app.startOver();
    expect(app.chat.turns).toEqual([]);
    await settle(50);
    expect(phone.sent('reset')).toEqual([{ token: 't1.secret' }]);
    expect(phone.storage.has('popbell:demo:token')).toBe(false);
  });
});

it('offers the questions of the page the visitor is on', async () => {
  replies.suggest = (call) => {
    const suggestions = [{ text: `Q ${call.body.page.url}`, kind: 'page' }];
    call.success(200, { suggestions, hidden: false, staffOnline: false });
  };
  app.visit({ url: 'https://shop.example.com/g2', title: 'G2' });
  await settle();
  expect(app.suggestions[0].text).toBe('Q https://shop.example.com/g2');
  app.visit({ url: 'https://shop.example.com/g2', title: 'G2 again' });
  app.visit({ url: '', title: 'Cart' });
  await settle();
  expect(app.suggestions[0].text).toBe('Q ');
  expect(phone.sent('suggest')).toHaveLength(2);
});

describe('signed-in visitors', () => {
  const jwt = (sub: string) =>
    `e30.${Buffer.from(JSON.stringify({ sub, exp: 9e9 })).toString('base64url')}.c2ln`;

  it('ties the conversation to the person, and takes the one they have on another device', async () => {
    replies.identify = (call) => call.success(200, { token: 't9.other' });
    app.identify(jwt('user-1'));
    app.ask('保修多久？');
    await settle(50);
    expect(phone.sent('identify')).toEqual([{ token: 't1.secret', identity: jwt('user-1') }]);
    expect(phone.sent('ask')[0].token).toBe('t9.other');
  });

  it('does not leave it to the next person', async () => {
    replies.identify = (call) => call.success(200, { token: call.body.token });
    app.identify(jwt('user-1'));
    app.ask('保修多久？');
    await settle(50);
    line().piece(meta() + done('保修 2 年。'));
    // A new token for the same person changes nothing.
    app.identify(`${jwt('user-1')}x`);
    expect(app.chat.turns).toHaveLength(2);
    app.identify('');
    expect(app.chat.turns).toHaveLength(0);
    expect(phone.storage.has('popbell:demo:token')).toBe(false);
  });
});

describe('talking to a person', () => {
  const waiting: HumanState = { stage: 'waiting', since: 1, position: 2 };
  const active: HumanState = { stage: 'active', since: 2, agent: '小陈' };
  const reply = (id: string, text: string) =>
    message(id, { mode: 'human', author: '小陈', text, status: 'done' });
  const accept = () => {
    let n = 0;
    replies.say = (call) => call.success(200, { message: question(`m${++n}`, call.body.text), human: staff });
  };

  it('waits, talks and goes back to the assistant', async () => {
    accept();
    staff = waiting;
    expect(await app.talk()).toBe(true);
    expect(app.human.state).toEqual(waiting);
    staff = active;
    line().piece(frame({ type: 'state', human: active }));
    app.ask('电压是 100V');
    app.ask('在日本用');
    await settle();
    expect(phone.sent('say').map((body) => body.text)).toEqual(['电压是 100V', '在日本用']);
    expect(phone.sent('ask')).toHaveLength(0);
    line().piece(frame({ type: 'typing' }));
    expect(app.human.note).toBe('typing');
    line().piece(frame({ type: 'message', message: reply('s1', 'G2 只支持 220V') }));
    expect(app.human.note).toBe('');
    expect(texts(app)).toEqual(['电压是 100V', '在日本用', 'G2 只支持 220V']);
    app.human.leave();
    expect(app.human.state).toBe(null);
    expect(phone.sent('human').map((body) => body.action)).toEqual(['request', 'leave']);
  });

  it('says so when nobody is there', async () => {
    expect(await app.talk()).toBe(false);
    expect(app.canTalk).toBe(false);
  });

  it('sends a message again after the connection was gone, once', async () => {
    staff = active;
    await app.talk();
    replies.say = (call) => call.fail('request:fail');
    app.ask('还在吗');
    await settle();
    expect(app.chat.turns[0].delivery).toBe('waiting');
    accept();
    await settle(3000);
    const [first, second] = phone.sent('say');
    expect(second.clientId).toBe(first.clientId);
    expect(app.chat.turns).toHaveLength(1);
    expect(app.chat.turns[0].delivery).toBe('');
  });

  it('asks from time to time on phones that give no pieces', async () => {
    staff = active;
    // The connection is open, but nothing arrives before it ends.
    replies.live = (call) => void streams.push(call);
    session = { messages: [], activeMessageId: null, human: active };
    await app.talk();
    await settle(6500);
    expect(line().aborted).toBe(true);
    const before = phone.sent('boot').length;
    session.messages = [reply('s1', '你好')];
    await settle(4500);
    expect(phone.sent('boot').length).toBeGreaterThan(before);
    expect(texts(app)).toEqual(['你好']);
    session = { ...session, human: null };
    await settle(4500);
    expect(app.human.state).toBe(null);
    const after = phone.sent('boot').length;
    await settle(60_000);
    expect(phone.sent('boot')).toHaveLength(after);
  });

  it('hands a question over when a person has taken the conversation meanwhile', async () => {
    accept();
    staff = active;
    replies.ask = (call) => call.success(409, { error: { code: 'with_human', message: '' } });
    app.ask('保修多久？');
    await settle(50);
    expect(phone.sent('say')[0].text).toBe('保修多久？');
    expect(app.chat.turns.map((turn: Any) => turn.role)).toEqual(['user']);
    expect(app.human.state).toEqual(active);
  });

  it('counts what a person wrote while the panel was closed', async () => {
    staff = active;
    await app.talk();
    line().piece(frame({ type: 'message', message: reply('s1', '在的') }));
    expect(app.unread.text).toBe('在的');
    app.markSeen();
    expect(app.unread).toBe(null);
  });
});
