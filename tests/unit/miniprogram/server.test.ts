/**
 * The mini program component against the real server: HTTP, limits, tokens, search and live support. Only the language
 * model is a stand-in.
 */
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { startMockLlm } from '../../../scripts/mock-llm.mjs';
import { createApp } from '../../../src/server/app.ts';
import { createChat } from '../../../src/server/chat/index.ts';
import type { Services, StaffUser } from '../../../src/server/contracts.ts';
import { createKnowledge } from '../../../src/server/knowledge/index.ts';
import { createLive } from '../../../src/server/live/index.ts';
import { createLlm } from '../../../src/server/llm/index.ts';
import { testServices } from '../core/helpers.ts';
import { type Any, bytes, type Call, startPhone } from './phone.ts';

/** WeChat adds this to every request, and never an Origin. Programs cannot change it. */
const REFERER = 'https://servicewechat.com/wx0123456789abcdef/0/page-frame.html';
const WEBSITE = 'https://shop.example.com';

let llm: Awaited<ReturnType<typeof startMockLlm>>;
let services: Services;
let server: Server;
let siteId: string;
let boss: StaffUser;

beforeAll(async () => {
  llm = await startMockLlm({ delay: 5 });
  const base = testServices({
    allowPrivateNetwork: true,
    llm: { provider: 'openai', baseUrl: `${llm.url}/v1`, model: 'mock', apiKey: '' },
  }).services;
  const { db, config, log, sites, guard } = base;
  services = { ...base, llm: createLlm({ db, config, log }) };
  services.knowledge = createKnowledge({ db, config, log, llm: services.llm, sites, guard });
  services.chat = createChat({ ...services, live: { online: (site) => services.live.online(site) } });
  await base.live.close();
  services.live = createLive(services);
  server = createAdaptorServer({ fetch: createApp(services).fetch }) as Server;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  siteId = sites.create({ name: '咕噜焙', baseUrl: WEBSITE }).id;
  sites.update(siteId, { settings: { channels: { wechat: ['wx0123456789abcdef'] } } });
  await services.knowledge.upsert(siteId, {
    kind: 'page',
    url: `${WEBSITE}/shipping`,
    title: '保修与配送',
    content:
      '# 保修\n\n整机保修 2 年，加热管与电机保修 3 年 ☕。易损件不在保修范围内。\n\n# 运费\n\n满 ¥299 包邮。',
  });
  db.prepare(
    "INSERT INTO users (id, login, name, role, created_at) VALUES ('boss', 'boss', '小陈', 'owner', 0)",
  ).run();
  boss = { id: 'boss', login: 'boss', name: '小陈', role: 'owner' };
});
afterAll(async () => {
  await Promise.all([services.chat.close(), services.live.close(), services.prep.close()]);
  await services.knowledge.close();
  server.closeAllConnections();
  server.close();
  await llm.close();
});

/** wx.request over HTTP. Pieces are cut where it hurts: inside characters. */
function overHttp({ pieces = true, cut = false }) {
  return (call: Call) => {
    const { port } = server.address() as AddressInfo;
    const headers = { ...call.header, referer: REFERER };
    const req = request(
      { host: '127.0.0.1', port, path: `/v1/${call.path}`, method: 'POST', headers },
      (res) => {
        const whole: Buffer[] = [];
        res.on('data', (data: Buffer) => {
          whole.push(data);
          if (call.aborted) return void req.destroy();
          if (!call.enableChunked || !pieces) return;
          for (let at = 0; at < data.length; at += 7) call.piece(data.subarray(at, at + 7));
          if (cut && call.path === 'ask' && Buffer.concat(whole).includes('"delta"')) {
            req.destroy();
            call.fail('request:fail interrupted');
          }
        });
        res.on('end', () => {
          const body = Buffer.concat(whole);
          if (!call.enableChunked) call.success(res.statusCode ?? 0, JSON.parse(body.toString()));
          else call.success(res.statusCode ?? 0, pieces ? new ArrayBuffer(0) : bytes(body));
        });
        res.on('error', () => {});
      },
    );
    req.on('error', () => call.fail('request:fail'));
    req.end(call.data);
  };
}

let app: Any;
let phone: ReturnType<typeof startPhone>;
const open = (network = {}, storage?: Map<string, unknown>) => {
  const { port } = server.address() as AddressInfo;
  phone = startPhone(overHttp(network), storage);
  app = phone.require('lib/assistant').assistantFor(`http://127.0.0.1:${port}`, siteId);
  app.visit({ url: '', title: 'G2 滚筒烘焙机' });
  return app.start();
};
const answered = () => vi.waitFor(() => expect(app.chat.busy).toBe(false), { timeout: 10_000 });
const newest = () => app.chat.turns.at(-1);

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => {
  phone.emit('hide');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('answers from the knowledge base, piece by piece', async () => {
  await open();
  expect(app.config.siteName).toBe('咕噜焙');
  const lengths = new Set<number>();
  app.listen(() => lengths.add(newest()?.text.length));
  app.ask('加热管保修多久？');
  await answered();
  expect(newest()).toMatchObject({ role: 'assistant', status: 'done' });
  expect(newest().text).toContain('保修 3 年 ☕');
  expect(newest().sources[0]).toMatchObject({ n: 1, title: '保修与配送' });
  expect(lengths.size).toBeGreaterThan(5);
});

it('shows the same answer on phones that deliver it in one go', async () => {
  await open({ pieces: false });
  app.ask('加热管保修多久？');
  await answered();
  expect(newest().text).toContain('保修 3 年 ☕');
});

it('finishes an answer whose connection was cut in the middle', async () => {
  await open({ cut: true });
  // Not asked before: an answer from the cache can arrive in one piece, which leaves nothing to cut.
  app.ask('电机坏了能保修吗，保多久？');
  await answered();
  expect(phone.sent('ask')).toHaveLength(1);
  expect(phone.sent('resume').length).toBeGreaterThan(0);
  expect(newest()).toMatchObject({ status: 'done' });
  expect(newest().text).toContain('保修 3 年 ☕');
});

it('has the conversation again after a restart, and deletes it when asked to', async () => {
  await open();
  app.ask('满多少包邮？');
  await answered();
  const { text } = newest();
  phone.emit('hide');
  await open({}, phone.storage);
  expect(newest().text).toBe(text);
  await app.startOver();
  expect(app.chat.turns).toEqual([]);
  phone.emit('hide');
  await open({}, phone.storage);
  expect(app.chat.turns).toEqual([]);
});

it.each([
  ['with a connection that stays open', true],
  ['by asking from time to time', false],
])('talks to staff %s', { timeout: 30_000 }, async (_, pieces) => {
  const site = services.sites.get(siteId)!;
  services.sites.update(siteId, { settings: { behavior: { handoff: { enabled: true, live: true } } } });
  const leaving = new AbortController();
  const console_ = (async () => {
    for await (const _event of services.live.watch(boss, leaving.signal));
  })();
  services.live.setAvailable(boss, true);
  expect(services.live.online(site)).toBe(true);

  await open({ pieces });
  expect(await app.talk()).toBe(true);
  expect(app.human.state.stage).toBe('waiting');
  const id = String(phone.storage.get(`popbell:${siteId}:token`)).split('.')[0]!;
  services.live.claim(boss, id);
  await vi.waitFor(() => expect(app.human.state).toMatchObject({ stage: 'active', agent: '小陈' }), {
    timeout: 12_000,
  });
  app.ask('电压是 100V');
  await vi.waitFor(() => expect(app.chat.turns.at(-1).delivery).toBe(''));
  services.live.reply(boss, id, { text: 'G2 只支持 220V', clientId: crypto.randomUUID() });
  await vi.waitFor(
    () => expect(newest()).toMatchObject({ mode: 'human', author: '小陈', text: 'G2 只支持 220V' }),
    {
      timeout: 12_000,
    },
  );
  await app.human.leave();
  expect(app.human.state).toBe(null);
  leaving.abort();
  await console_;
});
