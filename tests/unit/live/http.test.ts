import { once } from 'node:events';
import type { Server } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import { createAdaptorServer } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { createChat } from '../../../src/server/chat/index.ts';
import type { Knowledge, Llm, Services } from '../../../src/server/contracts.ts';
import { createLive } from '../../../src/server/live/index.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import type { Role } from '../../../src/shared/api.ts';
import { FakeKnowledge, FakeLlm, hit, manual, ORIGIN, says } from '../chat/fakes.ts';
import { solve, testServices } from '../core/helpers.ts';

const PASSWORD = 'correct horse battery';
let world: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  world = await start();
});
afterEach(async () => {
  vi.useRealTimers();
  await world.stop();
  expect(world.logged).toEqual([]);
});

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely in assertions
type Any = any;

/** The real server, a signed-in owner in the console and visitors on a website. */
async function start() {
  const base = testServices({ adminPassword: PASSWORD });
  const knowledge = new FakeKnowledge();
  knowledge.hits = [hit({ text: '签收后 7 天内可以无理由退货，运费自理。' })];
  const llm = new FakeLlm();
  llm.script = says('7 天内可以退货 [1]。');
  const services: Services = {
    ...base.services,
    knowledge: knowledge as unknown as Knowledge,
    llm: llm as unknown as Llm,
  };
  await services.live.close();
  services.chat = createChat({ ...services, live: { online: (site) => services.live.online(site) } });
  services.live = createLive(services);
  const auth = createAdminAuth(services.db, services.config);
  const server = createAdaptorServer({ fetch: createApp(services, auth).fetch }) as Server;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  services.config.port = port;
  const site = services.sites.create({ name: '示例商店', baseUrl: ORIGIN });
  const url = `http://127.0.0.1:${port}`;

  const post = (path: string, body: unknown, origin = ORIGIN) =>
    fetch(`${url}/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin },
      body: JSON.stringify(body),
    });
  const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Any });
  const visit = async (origin = ORIGIN, siteId = site.id) => {
    const boot = await json(await post('boot', { site: siteId, page: {}, lang: 'zh' }, origin));
    const pow = solve(boot.body.challenge);
    const { body } = await json(await post('session', { site: siteId, pow, lang: 'zh' }, origin));
    const token = String(body.token);
    const page = { url: `${origin}/refund?email=a@b.cn`, title: '退货' };
    const call = async (path: string, over: object = {}) =>
      json(await post(path, { token, page, clientId: crypto.randomUUID(), ...over }, origin));
    return {
      token,
      id: token.split('.')[0]!,
      call,
      say: (text: unknown, over: object = {}) => call('say', { text, ...over }),
      ask: (text: string, over: object = {}) =>
        post('ask', { token, text, clientId: crypto.randomUUID(), page, lang: 'zh', ...over }, origin),
      live: async (over: object = {}) => read(await post('live', { token, ...over }, origin)),
    };
  };

  /** A program with an API key. */
  const withKey = async (role: Role) => {
    const { body } = await owner.admin('POST', 'keys', {
      name: 'Bot',
      role,
      allowedIps: ['127.0.0.1'],
      days: null,
      password: PASSWORD,
    });
    const authorization = `Bearer ${body.secret}`;
    return {
      id: body.key.id as string,
      authorization,
      call: async (method: string, path: string, input?: unknown) =>
        json(
          await fetch(`${url}/admin/api/${path}`, {
            method,
            headers: { authorization, 'content-type': 'application/json' },
            ...(input !== undefined && { body: JSON.stringify(input) }),
          }),
        ),
      stream: async () => read(await fetch(`${url}/admin/api/live/stream`, { headers: { authorization } })),
    };
  };

  /** One person's browser in the console. */
  const signIn = async (path: 'login' | 'join', input: object) => {
    const res = await fetch(`${url}/admin/api/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    const cookie = res.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const { csrf } = (await res.json()) as { csrf: string };
    const admin = async (method: string, path: string, body?: unknown) =>
      json(
        await fetch(`${url}/admin/api/${path}`, {
          method,
          headers: {
            cookie,
            'x-popbell-csrf': csrf,
            ...(body !== undefined && { 'content-type': 'application/json' }),
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        }),
      );
    const console_ = async (headers: Record<string, string> = {}) =>
      read(await fetch(`${url}/admin/api/live/stream`, { headers: { cookie, ...headers } }));
    return { admin, console: console_ };
  };
  const owner = await signIn('login', { password: PASSWORD });
  return {
    ...services,
    logged: base.logged,
    server,
    knowledge,
    llm,
    site,
    url,
    post,
    visit,
    withKey,
    ...owner,
    /** Invites someone to the team, who then signs in. */
    async join(login: string, name: string, role: Role) {
      const { code, user } = (await owner.admin('POST', 'users', { login, name, role })).body;
      return { id: user.id as string, ...(await signIn('join', { code, password: `${login} password` })) };
    },
    async stop() {
      await Promise.all([services.live.close(), services.chat.close()]);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Reads an event stream frame by frame. */
function read(res: Response) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const frames: string[] = [];
  let buffer = '';
  let done = false;
  const next = async () => {
    const part = await reader.read();
    done = part.done;
    const parts = (buffer + (part.value ?? '')).split('\n\n');
    buffer = parts.pop()!;
    frames.push(...parts);
  };
  const events = (): Any[] =>
    frames.flatMap((frame) => {
      const data = frame.split('\n').find((line) => line.startsWith('data: '));
      return data ? [JSON.parse(data.slice(6))] : [];
    });
  return {
    res,
    frames,
    events,
    texts: () => events().flatMap((event) => (event.type === 'message' ? [event.message.text] : [])),
    /** Reads on until an event fits, and returns it. */
    async until(fits: (event: Any) => boolean) {
      for (;;) {
        const found = events().find(fits);
        if (found) return found;
        if (done) throw new Error(`The stream ended: ${frames.join('\n')}`);
        await next();
      }
    },
    async end() {
      while (!done) await next();
    },
    leave: () => reader.cancel(),
  };
}
const isText = (text: string) => (event: Any) => event.type === 'message' && event.message.text === text;

/** A console that takes conversations. */
async function onDuty() {
  const stream = await world.console();
  await stream.until((event) => event.type === 'live');
  const { body } = await world.admin('PUT', 'live/available', { on: true });
  expect(body).toMatchObject({ available: true, staff: [{ id: 'usr_owner', name: 'admin' }] });
  return stream;
}

it('carries a whole conversation from the question to a person and back', async () => {
  const console_ = await onDuty();
  expect(console_.res.headers.get('content-type')).toContain('text/event-stream');
  const boot = await world.post('boot', { site: world.site.id, page: {} });
  expect(((await boot.json()) as Any).config.staffOnline).toBe(true);
  const visitor = await world.visit();
  const wish = read(await visitor.ask('转人工'));
  const { message: offer } = await wish.until((event) => event.type === 'done');
  expect(offer).toMatchObject({
    offerHuman: true,
    answered: true,
    followups: [],
    text: expect.stringContaining('在线'),
  });
  expect(world.llm.requests).toEqual([]);

  expect((await visitor.call('human', { action: 'request' })).body).toMatchObject({
    human: { stage: 'waiting', position: 1 },
  });
  const tab = await visitor.live({ after: offer.id });
  expect(await tab.until(() => true)).toMatchObject({ type: 'state', human: { stage: 'waiting' } });
  await console_.until((event) => event.live?.conversations[0]?.id === visitor.id);
  const claimed = await world.admin('POST', `conversations/${visitor.id}/claim`);
  expect(claimed).toEqual({ status: 200, body: { ok: true } });
  await tab.until((event) => event.type === 'state' && event.human?.stage === 'active');

  const refused = await visitor.ask('可以退货吗');
  expect([refused.status, ((await refused.json()) as Any).error.code]).toEqual([409, 'with_human']);
  const said = await visitor.say('订单 20261223001，手机 13812345678');
  expect(said.body.message).toMatchObject({ role: 'user', pageUrl: `${ORIGIN}/refund` });
  await console_.until(isText('订单 20261223001，手机 13812345678'));
  const reply = { text: '已经登记，明天上门取件', clientId: crypto.randomUUID() };
  const sent = await world.admin('POST', `conversations/${visitor.id}/messages`, reply);
  expect(sent.body.message).toMatchObject({ role: 'assistant', mode: 'human', author: '客服' });
  expect((await world.admin('POST', `conversations/${visitor.id}/messages`, reply)).body).toEqual(sent.body);
  expect((await tab.until(isText(reply.text))).message).toEqual(sent.body.message);
  await world.admin('POST', `conversations/${visitor.id}/typing`);
  await tab.until((event) => event.type === 'typing');
  await visitor.call('typing');
  await console_.until((event) => event.type === 'typing');

  await world.admin('POST', `conversations/${visitor.id}/release`);
  await tab.end();
  expect(tab.events().at(-1)).toEqual({ type: 'state', human: null });
  expect(tab.texts()).toEqual([
    'human.waiting',
    'human.joined',
    '订单 20261223001，手机 13812345678',
    '已经登记，明天上门取件',
    'human.left',
  ]);

  // The assistant is back, knows what was said, and never sees the phone number.
  await read(await visitor.ask('那运费谁出')).end();
  const [asked, answered] = world.llm.requests[0]!.messages.slice(-3);
  expect(asked!.content).toContain('订单 20261223001，手机 [phone]');
  expect(answered).toEqual({ role: 'assistant', content: '<staff>\n已经登记，明天上门取件\n</staff>' });
  const { body } = await visitor.call('boot', { site: world.site.id });
  expect(body.session.human).toBeNull();
  expect(JSON.stringify(body.session.messages)).not.toContain('13812345678');

  const [conversation] = (await world.admin('GET', `sites/${world.site.id}/conversations`)).body.items;
  expect(conversation).toMatchObject({ messages: 6, staff: ['客服'], firstQuestion: '转人工' });
  // Notices are codes, not something that anybody said.
  const found = await world.admin('GET', `sites/${world.site.id}/conversations?q=human`);
  expect(found.body.total).toBe(0);
  const { totals, topPages, days } = (await world.admin('GET', `sites/${world.site.id}/overview`)).body;
  expect(totals).toMatchObject({ questions: 2, conversations: 1 });
  expect(topPages).toMatchObject([{ questions: 2 }]);
  expect(days.at(-1).human).toBe(1);
  await console_.leave();
});

it('stops the running answer when a person joins', async () => {
  const model = manual();
  world.llm.script = model.script;
  const visitor = await world.visit();
  model.write('7 天内');
  const answer = read(await visitor.ask('可以退货吗'));
  await answer.until((event) => event.type === 'delta');
  const console_ = await world.console();
  await console_.until(() => true);
  expect((await world.admin('POST', `conversations/${visitor.id}/claim`)).status).toBe(200);
  const { message } = await answer.until((event) => event.type === 'done');
  expect(message).toMatchObject({ status: 'stopped', text: '7 天内' });
  // The same question again is a retry and still leads to its answer.
  expect((await visitor.call('boot', { site: world.site.id })).body.session.human.stage).toBe('active');
  await console_.leave();
});

describe('a stream', () => {
  it('belongs to the token and shows nothing of another visitor', async () => {
    const console_ = await onDuty();
    const [owner, other] = [await world.visit(), await world.visit()];
    for (const visitor of [owner, other]) await visitor.call('human', { action: 'request' });
    const secret = (await owner.say('我的秘密')).body.message;
    const theirs = await other.live({ after: secret.id, sessionId: owner.id, conversationId: owner.id });
    await owner.say('还有一个秘密');
    await other.say('你好呀');
    await theirs.until(isText('你好呀'));
    expect(JSON.stringify(theirs.events())).not.toContain('秘密');
    for (const token of ['', `${owner.token}x`, owner.id, null]) {
      for (const path of ['live', 'say', 'human', 'typing']) {
        const res = await world.post(path, {
          token,
          text: 'x',
          clientId: crypto.randomUUID(),
          action: 'leave',
        });
        expect([path, res.status]).toEqual([path, 401]);
      }
    }
    const elsewhere = await world.post('live', { token: owner.token }, 'https://evil.example');
    expect(elsewhere.status).toBe(403);
    await theirs.leave();
    await console_.leave();
  });

  it('needs a session in the console and ends when it is over', async () => {
    expect((await fetch(`${world.url}/admin/api/live/stream`)).status).toBe(401);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const console_ = await world.console();
    await console_.until(() => true);
    vi.advanceTimersByTime(15_000);
    while (!console_.frames.includes(': ping')) await console_.until(() => console_.frames.length > 1);
    world.db.exec("UPDATE users SET disabled = 1 WHERE id = 'usr_owner'");
    vi.advanceTimersByTime(15_000);
    await console_.end();
  });

  it('cuts off a reader who takes nothing', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const console_ = await onDuty();
    const visitor = await world.visit();
    await world.admin('POST', `conversations/${visitor.id}/claim`);
    await console_.leave();
    const client = connect(world.config.port).pause();
    const connection = await new Promise<Socket>((resolve) => {
      // `fetch` opens connections as well.
      world.server.on('connection', (one: Socket) => one.remotePort === client.localPort && resolve(one));
    });
    const body = JSON.stringify({ token: visitor.token });
    client.write(
      `POST /v1/live HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
    );
    const owner = { id: 'usr_owner', login: 'admin', name: '', role: 'owner' as const };
    // Until the buffers of the system are full and stay so, and those of the server as well.
    for (let left = 30; left > 0; left = connection.writableLength > 0 ? left - 1 : 30) {
      world.live.reply(owner, visitor.id, { text: '好'.repeat(20_000), clientId: crypto.randomUUID() });
      await setImmediate();
    }
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(15_000);
      await setImmediate();
    }
    expect(connection.destroyed).toBe(false);
    vi.advanceTimersByTime(15_000);
    if (!connection.closed) await once(connection, 'close');
    client.destroy();
  });

  it('brings a console that reconnects the messages it missed', async () => {
    const first = await onDuty();
    const visitor = await world.visit();
    await visitor.call('human', { action: 'request' });
    await visitor.say('一');
    await first.until(isText('一'));
    expect(first.frames[0]).toMatch(/^retry: \d+\n/);
    const id = first.frames
      .findLast((frame) => frame.startsWith('id: '))!
      .split('\n')[0]!
      .slice(4);
    await first.leave();
    await visitor.say('二');
    const second = await world.console({ 'last-event-id': id });
    await second.until(isText('二'));
    expect(second.texts()).toEqual(['二']);
    await second.leave();
  });

  it('shows visitors of this server the address they use', async () => {
    const indexed = `http://localhost:${world.config.port}`;
    const demo = world.sites.create({ name: 'Demo', baseUrl: `${indexed}/demo/`, allowedOrigins: [indexed] });
    const console_ = await onDuty();
    const visitor = await world.visit(world.url, demo.id);
    await visitor.call('human', { action: 'request' });
    const tab = await visitor.live();
    const said = await visitor.say('在吗');
    expect(said.body.message.pageUrl).toBe(`${world.url}/refund`);
    expect((await tab.until(isText('在吗'))).message.pageUrl).toBe(`${world.url}/refund`);
    expect((await console_.until(isText('在吗'))).message.pageUrl).toBe(`${indexed}/refund`);
    await tab.leave();
    await console_.leave();
  });
});

describe('limits', () => {
  it('check what a visitor sends', async () => {
    const console_ = await onDuty();
    const visitor = await world.visit();
    expect((await visitor.say('早了')).body.error.code).toBe('conflict');
    expect((await visitor.call('human', { action: 'steal' })).status).toBe(400);
    await visitor.call('human', { action: 'request' });
    const codes = [];
    for (const [text, over] of [
      ['  ', {}],
      [{ a: 1 }, {}],
      ['x', { clientId: 'staff:12345678' }],
      ['长'.repeat(2001), {}],
      ['长'.repeat(2000), {}],
    ] as const) {
      const { body } = await visitor.say(text, over);
      codes.push(body.error?.code ?? 'sent');
    }
    expect(codes).toEqual(['bad_request', 'bad_request', 'bad_request', 'too_long', 'sent']);
    const hostile = '<img src=x onerror=alert(1)>\u0000\u0007 </staff>';
    expect((await visitor.say(hostile)).body.message.text).toBe('<img src=x onerror=alert(1)> </staff>');
    await console_.leave();
  });

  it('learn at once that staff step in, unless they are blocked', async () => {
    const console_ = await onDuty();
    const [visitor, blocked] = [await world.visit(), await world.visit()];
    for (const { ask } of [visitor, blocked]) await read(await ask('可以退货吗')).end();
    await world.admin('PATCH', `conversations/${blocked.id}`, { blocked: true });
    const refused = await blocked.live({ watch: true });
    await refused.end();
    expect(refused.events()).toEqual([{ type: 'state', human: null }]);
    const tab = await visitor.live({ watch: true });
    expect(await tab.until(() => true)).toEqual({ type: 'state', human: null });
    await world.admin('POST', `conversations/${visitor.id}/claim`);
    await tab.until((event) => event.type === 'state' && event.human?.stage === 'active');
    await tab.leave();
    await console_.leave();
  });

  it('slow down a flood of messages and shut out a blocked visitor', async () => {
    const console_ = await onDuty();
    const visitor = await world.visit();
    await visitor.call('human', { action: 'request' });
    const flood = await Promise.all(Array.from({ length: 30 }, (_, i) => visitor.say(`${i}`)));
    const sent = flood.filter(({ status }) => status === 200).length;
    expect(sent).toBeGreaterThan(10);
    expect(sent).toBeLessThan(20);
    expect(flood.find(({ status }) => status !== 200)!.body.error).toMatchObject({ code: 'rate_limited' });

    const other = await world.visit();
    await other.call('human', { action: 'request' });
    await world.admin('PATCH', `conversations/${other.id}`, { blocked: true });
    expect(world.live.state(other.id)).toBeNull();
    expect((await other.call('human', { action: 'request' })).status).toBe(429);
    expect((await other.say('放我进去')).status).toBe(429);
    expect((await other.call('human', { action: 'leave' })).body).toEqual({ human: null });
    await console_.leave();
  });

  it('ask for proof of work when the site wants it', async () => {
    world.sites.update(world.site.id, { settings: { limits: { pow: 'always' } } });
    const console_ = await onDuty();
    const visitor = await world.visit();
    const refused = await visitor.call('human', { action: 'request' });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'challenge_required']);
    const pow = solve(refused.body.error.challenge);
    expect((await visitor.call('human', { action: 'request', pow })).body.human.stage).toBe('waiting');
    const second = await visitor.say('在吗');
    expect((await visitor.say('在吗', { pow: solve(second.body.error.challenge) })).status).toBe(200);
    await console_.leave();
  });

  it('keep drafts to one at a time', async () => {
    const visitor = await world.visit();
    await read(await visitor.ask('可以退货吗')).end();
    const model = manual();
    world.llm.script = model.script;
    const path = `conversations/${visitor.id}/draft`;
    const first = world.admin('POST', path);
    await vi.waitFor(() => expect(world.llm.requests).toHaveLength(2));
    expect((await world.admin('POST', path)).status).toBe(429);
    model.write('可以，签收后 7 天内都能退 [1]。');
    model.end();
    expect((await first).body).toMatchObject({
      text: '可以，签收后 7 天内都能退。',
      sources: [{ n: 1, title: '售后政策' }],
    });
    expect((await world.admin('POST', 'conversations/nope/draft')).status).toBe(404);
  });
});

describe('members of the team', () => {
  const takeOver = async (person: Awaited<ReturnType<typeof world.join>>) => {
    const visitor = await world.visit();
    const path = `conversations/${visitor.id}`;
    expect((await person.admin('POST', `${path}/claim`)).status).toBe(200);
    return { visitor, path, tab: await visitor.live() };
  };

  it('take conversations as agents, one at a time, and visitors see their name but never their login', async () => {
    const mia = await world.join('mia.li', '小米', 'agent');
    const leo = await world.join('leo.wang', '', 'agent');
    const { visitor, path, tab } = await takeOver(mia);
    expect((await leo.admin('POST', `${path}/claim`)).status).toBe(409);
    const input = { text: '您好', clientId: crypto.randomUUID() };
    expect((await leo.admin('POST', `${path}/messages`, input)).status).toBe(409);
    expect((await mia.admin('POST', `${path}/messages`, input)).body.message).toMatchObject({
      author: '小米',
    });
    expect((await mia.admin('POST', `${path}/release`)).status).toBe(200);
    await tab.end();

    expect((await leo.admin('POST', `${path}/claim`)).status).toBe(200);
    const second = await visitor.live();
    await leo.admin('POST', `${path}/messages`, { ...input, clientId: crypto.randomUUID() });
    await second.until((event) => event.type === 'message' && event.message.author === '客服');
    const seen = [...tab.events(), ...second.events()];
    expect(seen).toContainEqual({ type: 'state', human: expect.objectContaining({ agent: '小米' }) });
    expect(seen).toContainEqual({ type: 'state', human: expect.objectContaining({ agent: '客服' }) });
    expect(JSON.stringify([seen, (await visitor.call('boot', { site: world.site.id })).body])).not.toMatch(
      /leo|wang|mia/,
    );
    await second.leave();
  });

  it.each([
    ['switched off', (id: string) => world.admin('PATCH', `users/${id}`, { disabled: true })],
    ['removed', (id: string) => world.admin('DELETE', `users/${id}`)],
  ])('are out at once when their account is %s', async (_, shutOut) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const mia = await world.join('mia', '小米', 'agent');
    const console_ = await mia.console();
    await mia.admin('PUT', 'live/available', { on: true });
    const { path, tab } = await takeOver(mia);
    const waiting = await world.visit();
    expect((await waiting.call('human', { action: 'request' })).body.human.stage).toBe('waiting');
    expect((await shutOut(mia.id)).status).toBe(200);
    expect((await mia.admin('POST', `${path}/messages`, { text: '还在', clientId: 'x' })).status).toBe(401);
    vi.advanceTimersByTime(5_000);
    await tab.end();
    expect(tab.texts()).toEqual(['human.joined', 'human.left']);
    expect(world.live.state(waiting.id)).toBeNull();
    expect((await waiting.call('human', { action: 'request' })).body.human).toBeNull();
    vi.advanceTimersByTime(10_000);
    await console_.end();
  });
});

describe('a program with an API key', () => {
  it('serves visitors like a member of the team, and its stream ends with the key', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const bot = await world.withKey('agent');
    const stream = await bot.stream();
    await stream.until((event) => event.type === 'live');
    expect((await bot.call('PUT', 'live/available', { on: true })).body.staff).toHaveLength(1);
    const visitor = await world.visit();
    expect((await visitor.call('human', { action: 'request' })).body.human.stage).toBe('waiting');
    expect((await bot.call('POST', `conversations/${visitor.id}/claim`)).status).toBe(200);
    await visitor.say('几天到');
    await stream.until(isText('几天到'));
    vi.advanceTimersByTime(15_000);
    await stream.until(() => stream.frames.includes(': ping'));
    expect((await world.admin('DELETE', `keys/${bot.id}`)).status).toBe(200);
    vi.advanceTimersByTime(15_000);
    await stream.end();
    expect((await bot.call('GET', 'live')).status).toBe(401);
  });

  it('takes neither streams nor drafts from the person who made it, or from another key', async () => {
    const [bot, other] = [await world.withKey('agent'), await world.withKey('agent')];
    const open = await Promise.all(Array.from({ length: 5 }, () => bot.stream()));
    const sixth = await bot.stream();
    expect([...open, sixth].map(({ res }) => res.status)).toEqual([200, 200, 200, 200, 200, 429]);
    const more = [await world.console(), await other.stream()];
    expect(more.map(({ res }) => res.status)).toEqual([200, 200]);
    // All of them are this person's.
    expect((await bot.call('PUT', 'live/available', { on: true })).body.staff).toHaveLength(1);
    await more[0]!.until((event) => event.type === 'live' && event.live.available);
    for (const stream of [...open, ...more]) await stream.leave();

    const visitor = await world.visit();
    await read(await visitor.ask('可以退货吗')).end();
    world.llm.script = says('可以 [1]。');
    const path = `conversations/${visitor.id}/draft`;
    for (let i = 0; i < 10; i++) expect((await bot.call('POST', path)).status).toBe(200);
    expect((await bot.call('POST', path)).status).toBe(429);
    expect((await world.admin('POST', path)).status).toBe(200);
    expect((await other.call('POST', path)).status).toBe(200);
  });

  it('is refused when the header comes twice', async () => {
    const bot = await world.withKey('agent');
    const { hostname, port } = new URL(world.url);
    const [name, value] = ['Authorization', bot.authorization];
    for (const pair of [
      [value, value],
      ['Bearer of.a.proxy', value],
    ]) {
      const socket = connect(Number(port), hostname);
      const head = pair.map((one) => `${name}: ${one}\r\n`).join('');
      socket.write(`GET /admin/api/me HTTP/1.1\r\nHost: x\r\nConnection: close\r\n${head}\r\n`);
      const [answer] = (await once(socket, 'data')) as [Buffer];
      socket.destroy();
      expect(answer.toString()).toMatch(/^HTTP\/1\.1 401 /);
    }
  });

  it('is there for two minutes after each step without a stream, but not for reading', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: Date.now() + 3_600_000 });
    const bot = await world.withKey('agent');
    // The person behind the key was available once and has closed the console since.
    await world.admin('PUT', 'live/available', { on: true });
    expect((await bot.call('GET', 'live')).body).toMatchObject({ available: true, staff: [] });
    expect(world.live.online(world.site)).toBe(false);

    expect((await bot.call('PUT', 'live/available', { on: true })).body.staff).toHaveLength(1);
    const visitor = await world.visit();
    const path = `conversations/${visitor.id}`;
    expect((await visitor.call('human', { action: 'request' })).body.human.stage).toBe('waiting');
    expect((await bot.call('POST', `${path}/claim`)).status).toBe(200);
    vi.advanceTimersByTime(110_000);
    expect(world.live.online(world.site)).toBe(false);
    expect(world.live.state(visitor.id)).toMatchObject({ stage: 'active' });
    const reply = { text: '后天到', clientId: crypto.randomUUID() };
    expect((await bot.call('POST', `${path}/messages`, reply)).body.message.text).toBe('后天到');
    vi.advanceTimersByTime(110_000);
    expect((await bot.call('POST', `${path}/typing`)).status).toBe(200);
    vi.advanceTimersByTime(110_000);
    expect(world.live.state(visitor.id)).toMatchObject({ stage: 'active' });
    vi.advanceTimersByTime(15_000);
    expect(world.live.state(visitor.id)).toBeNull();
  });
});

describe('a conversation that is deleted', () => {
  it('by the visitor or by staff disappears everywhere', async () => {
    const console_ = await onDuty();
    for (const remove of [
      (visitor: Awaited<ReturnType<typeof world.visit>>) => visitor.call('reset'),
      ({ id }: { id: string }) => world.admin('DELETE', `conversations/${id}`),
    ]) {
      const visitor = await world.visit();
      await visitor.call('human', { action: 'request' });
      await world.admin('POST', `conversations/${visitor.id}/claim`);
      const tab = await visitor.live();
      await visitor.say('手机 13812345678');
      expect((await remove(visitor)).status).toBe(200);
      await tab.end();
      expect(tab.events().at(-1)).toEqual({ type: 'state', human: null });
      expect(world.live.overview({ id: 'usr_owner' } as never).conversations).toEqual([]);
      expect(world.db.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 0 });
    }
    await console_.leave();
  });
});

it('does not take ratings for what a person wrote', async () => {
  const console_ = await onDuty();
  const visitor = await world.visit();
  await world.admin('POST', `conversations/${visitor.id}/claim`);
  const reply = { text: '你好', clientId: crypto.randomUUID() };
  const { message } = (await world.admin('POST', `conversations/${visitor.id}/messages`, reply)).body;
  expect((await visitor.call('feedback', { messageId: message.id, rating: -1 })).status).toBe(404);
  await console_.leave();
});

it('tells a program that looks in later who asked for a person, who left details and what was not helpful', async () => {
  const bot = await world.withKey('agent');
  const { cursor } = (await bot.call('GET', 'events')).body;
  const events = async (after = cursor) => (await bot.call('GET', `events?after=${after}`)).body as Any;
  const console_ = await onDuty();
  const [impatient, patient] = [await world.visit(), await world.visit()];
  await read(await impatient.ask('可以退货吗')).end();
  await impatient.call('human', { action: 'request' });
  await impatient.call('human', { action: 'leave' });
  await patient.call('human', { action: 'request' });
  expect((await events()).items).toMatchObject([
    { type: 'human.waiting', conversationId: impatient.id, stage: null, visitorText: '可以退货吗' },
    { type: 'human.waiting', conversationId: patient.id, stage: 'waiting', visitorText: null },
  ]);
  // Nobody is available any more.
  await world.admin('PUT', 'live/available', { on: false });
  const { message } = await read(await impatient.ask('可以退货吗')).until((event) => event.type === 'done');
  await impatient.call('feedback', { messageId: message.id, rating: -1 });
  await impatient.call('feedback', { messageId: message.id, rating: -1, reason: '不对，打 13812345678' });
  await patient.call('contact', { contact: 'mei@b.example', message: '请联系我' });
  const { items } = await events();
  expect(items.slice(2)).toMatchObject([
    { type: 'human.missed', conversationId: patient.id },
    { type: 'rating.negative', messageId: message.id, visitorText: '不对，打 [phone]' },
    { type: 'message.created', conversationId: patient.id, visitorText: '请联系我', read: false },
  ]);
  expect(items[4].contactId).toMatch(/^ct_/);
  await console_.leave?.();
});
