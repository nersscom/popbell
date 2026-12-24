import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { createChat } from '../../../src/server/chat/index.ts';
import type { Knowledge, Llm, Services } from '../../../src/server/contracts.ts';
import type { ChatMessage, StreamEvent } from '../../../src/shared/api.ts';
import { solve, testServices } from '../core/helpers.ts';
import { FakeKnowledge, FakeLlm, hit, manual, ORIGIN, says } from './fakes.ts';

let world: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  world = await start();
});
afterEach(async () => {
  vi.useRealTimers();
  await world.stop();
});

/** The real server with real sites, limits and tokens. Only the search and the model are scripted. */
async function start() {
  const base = testServices({ allowPrivateNetwork: true });
  const knowledge = new FakeKnowledge();
  knowledge.hits = [hit({ text: '签收后 7 天内可以无理由退货，运费自理。' })];
  const llm = new FakeLlm();
  llm.script = says('7 天内可以退货 [1]。');
  const services: Services = {
    ...base.services,
    knowledge: knowledge as unknown as Knowledge,
    llm: llm as unknown as Llm,
  };
  services.chat = createChat(services);
  const server = createAdaptorServer({ fetch: createApp(services).fetch }) as Server;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  services.config.port = port;
  const site = services.sites.create({ name: '示例商店', baseUrl: ORIGIN });
  const url = `http://127.0.0.1:${port}`;

  const post = (path: string, body: unknown, origin: string | null = ORIGIN) =>
    fetch(`${url}/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', ...(origin !== null && { origin }) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const call = async (path: string, body: unknown, origin?: string | null) => {
    const res = await post(path, body, origin);
    // biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely in assertions
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  /** A visitor with a fresh conversation. */
  const visit = async (origin = ORIGIN, siteId = site.id) => {
    const boot = await call('boot', { site: siteId, page: { url: `${origin}/` } }, origin);
    const { body } = await call('session', { site: siteId, pow: solve(boot.body.challenge) }, origin);
    return String(body.token);
  };
  const ask = (token: string, text: string, over: object = {}, origin = ORIGIN) => {
    const page = { url: `${origin}/refund` };
    return post('ask', { token, text, clientId: crypto.randomUUID(), page, ...over }, origin);
  };
  return {
    ...services,
    knowledge,
    llm,
    site,
    url,
    post,
    call,
    visit,
    ask,
    messages: () => services.db.prepare('SELECT * FROM messages ORDER BY rowid').all(),
    async stop() {
      await services.chat.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Reads events until the stream ends, or leaves after the first one that satisfies `until`. */
async function read(res: Response, until: (event: StreamEvent) => boolean = () => false) {
  const events: StreamEvent[] = [];
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return events;
    const frames = (buffer + value).split('\n\n');
    buffer = frames.pop()!;
    for (const frame of frames.filter((text) => text.startsWith('data: '))) {
      const event = JSON.parse(frame.slice(6)) as StreamEvent;
      events.push(event);
      if (until(event)) {
        await reader.cancel();
        return events;
      }
    }
  }
}
const isDelta = (event: StreamEvent) => event.type === 'delta';
const lastMessage = (events: StreamEvent[]) => (events.at(-1) as { message: ChatMessage }).message;
const idOf = (events: StreamEvent[]) => (events[0] as { messageId: string }).messageId;

describe('who may call', () => {
  it('lets allowed origins read answers and errors, and nobody else', async () => {
    const ok = await world.call('boot', { site: world.site.id, page: { url: `${ORIGIN}/` } });
    const failed = await world.call('suggest', { site: 'nope', page: {} });
    expect([ok.status, failed.status]).toEqual([200, 404]);
    for (const { headers } of [ok, failed]) {
      expect(headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(headers.get('access-control-allow-credentials')).toBeNull();
      expect(headers.get('vary')).toContain('Origin');
    }
    for (const origin of ['https://evil.example', 'null', null, `${ORIGIN}.evil.example`]) {
      const { status, headers, body } = await world.call('boot', { site: world.site.id, page: {} }, origin);
      expect([status, body.error.code]).toEqual([403, 'origin_not_allowed']);
      expect(headers.get('access-control-allow-origin')).toBeNull();
      expect(headers.get('vary')).toContain('Origin');
    }
  });

  it('links to accepted sources, but does not answer there', async () => {
    const sources = ['https://help.example', 'https://*.docs.example'];
    world.sites.update(world.site.id, { settings: { behavior: { sources } } });
    const { body } = await world.call('boot', { site: world.site.id, page: { url: `${ORIGIN}/` } });
    expect(body.config.linkHosts).toEqual(
      expect.arrayContaining([new URL(ORIGIN).host, 'help.example', '*.docs.example']),
    );
    const token = await world.visit();
    for (const origin of ['https://help.example', 'https://a.docs.example']) {
      for (const path of ['boot', 'session', 'ask', 'resume']) {
        const refused = await world.call(
          path,
          { site: world.site.id, token, text: '你好', page: {} },
          origin,
        );
        expect([path, refused.status, refused.body.error.code]).toEqual([path, 403, 'origin_not_allowed']);
        expect(refused.headers.get('access-control-allow-origin')).toBeNull();
      }
    }
  });

  it('keeps websites apart that share one server', async () => {
    const other = world.sites.create({ name: 'Other', baseUrl: 'https://other.example' });
    expect((await world.call('boot', { site: other.id, page: {} })).status).toBe(403);
    const token = await world.visit();
    const foreign = await world.call('resume', { token, messageId: 'x' }, 'https://other.example');
    expect(foreign.body.error.code).toBe('origin_not_allowed');
    const boot = await world.call('boot', { site: other.id, token, page: {} }, 'https://other.example');
    expect(boot.body.session).toBeUndefined();
  });

  it('starts a conversation only for a solved challenge, and only one', async () => {
    const { challenge } = (await world.call('boot', { site: world.site.id, page: {} })).body;
    const right = solve(challenge);
    for (const pow of [undefined, { c: right.c, n: -1 }, { c: `${right.c}x`, n: right.n }, 'x', { c: 1 }]) {
      const { status, body } = await world.call('session', { site: world.site.id, pow });
      expect([status, body.error.code]).toEqual([403, 'challenge_required']);
      expect(body.error.challenge.c).toBeTruthy();
    }
    expect((await world.call('session', { site: world.site.id, pow: right })).status).toBe(200);
    expect((await world.call('session', { site: world.site.id, pow: right })).status).toBe(403);
  });

  it('refuses broken, forged and oversized requests', async () => {
    for (const body of ['', '{', '[]', 'null', '"x"']) {
      expect((await world.call('boot', body)).body.error.code).toBe('bad_request');
    }
    const huge = await world.call('boot', { site: world.site.id, page: { excerpt: 'x'.repeat(33 * 1024) } });
    expect(huge.status).toBe(413);
    expect(huge.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const token = await world.visit();
    for (const forged of ['', 'x', `${token}x`, `${token.slice(0, -4)}AAAA`, null, { a: 1 }]) {
      const { body } = await world.call('resume', { token: forged, messageId: 'x' });
      expect(body.error.code).toBe('invalid_token');
    }
  });
});

describe('asking', () => {
  it('streams the answer with headers that proxies respect', async () => {
    const res = await world.ask(await world.visit(), '可以退货吗');
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('cache-control')).toContain('no-transform');
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const events = await read(res);
    expect(events[0]).toMatchObject({ type: 'meta', userMessage: { text: '可以退货吗' } });
    expect(lastMessage(events)).toMatchObject({ text: '7 天内可以退货 [1]。', status: 'done' });
  });

  it('answers a repeated request with the same message and counts it once', async () => {
    const token = await world.visit();
    const clientId = crypto.randomUUID();
    const first = await read(await world.ask(token, '可以退货吗', { clientId }));
    const again = await read(await world.ask(token, '可以退货吗', { clientId }));
    expect(lastMessage(again)).toEqual(lastMessage(first));
    expect(world.messages()).toHaveLength(2);
    expect(world.llm.requests).toHaveLength(1);
    expect(world.usage.today(world.site.id).questions).toBe(1);
  });

  it('checks the question', async () => {
    const token = await world.visit();
    const code = async (over: object) => {
      const { error } = (await (await world.ask(token, '退货', over)).json()) as { error: { code: string } };
      return error.code;
    };
    expect(await code({ text: '  \n' })).toBe('bad_request');
    expect(await code({ text: { a: 1 } })).toBe('bad_request');
    expect(await code({ text: '退'.repeat(501) })).toBe('too_long');
    expect(await code({ clientId: "1' OR 1=1" })).toBe('bad_request');
    expect(world.messages()).toHaveLength(0);
  });

  it('believes only what a page may say about itself', async () => {
    const token = await world.visit();
    const stored = async (url: unknown) => {
      await read(await world.ask(token, '可以退货吗', { page: { url, title: 5, headings: 'x', vars: [] } }));
      return world.messages().at(-1)!.page_url;
    };
    const secrets = 'token=abc&email=a@b.cn&u=13812345678';
    expect(await stored(`${ORIGIN}/a?id=7&${secrets}#x`)).toBe(`${ORIGIN}/a?id=7`);
    expect(await stored('https://user:pw@shop.example.com/a')).toBe(`${ORIGIN}/a`);
    // The names count as whole words, so that harmless ones stay.
    expect(
      await stored(
        `${ORIGIN}/a?otp=1&PHPSESSID=0123456789abcdef&author=jane-austen-and-friends&headphones=1`,
      ),
    ).toBe(`${ORIGIN}/a?author=jane-austen-and-friends&headphones=1`);
    for (const url of ['https://evil.example/a', 'javascript:alert(1)', 'file:///etc/passwd', 7, null]) {
      expect(await stored(url)).toBeNull();
    }
  });

  it('limits what a page can send to the model', async () => {
    world.knowledge.hits = [];
    const page = {
      url: `${ORIGIN}/new`,
      title: 'T'.repeat(900),
      excerpt: 'E'.repeat(6000),
      selection: 'S'.repeat(2000),
      vars: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 'V'.repeat(300)])),
    };
    await read(await world.ask(await world.visit(), '这个是什么', { page }));
    const { prompt } = world.llm;
    const longest = (letter: string) =>
      Math.max(0, ...(prompt.match(new RegExp(`${letter}+`, 'g')) ?? []).map((run) => run.length));
    expect(longest('E')).toBeGreaterThan(1000);
    expect(longest('E')).toBeLessThanOrEqual(4000);
    expect(longest('S')).toBeLessThanOrEqual(1000);
    expect(longest('V')).toBeLessThanOrEqual(200);
    expect(longest('T')).toBeLessThanOrEqual(200);
    expect(prompt).not.toContain('k20');
  });
});

describe('one conversation on many pages', () => {
  it('keeps writing when the visitor moves on, and the next pages pick the answer up', async () => {
    const model = manual();
    world.llm.script = model.script;
    const token = await world.visit();
    model.write('7 天内');
    const messageId = idOf(await read(await world.ask(token, '可以退货吗'), isDelta));
    // Written while no page is listening.
    model.write('可以退货');

    const boot = await world.call('boot', { site: world.site.id, token, page: { url: `${ORIGIN}/next` } });
    expect(boot.body.challenge).toBeUndefined();
    expect(boot.body.session).toMatchObject({ token, activeMessageId: messageId });
    const tabs = await Promise.all([1, 2].map(() => world.post('resume', { token, messageId })));
    const reading = tabs.map((res) => read(res));
    model.write(' [1]。');
    model.end();
    for (const events of await Promise.all(reading)) {
      let shown = '';
      for (const event of events) {
        if (event.type === 'snapshot') shown = event.message.text;
        if (event.type === 'delta') shown += event.text;
      }
      expect(events[0]!.type).toBe('snapshot');
      expect(shown).toBe('7 天内可以退货 [1]。');
      expect(lastMessage(events).text).toBe(shown);
    }
    const after = await world.call('boot', { site: world.site.id, token, page: {} });
    const texts = after.body.session.messages.map((message: ChatMessage) => message.text);
    expect(texts).toEqual(['可以退货吗', '7 天内可以退货 [1]。']);
    expect(after.body.session.activeMessageId).toBeNull();
  });

  it('refuses a second question while one is being answered, and stops on request', async () => {
    const model = manual();
    world.llm.script = model.script;
    const token = await world.visit();
    model.write('7 天内可以');
    const messageId = idOf(await read(await world.ask(token, '可以退货吗'), isDelta));
    const second = await world.ask(token, '运费谁出');
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: { code: 'busy', retryAfter: 2 } });

    const resumed = read(await world.post('resume', { token, messageId }));
    expect((await world.call('stop', { token, messageId })).body).toEqual({ ok: true });
    expect(lastMessage(await resumed)).toMatchObject({ status: 'stopped', text: '7 天内可以' });
    world.llm.script = says('运费自理 [1]。');
    const next = await read(await world.ask(token, '运费谁出'));
    expect(lastMessage(next).status).toBe('done');
  });

  it('sends comments while the model is thinking', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const model = manual();
    world.llm.script = model.script;
    const res = await world.ask(await world.visit(), '可以退货吗');
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let received = '';
    while (!received.includes('writing')) received += (await reader.read()).value;
    vi.advanceTimersByTime(15_000);
    expect((await reader.read()).value).toBe(': ping\n\n');
    model.end();
    await reader.cancel();
  });
});

describe('what belongs to one visitor', () => {
  it('stays out of reach of everyone else', async () => {
    const [owner, other] = [await world.visit(), await world.visit()];
    const model = manual();
    world.llm.script = model.script;
    model.write('7 天内');
    const messageId = idOf(await read(await world.ask(owner, '订单 A-77 可以退货吗'), isDelta));
    for (const path of ['resume', 'stop', 'feedback']) {
      const { status, body } = await world.call(path, { token: other, messageId, rating: -1 });
      expect([path, status, body.error.code]).toEqual([path, 404, 'not_found']);
    }
    const boot = await world.call('boot', { site: world.site.id, token: other, page: {} });
    expect(JSON.stringify(boot.body)).not.toContain('A-77');
    expect((await world.call('reset', { token: other })).status).toBe(200);
    model.end();
    const events = await read(await world.post('resume', { token: owner, messageId }));
    expect(lastMessage(events)).toMatchObject({ status: 'done', rating: null });
  });

  it('shows a question once that was asked again after a failure, and keeps both for the owner', async () => {
    const token = await world.visit();
    const history = async () => {
      const boot = await world.call('boot', { site: world.site.id, token, page: {} });
      return boot.body.session.messages.map(({ text, status }: ChatMessage) => [text, status]);
    };
    const broken = manual();
    broken.write('7 天');
    broken.fail();
    world.llm.script = broken.script;
    expect((await read(await world.ask(token, '可以退货吗'))).at(-1)).toMatchObject({ type: 'error' });
    const failed = [
      ['可以退货吗', 'done'],
      ['7 天', 'error'],
    ];
    expect(await history()).toEqual(failed);

    world.llm.script = says('7 天内可以退货 [1]。');
    await read(await world.ask(token, '可以退货吗'));
    expect(await history()).toEqual([
      ['可以退货吗', 'done'],
      ['7 天内可以退货 [1]。', 'done'],
    ]);
    expect(world.messages()).toHaveLength(4);
  });

  it('is deleted on reset, also in the middle of an answer', async () => {
    const token = await world.visit();
    const model = manual();
    world.llm.script = model.script;
    model.write('7 天内');
    await read(await world.ask(token, '可以退货吗'), isDelta);
    expect((await world.call('reset', { token })).status).toBe(200);
    await world.chat.close();
    expect(world.messages()).toEqual([]);
    const boot = await world.call('boot', { site: world.site.id, token, page: {} });
    expect(boot.body.session).toBeUndefined();
    expect(boot.body.challenge).toBeTruthy();
    const resumed = await world.call('resume', { token, messageId: 'x' });
    expect(resumed.body.error.code).toBe('invalid_token');
  });

  it('takes ratings for answers only', async () => {
    const token = await world.visit();
    const events = await read(await world.ask(token, '可以退货吗'));
    const { id } = lastMessage(events);
    const question = (events[0] as { userMessage: ChatMessage }).userMessage;
    const rate = async (messageId: string, rating: unknown, reason?: string) =>
      (await world.call('feedback', { token, messageId, rating, reason })).status;
    expect(await rate(id, -1, '不对，打 13812345678 找我')).toBe(200);
    expect(world.messages()[1]).toMatchObject({ rating: -1, rating_reason: '不对，打 [phone] 找我' });
    expect(await rate(id, null)).toBe(200);
    expect(world.messages()[1]).toMatchObject({ rating: null, rating_reason: null });
    expect(await rate(id, 5)).toBe(400);
    expect(await rate(question.id, 1)).toBe(404);
  });

  it('survives when the operator blocks the visitor, who can only read from then on', async () => {
    const token = await world.visit();
    const clientId = crypto.randomUUID();
    await read(await world.ask(token, '可以退货吗', { clientId }));
    world.db.exec('UPDATE sessions SET blocked = 1');
    const refused = await world.ask(token, '再问一个');
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: { code: 'rate_limited', retryAfter: 3600 } });
    expect((await world.ask(token, '可以退货吗', { clientId })).status).toBe(200);
    const contact = await world.call('contact', { token, contact: 'a@b.cn', message: 'x' });
    expect(contact.status).toBe(429);
  });
});

describe('contact messages', () => {
  it('are stored and announced, without waiting for the webhook, five per conversation', async () => {
    const received: unknown[] = [];
    // Accepts the message and never answers.
    const hook = createServer(async (req) => {
      let raw = '';
      for await (const chunk of req.setEncoding('utf8')) raw += chunk;
      received.push(JSON.parse(raw));
    });
    await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve));
    const webhookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/hook`;
    world.sites.update(world.site.id, { settings: { behavior: { webhookUrl } } });
    const token = await world.visit();
    const send = (over: object = {}) =>
      world.call('contact', {
        token,
        name: '王\n小明',
        contact: 'wang@example.cn',
        message: '请回电',
        ...over,
      });
    expect((await send({ contact: '  ' })).status).toBe(400);
    expect((await send()).status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toMatchObject({
      event: 'contact.created',
      site: { id: world.site.id },
      contact: { name: '王 小明', contact: 'wang@example.cn', message: '请回电' },
    });
    // As long as the field in the widget allows.
    const long = `Mon to Fri 9:00-17:00, extension 204: ${'1'.repeat(162)}`;
    expect(long).toHaveLength(200);
    expect((await send({ contact: long })).status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[1]).toMatchObject({ contact: { contact: long } });
    expect(world.db.prepare('SELECT contact FROM contacts').all()).toContainEqual({ contact: long });
    for (let i = 0; i < 3; i++) expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
    hook.closeAllConnections();
    hook.close();
  });

  it('are leads after a question about buying, and carry that question when nothing else was written', async () => {
    const token = await world.visit();
    const contact = (over: object) =>
      world.call('contact', { token, contact: '13800138000', message: '', ...over });
    const message = lastMessage(await read(await world.ask(token, 'G2 多少钱')));
    expect(message.offerContact).toBe(true);
    await read(await world.ask(token, '保修多久'));
    const history = async () =>
      (await world.call('boot', { site: world.site.id, token, page: {} })).body.session
        .messages as ChatMessage[];
    expect((await history()).filter((m) => m.offerContact)).toHaveLength(1);

    expect((await contact({ contact: 'ok' })).status).toBe(400);
    expect((await contact({})).status).toBe(200);
    expect((await contact({ message: '请尽快' })).status).toBe(200);
    // Nothing asks again on the next page.
    expect((await history()).filter((m) => m.offerContact)).toHaveLength(0);

    const other = await world.visit();
    await contact({ token: other, message: '网站打不开' });
    await contact({ token: other, message: '想批发 50 台' });
    // A repair is no lead, even though the field was there for the number they typed.
    const owner = await world.visit();
    const typed = lastMessage(await read(await world.ask(owner, '机器坏了，打我 13800138000')));
    expect(typed.offerContact).toBe(true);
    await contact({ token: owner });
    const rows = world.db.prepare('SELECT message, lead FROM contacts ORDER BY rowid').all();
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { message: 'G2 多少钱', lead: 1 },
      { message: '请尽快', lead: 1 },
      { message: '网站打不开', lead: 0 },
      { message: '想批发 50 台', lead: 1 },
      { message: '机器坏了，打我 [phone]', lead: 0 },
    ]);
    expect(world.sites.adminList()[0]!.stats).toMatchObject({ openLeads: 3, unreadContacts: 2 });
  });
});

it('keeps personal data in page addresses out of the database and the webhook', async () => {
  const page = { url: `${ORIGIN}/u/john@example.com/%EF%BC%91%EF%BC%93812345678?tab=orders` };
  const masked = `${ORIGIN}/u/[email]/[phone]?tab=orders`;
  const boot = await world.call('boot', { site: world.site.id, page });
  const pow = solve(boot.body.challenge);
  const { token } = (await world.call('session', { site: world.site.id, pow, page })).body;
  world.llm.ready = false;
  await read(await world.ask(token, '支持花呗分期付款吗', { page }));
  await world.call('contact', { token, contact: 'wechat', page });
  const addresses = (table: string, column = 'page_url') =>
    world.db
      .prepare(`SELECT ${column} AS url FROM ${table}`)
      .all()
      .map((row) => row.url);
  expect(addresses('sessions', 'first_page_url')).toEqual([masked]);
  expect(addresses('messages')).toEqual([masked, masked]);
  expect(addresses('gaps')).toEqual([masked]);
  expect(addresses('contacts')).toEqual([masked]);

  // An indexed page is public, whatever its address looks like.
  const url = `${ORIGIN}/news/13812345678`;
  world.knowledge.pages = [
    { docId: 'n', title: '新闻', url, headings: [], suggestions: [], content: '新闻' },
  ];
  await read(await world.ask(token, '这条新闻讲了什么', { page: { url } }));
  expect(addresses('messages').at(-1)).toBe(url);
});

describe('the pages of this server under another address', () => {
  it('are recognised, and sources lead back to the address in use', async () => {
    const indexed = `http://localhost:${world.config.port}`;
    const demo = world.sites.create({ name: 'Demo', baseUrl: `${indexed}/demo/`, allowedOrigins: [indexed] });
    const url = `${indexed}/demo/guide.html`;
    world.knowledge.pages = [
      { docId: 'g', url, title: '指南', headings: [], suggestions: ['怎么预热？'], content: '预热 5 分钟。' },
    ];
    world.knowledge.hits = [hit({ docId: 'x', url: `${indexed}/demo/refund.html`, text: '7 天内退货。' })];
    world.llm.script = says('见 [1] 和 [2]。');

    for (const origin of [world.url, indexed]) {
      const page = { url: `${origin}/demo/guide.html` };
      const token = await world.visit(origin, demo.id);
      const boot = await world.call('boot', { site: demo.id, token, page }, origin);
      expect(boot.body.suggestions[0].text).toBe('怎么预热？');
      expect(boot.body.config.linkHosts).toContain(new URL(origin).host);
      const events = await read(await world.ask(token, '这里说几天内退货？', { page }, origin));
      const resumed = await read(await world.post('resume', { token, messageId: idOf(events) }, origin));
      const later = await world.call('boot', { site: demo.id, token, page }, origin);
      for (const seen of [events, resumed, later.body.session]) {
        const json = JSON.stringify(seen);
        expect(json).toContain(`"url":"${origin}/demo/refund.html"`);
        expect(json).toContain(`"pageUrl":"${origin}/demo/guide.html"`);
        expect(json).not.toContain(origin === indexed ? world.url : indexed);
      }
      expect(world.messages().at(-1)!.page_url).toBe(url);
    }
  });

  it('are not mixed up with the pages of a customer', async () => {
    world.sites.update(world.site.id, { allowedOrigins: [ORIGIN, 'https://m.shop.example.com'] });
    // Another allowed address of the customer, and a test page for the customer on this server, which nobody else has.
    for (const [origin, stored] of [
      ['https://m.shop.example.com', 'https://m.shop.example.com/a'],
      [world.url, null],
    ] as const) {
      const token = await world.visit(origin);
      const page = { url: `${origin}/a` };
      const events = await read(await world.ask(token, '可以退货吗', { page }, origin));
      expect(lastMessage(events).sources![0]!.url).toBe(`${ORIGIN}/refund`);
      expect(world.messages().at(-1)!.page_url).toBe(stored);
    }
  });

  it('are not wherever a visitor claims that this server is', async () => {
    world.config.trustProxy = 1;
    const indexed = `http://localhost:${world.config.port}`;
    const demo = world.sites.create({ name: 'Demo', baseUrl: `${indexed}/demo/`, allowedOrigins: [indexed] });
    const evil = 'http://evil.example';
    for (const [site, origin, stored] of [
      [world.site, ORIGIN, null],
      [demo, indexed, `${indexed}/login`],
    ] as const) {
      const token = await world.visit(origin, site.id);
      const page = { url: `${evil}/login` };
      const res = await fetch(`${world.url}/v1/ask`, {
        method: 'POST',
        headers: { origin: evil, 'x-forwarded-host': 'evil.example' },
        body: JSON.stringify({ token, text: '可以退货吗', clientId: crypto.randomUUID(), page }),
      });
      expect(res.status).toBe(200);
      await read(res);
      expect(world.messages().at(-1)!.page_url).toBe(stored);
    }
  });
});
