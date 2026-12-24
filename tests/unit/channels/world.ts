import { createHmac } from 'node:crypto';
import { createApp } from '../../../src/server/app.ts';
import { createChat } from '../../../src/server/chat/index.ts';
import type { Config, Knowledge, Llm, Services } from '../../../src/server/contracts.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import type { DeepPartial, SiteSettings } from '../../../src/shared/api.ts';
import { FakeKnowledge, FakeLlm, hit, ORIGIN, says } from '../chat/fakes.ts';
import { Client } from '../core/client.ts';
import { solve, testServices } from '../core/helpers.ts';

export const SERVER = 'https://assistant.example.net';
export const APP_ID = 'wx0123456789abcdef';
export const MINI_PROGRAM = `https://servicewechat.com/${APP_ID}/42/page-frame.html`;
export const PASSWORD = 'correct horse battery';

type Headers = Record<string, string>;
export const WEBSITE: Headers = { origin: ORIGIN };
/** What wx.request sends: no Origin, and a Referer that the program cannot change. */
export const WECHAT: Headers = { referer: MINI_PROGRAM };
export const CHAT_PAGE: Headers = { origin: SERVER, referer: `${SERVER}/chat/shop?lang=zh` };
/** The console sends no Referer at all. */
export const CONSOLE: Headers = { origin: SERVER };

/** The whole application in memory. Only the search and the model are scripted. */
export async function start(settings: DeepPartial<SiteSettings> = {}, config: Partial<Config> = {}) {
  const base = testServices({ publicUrl: SERVER, ...config });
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
  const auth = createAdminAuth(services.db, services.config);
  const app = createApp(services, auth);
  const site = services.sites.create({ name: '咕噜焙', baseUrl: ORIGIN });
  services.sites.update(site.id, {
    settings: { ...settings, channels: { page: true, wechat: [APP_ID], ...settings.channels } },
  });

  const post = (path: string, body: object, headers: Headers = WEBSITE) =>
    app.request(`${SERVER}/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', ...headers },
      body: JSON.stringify(body),
    });
  const call = async (path: string, body: object, headers?: Headers) => {
    const res = await post(path, body, headers);
    // biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely in assertions
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  /** A visitor with a fresh conversation. */
  const visit = async (headers?: Headers, page: object = {}) => {
    const boot = await call('boot', { site: site.id, page }, headers);
    const pow = solve(boot.body.challenge);
    return String((await call('session', { site: site.id, page, pow }, headers)).body.token);
  };
  const ask = async (token: string, text: string, headers?: Headers, page: object = {}) => {
    const res = await post('ask', { token, text, clientId: crypto.randomUUID(), page }, headers);
    return { status: res.status, headers: res.headers, stream: await res.text() };
  };
  const owner = async () => new Client(app).signIn('setup', { token: auth.setupToken, password: PASSWORD });
  const sessionOf = (token: string) =>
    services.db.prepare('SELECT * FROM sessions WHERE id = ?').get(token.split('.')[0]!)!;
  return {
    ...services,
    app,
    knowledge,
    llm,
    site,
    post,
    call,
    visit,
    ask,
    owner,
    sessionOf,
    stop: () => services.chat.close(),
  };
}
export type World = Awaited<ReturnType<typeof start>>;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Signs like the usual JWT libraries: the secret's characters are the key. */
export function sign(claims: unknown, secret: string, header: object = { alg: 'HS256', typ: 'JWT' }): string {
  const text = `${encode(header)}.${encode(claims)}`;
  return `${text}.${createHmac('sha256', secret).update(text).digest('base64url')}`;
}

export const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;
