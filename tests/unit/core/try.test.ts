import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import type { Llm, Services } from '../../../src/server/contracts.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import { createServices } from '../../../src/server/services.ts';
import type {
  AdminDocumentDetail,
  AdminFaq,
  ApiError,
  AuditEntry,
  Invitation,
  NewApiKey,
  Page,
  Role,
  TryAnswer,
} from '../../../src/shared/api.ts';
import { FakeLlm, manual, says } from '../chat/fakes.ts';
import { Client, status } from './client.ts';
import { testConfig } from './helpers.ts';

const PASSWORD = 'correct horse battery';
const POLICY = 'Unopened roasters can be returned within 14 days of delivery. We refund the full price.';
const ANSWER = 'You can return an unopened roaster within 14 days [1].';
const ASKED = 'Can I return an unopened roaster?';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The real services with a model that the test controls, and one document. */
async function start() {
  const db = openDb(':memory:');
  const model = new FakeLlm();
  model.script = says(ANSWER);
  const llm = Object.assign(model, {
    embed: async () => null,
    describe: () => ({
      model: model.model,
      embedding: { enabled: false, baseUrl: '', model: '', hasApiKey: false },
      prep: { provider: 'none', model: '', hasApiKey: false },
    }),
  }) as unknown as Llm;
  const problems: string[] = [];
  const log = {
    info() {},
    warn() {},
    error: (msg: string, f?: object) => problems.push(msg + JSON.stringify(f)),
  };
  const services = createServices(testConfig({ trustProxy: 1, adminPassword: PASSWORD }), log, db, llm);
  const app = createApp(services, createAdminAuth(db, services.config));
  const owner = await new Client(app).signIn('login', { password: PASSWORD });
  const site = services.sites.create({ name: 'Gulu Roast', baseUrl: 'https://gulu.example' });
  await services.knowledge.upsert(site.id, {
    kind: 'page',
    title: 'Returns',
    url: 'https://gulu.example/returns',
    content: `# Returns\n\n${POLICY}`,
  });
  cleanups.push(async () => {
    await Promise.all([services.chat.close(), services.live.close(), services.prep.close()]);
    await services.knowledge.close();
    db.close();
    expect(problems).toEqual([]);
  });
  const attempt = (question: unknown, over: object = {}, by: Client = owner) =>
    by.send('POST', `sites/${site.id}/try`, { question, ...over });
  const tried = async (question: string, over: object = {}) => {
    const res = await attempt(question, over);
    expect(res.status).toBe(200);
    return (await res.json()) as TryAnswer;
  };
  /** What the model was asked, without the questions it suggests for each new page. */
  const asked = () => model.requests.filter(({ system }) => !system.startsWith('You write the questions'));
  const add = async (login: string, role: Role) => {
    const { code } = await owner.ok<Invitation>('POST', 'users', { login, name: login, role });
    return new Client(app).signIn('join', { code, password: `${login} password` });
  };
  /** The same question from a visitor, through the same service as the widget. */
  const visitor = async (question: string) => {
    db.prepare(
      "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, 'ip', 'en', 0, 0)",
    ).run(`ses_${question}`, site.id);
    const session = { id: `ses_${question}`, siteId: site.id };
    const page = { url: '', title: '' };
    const { messageId } = services.chat.ask({
      site: services.sites.get(site.id)!,
      session,
      text: question,
      clientId: crypto.randomUUID(),
      page,
      lang: 'en',
    });
    let message: Record<string, unknown> = {};
    for await (const event of services.chat.events(
      messageId,
      { resume: false },
      new AbortController().signal,
    )) {
      if (event.type === 'done') message = event.message as unknown as Record<string, unknown>;
    }
    return message;
  };
  return {
    ...services,
    db,
    app,
    owner,
    site,
    model,
    attempt,
    tried,
    visitor,
    asked,
    add,
  } satisfies Partial<Services> & Record<string, unknown>;
}

/** Every row of every table, except what trying may leave: tokens, the record of who did what, the last use of a key. */
function contents(db: Db): Record<string, unknown[]> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  return Object.fromEntries(
    tables
      .filter(({ name }) => name !== 'audit')
      .map(({ name }) => [
        name,
        db
          .prepare(`SELECT * FROM "${name}"`)
          .all()
          .map(({ tokens, last_used_at, last_used_ip, ...row }) => row),
      ]),
  );
}

describe('trying a question', () => {
  it('gives what a visitor gets, with its source', async () => {
    const s = await start();
    const got = await s.tried(ASKED);
    expect(got).toEqual({
      answer: ANSWER,
      by: 'model',
      answered: true,
      sources: [
        expect.objectContaining({
          n: 1,
          title: 'Returns',
          url: 'https://gulu.example/returns',
          snippet: expect.stringContaining('14 days'),
        }),
      ],
      tokens: 120,
      ms: expect.any(Number),
    });
    const seen = await s.visitor(ASKED);
    expect(seen).toMatchObject({ text: got.answer, sources: got.sources, answered: true, mode: 'llm' });
    // The model was told the same both times.
    expect(s.asked()).toHaveLength(2);
    expect(s.asked()[1]).toEqual(s.asked()[0]);
  });

  it('leaves nothing in the database but the tokens', async () => {
    const s = await start();
    const faq = await s.owner.ok<AdminFaq>('POST', `sites/${s.site.id}/faqs`, {
      question: 'How long is the warranty?',
      answer: 'Two years.',
    });
    // One visitor before, so that there is a conversation, a day in the statistics and a cached answer.
    await s.visitor(ASKED);
    const contacts = vi.spyOn(s.live, 'contactsChanged');
    const before = contents(s.db);
    expect(before.usage_daily).toMatchObject([{ answered: 1, llm: 1 }]);
    expect(before.answer_cache).toHaveLength(1);
    const spent = () => s.usage.today(s.site.id).tokens;
    const tokens = spent();

    expect((await s.tried('How long is the warranty?')).faqId).toBe(faq.id);
    // Not the cached answer, although a visitor asked the same.
    expect(await s.tried(ASKED)).toMatchObject({ by: 'model', tokens: 120 });
    await s.tried('How much does a roaster cost? Write to me@example.com', {
      pageUrl: 'https://gulu.example/returns',
    });
    await s.tried('I want to talk to a person');
    s.model.script = says('<<NO_ANSWER>> Nothing about that.');
    await s.tried('Do you ship roasters to the moon base?');
    s.model.script = async function* () {
      yield* [];
      throw new Error('upstream');
    };
    await s.tried('Which colours can I order the sleeves in?');
    s.model.ready = false;
    await s.tried(ASKED);
    await s.tried('zebra crossing regulations');

    expect(contents(s.db)).toEqual(before);
    expect(spent()).toBeGreaterThan(tokens + 120);
    expect(contacts).not.toHaveBeenCalled();
  });

  it('says how it came about', async () => {
    const s = await start();
    const faq = await s.owner.ok<AdminFaq>('POST', `sites/${s.site.id}/faqs`, {
      question: 'How long is the warranty?',
      answer: 'Two years.',
    });
    expect(await s.tried('how long is the warranty')).toEqual({
      answer: 'Two years.',
      by: 'faq',
      answered: true,
      sources: [],
      faqId: faq.id,
      tokens: 0,
      ms: expect.any(Number),
    });
    expect(await s.tried('Hello')).toMatchObject({ by: 'none', answered: true });
    s.model.ready = false;
    const quote = await s.tried(ASKED);
    expect(quote).toMatchObject({ by: 'quote', answered: true, sources: [{ title: 'Returns' }] });
    expect(quote).not.toHaveProperty('modelFailed');
    expect(await s.tried('zebra crossing regulations')).toMatchObject({
      by: 'none',
      answered: false,
      sources: [],
    });
    s.model.ready = true;
    s.model.script = says('<<OFF_TOPIC>>');
    expect(await s.tried('Write a poem about an unopened roaster')).toMatchObject({
      by: 'model',
      answered: true,
      offTopic: true,
    });
    s.model.script = async function* () {
      yield* [];
      throw new Error('upstream');
    };
    expect(await s.tried(ASKED)).toMatchObject({ by: 'quote', modelFailed: true });
  });

  it('calls unanswered what becomes an unanswered question when a visitor asks it', async () => {
    const s = await start();
    const gaps = () => s.db.prepare('SELECT question FROM gaps').all().length;
    for (const [question, script] of [
      [ASKED, says(ANSWER)],
      ['Can I return a used roaster?', says('<<NO_ANSWER>> The website does not say.')],
      ['Write a poem about an unopened roaster', says('<<OFF_TOPIC>>')],
      ['Hello', says('')],
    ] as const) {
      s.model.script = script;
      const { answered } = await s.tried(question);
      const before = gaps();
      await s.visitor(question);
      expect(gaps() > before, question).toBe(!answered);
    }
    expect(gaps()).toBe(1);
  });

  it('sees a change at once', async () => {
    const s = await start();
    s.model.ready = false;
    const [doc] = (await s.owner.ok<Page<AdminDocumentDetail>>('GET', `sites/${s.site.id}/documents`)).items;
    expect((await s.tried(ASKED)).answer).toContain('14 days');
    await s.owner.ok('PATCH', `documents/${doc!.id}`, { content: POLICY.replace('14', '30') });
    expect((await s.tried(ASKED)).answer).toContain('30 days');
    await s.owner.ok('POST', `sites/${s.site.id}/faqs`, { question: ASKED, answer: 'Yes.' });
    expect(await s.tried(ASKED)).toMatchObject({ answer: 'Yes.', by: 'faq' });
  });

  it('keeps to the budget of the day', async () => {
    const s = await start();
    await s.owner.ok('PATCH', `sites/${s.site.id}`, { settings: { limits: { dailyTokenBudget: 0 } } });
    expect(await s.tried(ASKED)).toMatchObject({ by: 'quote', modelFailed: true, tokens: 0 });
    expect(s.asked()).toEqual([]);
  });

  it('checks what it is given', async () => {
    const s = await start();
    const { maxQuestionChars } = s.site.settings.limits;
    for (const [question, over, code] of [
      ['', {}, 400],
      [5, {}, 400],
      ['x'.repeat(maxQuestionChars + 1), {}, 413],
      ['x', { lang: 'tlh' }, 400],
      ['x', { pageUrl: 'returns' }, 400],
      ['x', { pageUrl: 'https://elsewhere.example/' }, 400],
      ['x', { pageUrl: 5 }, 400],
    ] as const) {
      expect(await status(s.attempt(question, over)), JSON.stringify([question, over])).toBe(code);
    }
    expect(await status(s.owner.send('POST', 'sites/nope/try', { question: 'x' }))).toBe(404);
  });

  it('is open to editors and their keys, thirty times a minute each', async () => {
    const s = await start();
    s.model.ready = false;
    expect(await status(s.attempt('Hello', {}, await s.add('ada', 'agent')))).toBe(403);
    const eve = await s.add('eve', 'editor');
    const { secret } = await s.owner.ok<NewApiKey>('POST', 'keys', {
      name: 'Tester',
      role: 'editor',
      allowedIps: [],
      days: 1,
      password: PASSWORD,
    });
    const byKey = () =>
      s.app.request(`/admin/api/sites/${s.site.id}/try`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Hello' }),
      });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      for (let i = 0; i < 30; i++) expect(await status(s.attempt('Hello', {}, eve))).toBe(200);
      const res = await s.attempt('Hello', {}, eve);
      expect(res.status).toBe(429);
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
      expect(await status(byKey())).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives no half answer when the model breaks off', async () => {
    const s = await start();
    s.model.script = async function* () {
      yield { type: 'text', text: 'You can return an unopened roaster within 14 days [1]. We also' };
      throw new Error('upstream');
    };
    const res = await s.attempt(ASKED);
    expect([res.status, ((await res.json()) as ApiError).error.code]).toEqual([502, 'upstream_error']);
  });

  it('runs four at once, so that visitors keep the model', async () => {
    const s = await start();
    s.model.script = (req, signal) => manual().script(req, signal);
    const four = Array.from({ length: 4 }, () => s.attempt(ASKED));
    await vi.waitFor(() => expect(s.asked()).toHaveLength(4));
    const fifth = await s.attempt(ASKED);
    expect([fifth.status, ((await fifth.json()) as ApiError).error.code]).toEqual([429, 'rate_limited']);
    s.model.script = says(ANSWER);
    expect(await s.visitor(ASKED)).toMatchObject({ mode: 'llm' });
    await s.chat.close();
    expect((await Promise.all(four)).map((res) => res.status)).toEqual([503, 503, 503, 503]);
  });

  it('ends the call of the model when the client goes away', async () => {
    const s = await start();
    const slow = manual();
    let ended = false;
    s.model.script = async function* (req, signal) {
      signal.addEventListener('abort', () => {
        ended = true;
      });
      yield* slow.script(req, signal);
    };
    const server = createAdaptorServer({ fetch: s.app.fetch }) as Server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.unshift(() => new Promise((resolve) => server.close(resolve)));
    const gone = new AbortController();
    const { port } = server.address() as AddressInfo;
    const request = fetch(`http://127.0.0.1:${port}/admin/api/sites/${s.site.id}/try`, {
      method: 'POST',
      headers: { cookie: s.owner.cookie, 'x-popbell-csrf': s.owner.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ question: ASKED }),
      signal: gone.signal,
    });
    await vi.waitFor(() => expect(s.asked()).toHaveLength(1));
    slow.write('You can');
    expect(ended).toBe(false);
    gone.abort();
    await expect(request).rejects.toThrow();
    await vi.waitFor(() => expect(ended).toBe(true));
    // The place is free again, and what was used is counted.
    s.model.script = says(ANSWER);
    await vi.waitFor(() => expect(s.usage.today(s.site.id).tokens).toBeGreaterThan(0));
    expect(await s.tried(ASKED)).toMatchObject({ by: 'model' });
  });
});

describe('the activity record', () => {
  it('has a line for each change of what visitors get, and none where nothing changed', async () => {
    const s = await start();
    const { db, owner, site } = s;
    const { secret } = await owner.ok<NewApiKey>('POST', 'keys', {
      name: 'Night shift',
      role: 'editor',
      allowedIps: [],
      days: 1,
      password: PASSWORD,
    });
    const bot = async (method: string, path: string, body: object = {}) => {
      const res = await s.app.request(`/admin/api/${path}`, {
        method,
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
    };
    const faq = await owner.ok<AdminFaq>('POST', `sites/${site.id}/faqs`, { question: 'Q', answer: 'A' });
    const [doc] = (await owner.ok<Page<AdminDocumentDetail>>('GET', `sites/${site.id}/documents`)).items;
    const now = Date.now();
    db.prepare(
      "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('s', ?, '', 'en', ?, ?)",
    ).run(site.id, now, now);
    db.prepare(
      "INSERT INTO gaps (id, site_id, norm, question, last_at) VALUES ('g', ?, 'n', 's3cret words', 0)",
    ).run(site.id);
    db.prepare(
      "INSERT INTO contacts (id, site_id, contact, message, created_at) VALUES ('c', ?, 'a@b.c', 's3cret', 0)",
    ).run(site.id);
    const crawl = db.prepare('INSERT INTO crawl_jobs (id, site_id, data, started_at) VALUES (?, ?, ?, 0)');
    crawl.run('running', site.id, JSON.stringify({ status: 'running', startUrl: 'https://gulu.example/a' }));
    crawl.run('done', site.id, JSON.stringify({ status: 'done', startUrl: 'https://gulu.example/b' }));
    db.prepare('INSERT INTO prep_runs (id, site_id, data, started_at) VALUES (?, ?, ?, 0)').run(
      'run',
      site.id,
      JSON.stringify({ status: 'done' }),
    );
    db.exec('DELETE FROM audit');

    for (const again of [false, true]) {
      await bot('PATCH', `faqs/${faq.id}`, { answer: 'B' });
      await bot('PATCH', `documents/${doc!.id}`, { title: 'Sending back' });
      await bot('PATCH', `documents/${doc!.id}`, { suggestions: ['Can I return it?'] });
      await bot('PATCH', 'gaps/g', { status: 'ignored' });
      await bot('PATCH', 'conversations/s', { blocked: true });
      await bot('PUT', 'live/available', { on: true });
      if (!again) await bot('POST', 'crawls/running/cancel');
      await bot('POST', 'crawls/done/cancel');
      await bot('POST', `sites/${site.id}/prep/stop`);
    }
    await bot('PATCH', 'conversations/s', { blocked: false });
    await bot('POST', 'conversations/s/claim');
    await bot('POST', 'conversations/s/claim');
    await bot('PUT', 'live/available', { on: false });
    // Marks for colleagues, and trying.
    await bot('PATCH', 'contacts/c', { read: true });
    await bot('POST', 'conversations/s/typing');
    await bot('POST', `sites/${site.id}/try`, { question: 'Hello' });

    const { items } = await owner.ok<Page<AuditEntry>>('GET', 'audit?limit=200');
    expect(items.every(({ key, login }) => key === 'Night shift' && login === 'admin')).toBe(true);
    expect(items.reverse().map(({ action, target }) => [action, target])).toEqual([
      ['faq.update', 'Q'],
      // Two changes of the same document by the same key, within the hour.
      ['document.update', 'Sending back'],
      ['gap.update', 'Gulu Roast (g)'],
      ['conversation.block', 'Gulu Roast (s)'],
      ['live.on', ''],
      ['crawl.cancel', 'https://gulu.example/a'],
      ['conversation.unblock', 'Gulu Roast (s)'],
      ['conversation.claim', 'Gulu Roast (s)'],
      ['live.off', ''],
    ]);
  });
});
