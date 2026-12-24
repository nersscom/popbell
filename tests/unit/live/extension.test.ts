import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { createWebhook } from '../../../src/server/chat/webhook.ts';
import { type Chat, HttpError, type Prep, type Site } from '../../../src/server/contracts.ts';
import type { PeopleHooks, StaffText } from '../../../src/server/extension/people.ts';
import { createLive } from '../../../src/server/live/index.ts';
import type { SafeFetchOptions } from '../../../src/server/security/ssrf.ts';
import type { ApiError, ChatMessage } from '../../../src/shared/api.ts';
import { Client } from '../core/client.ts';
import { testServices } from '../core/helpers.ts';
import { follow, PAGE, textsOf } from './world.ts';

const sent: { text: string; contact?: object; conversation?: object }[] = [];
vi.mock('../../../src/server/security/ssrf.ts', async (original) => ({
  ...(await original<object>()),
  safeFetch: async (_url: string, options: SafeFetchOptions) => {
    sent.push(JSON.parse(options.body as string));
    return { status: 200, body: new Uint8Array() };
  },
}));

const PASSWORD = 'correct horse battery';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Both ways between "guten" and "好": enough to see which text goes where. */
const CHINESE = { lang: 'de', translation: { lang: 'zh-Hans', text: '你好', state: 'ok' } } as const;

async function createWorld() {
  const base = testServices({ adminPassword: PASSWORD, publicUrl: 'https://popbell.example.com' });
  const { db, services } = base;
  const lessons: Parameters<Prep['learn']>[1][] = [];
  services.chat = { stop() {}, draft: async () => ({ text: 'Hallo', sources: [] }) } as Partial<Chat> as Chat;
  services.prep = { learn: (_: string, lesson: never) => void lessons.push(lesson) } as Partial<Prep> as Prep;
  services.live = createLive({ ...services, addOn: () => services.extension });
  const site: Site = services.sites.create({
    name: '示例商店',
    baseUrl: 'https://shop.example.com',
    settings: { behavior: { webhookUrl: 'https://crm.example.com/hook' } },
  });
  const app = createApp(services);
  const owner = await new Client(app).signIn('login', { password: PASSWORD });
  const user = { id: 'usr_owner', login: 'admin', name: '小米', role: 'owner' as const };
  db.prepare("UPDATE users SET name = '小米', id = 'usr_owner'").run();
  const people: PeopleHooks = {};
  const state = { active: true };
  const session = { id: 'ses_1', siteId: site.id };
  db.prepare(
    "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('ses_1', ?, 'a', 'en', ?, ?)",
  ).run(site.id, Date.now(), Date.now());
  const { live } = services;
  const staff = follow((signal) => live.watch(user, signal));
  live.setAvailable(user, true);
  live.request(site, session, PAGE, 'a');
  live.claim(user, session.id);
  const tab = follow((signal) => live.events(session, { after: null, watch: false, ipHash: 'a' }, signal));
  await settle();
  services.extension = { name: 'test', isActive: () => state.active, people };
  return {
    ...base,
    live,
    lessons,
    site,
    owner,
    user,
    people,
    state,
    session,
    staff,
    tab,
    say: (text: string) => live.say({ site, session, text, clientId: crypto.randomUUID(), page: PAGE }),
    write: (text: string, confirmed: string | null = null, clientId: string = crypto.randomUUID()) =>
      live.write(user, session.id, { text, clientId, confirmed }),
    changes: () => staff.events.filter((event) => event.type === 'changed'),
    async end() {
      await live.close();
      await Promise.all([staff.leave(), tab.leave(), base.services.knowledge.close?.()]);
    },
  };
}
let world: Awaited<ReturnType<typeof createWorld>>;
beforeEach(async () => {
  sent.length = 0;
  world = await createWorld();
});
afterEach(() => world.end());

const refusal = async (work: Promise<unknown>) => {
  const err = await work.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(err instanceof HttpError)) throw new Error(`Expected an HttpError, got ${err}`);
  return err;
};

describe('what an add-on adds to a conversation with a person', () => {
  it('shows what a visitor writes at once, and the translation as a change that only staff gets', async () => {
    const waiting: (() => void)[] = [];
    const translated = new Set<string>();
    world.people.visitorWrote = (_site, _id, message) =>
      new Promise((resolve) =>
        waiting.push(() => {
          translated.add(message.id);
          resolve(message);
        }),
      );
    world.people.messages = (_site, messages, reader) =>
      messages.map((m) => (reader === 'team' && translated.has(m.id) ? { ...m, ...CHINESE } : m));
    const first = world.say('Guten Tag');
    const second = world.say('Sind Sie da?');
    await settle();
    expect(textsOf(world.staff.events).slice(-2)).toEqual(['Guten Tag', 'Sind Sie da?']);
    expect(world.changes()).toEqual([]);
    waiting[1]!();
    await settle();
    waiting[0]!();
    await settle();
    expect(world.changes()).toMatchObject([
      { conversationId: 'ses_1', message: { id: second.id, ...CHINESE } },
      { conversationId: 'ses_1', message: { id: first.id, ...CHINESE } },
    ]);
    expect(JSON.stringify(world.tab.events)).not.toContain('你好');
    expect(world.live.overview(world.user).conversations).toMatchObject([
      { lastText: 'Sind Sie da?', translation: { text: '你好' } },
    ]);
  });

  it('tells nobody about a translation for a conversation that is deleted or masked meanwhile', async () => {
    let finish = () => {};
    world.people.visitorWrote = (_site, _id, message) =>
      new Promise((resolve) => (finish = () => resolve({ ...message, ...CHINESE })));
    world.say('Rufen Sie 13812345678 an');
    world.live.release(world.user, 'ses_1');
    finish();
    await settle();
    expect(world.changes()).toMatchObject([{ message: { text: 'Rufen Sie [phone] an' } }]);
    world.live.claim(world.user, 'ses_1');
    world.say('Noch etwas');
    world.db.exec('DELETE FROM sessions');
    finish();
    await settle();
    expect(world.changes()).toHaveLength(1);
  });

  it('sends the visitor the translation of a reply and keeps what staff wrote', async () => {
    const stored: ChatMessage[] = [];
    const message = { lang: 'zh-Hans', translation: { lang: 'de', text: 'Ja', state: 'ok' } } as const;
    world.people.staffWrites = async () => ({ state: 'send', message });
    world.people.staffWrote = (_site, _id, m) => stored.push(m) > 0;
    world.people.messages = (_site, messages, reader) =>
      messages.map((m) =>
        !stored.some(({ id }) => id === m.id)
          ? m
          : reader === 'team'
            ? { ...m, ...message }
            : { ...m, text: 'Ja', lang: 'de', translation: { lang: 'zh-Hans', text: m.text, state: 'ok' } },
      );
    world.say('Kann ich die Maschine zurückgeben?');
    expect(await world.write('可以，七天内都可以退')).toMatchObject({
      text: '可以，七天内都可以退',
      ...message,
    });
    await settle();
    expect(textsOf(world.tab.events).at(-1)).toBe('Ja');
    expect(textsOf(world.staff.events).at(-1)).toBe('可以，七天内都可以退');
    // A tab that comes back gets the same.
    const later = follow((signal) =>
      world.live.events(world.session, { after: null, watch: false, ipHash: 'a' }, signal),
    );
    await settle();
    expect(textsOf(later.events).at(-1)).toBe('Ja');
    await later.leave();
    // Prep learns from the words of staff and not from ours.
    world.live.release(world.user, 'ses_1');
    expect(world.lessons).toMatchObject([
      { question: 'Kann ich die Maschine zurückgeben?', answer: '可以，七天内都可以退' },
    ]);
  });

  it('keeps the order in which replies were written, and sends none twice', async () => {
    const translate = new Map<string, (found: StaffText | null) => void>();
    world.people.staffWrites = (_site, _id, text) => new Promise((resolve) => translate.set(text, resolve));
    const slow = world.write('一', null, 'reply-one');
    const again = world.write('一', null, 'reply-one');
    const quick = world.write('二');
    await settle();
    expect([...translate.keys()]).toEqual(['一']);
    translate.get('一')!(null);
    await slow;
    await settle();
    translate.get('二')!(null);
    await quick;
    expect((await again).id).toBe((await slow).id);
    await settle();
    expect(textsOf(world.tab.events).slice(-2)).toEqual(['一', '二']);
  });

  it('sends nothing before a person has looked at a doubtful translation', async () => {
    const check: StaffText = { state: 'confirm', translation: '999', back: '999 元', faults: ['number'] };
    const asked: (string | null)[] = [];
    world.people.staffWrites = async (_site, _id, _text, { confirmed }) => {
      asked.push(confirmed);
      return confirmed ? null : check;
    };
    const path = 'conversations/ses_1/messages';
    const input = { text: '899 元', clientId: 'reply-one' };
    const refused = await world.owner.send('POST', path, input);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as ApiError).error).toMatchObject({ code: 'conflict', reply: check });
    await settle();
    expect(textsOf(world.tab.events)).not.toContain('899 元');
    const { message } = await world.owner.ok<{ message: ChatMessage }>('POST', path, {
      ...input,
      confirmed: '899',
    });
    expect(message.text).toBe('899 元');
    expect(asked).toEqual([null, '899']);
  });

  it('never sends in the wrong language because the add-on fails, unless staff says so', async () => {
    world.people.staffWrites = async () => {
      throw new Error('broken');
    };
    expect((await refusal(world.write('你好'))).extra.reply).toEqual({ state: 'failed', faults: [] });
    expect((await world.write('你好', '你好')).text).toBe('你好');
    world.people.staffWrites = async () => ({ state: 'send', message: CHINESE });
    const before = textsOf(world.tab.events).length;
    world.people.staffWrote = () => {
      throw new Error('disk');
    };
    expect((await refusal(world.write('在吗'))).extra.reply).toEqual({ state: 'failed', faults: [] });
    world.people.staffWrote = () => false;
    expect((await refusal(world.write('在吗'))).extra.reply).toEqual({ state: 'failed', faults: [] });
    await settle();
    expect(textsOf(world.tab.events)).toHaveLength(before);
    world.logged.length = 0;
  });

  it('asks again when the translation that staff has agreed to cannot go out without the add-on', async () => {
    const lost = { state: 'failed', faults: ['unavailable'] };
    world.state.active = false;
    expect((await refusal(world.write('你好', 'Hallo'))).extra.reply).toEqual(lost);
    expect((await world.write('你好', '你好')).text).toBe('你好');
  });

  it('sends nothing into a conversation that ended, or for somebody who may not any more', async () => {
    let finish = () => {};
    world.people.staffWrites = () => new Promise((resolve) => (finish = () => resolve(null)));
    const input = { text: '你好', confirmed: null, clientId: 'reply-one' };
    const revoked = world.live.write(world.user, 'ses_1', { ...input, mayStill: () => false });
    await settle();
    finish();
    expect((await refusal(revoked)).status).toBe(401);
    const late = world.write('你好');
    await settle();
    world.live.leave('ses_1');
    finish();
    expect((await refusal(late)).status).toBe(409);
    expect(world.db.prepare("SELECT count(*) AS n FROM messages WHERE text = '你好'").get()!.n).toBe(0);
  });

  it('counts for nothing when it is not active, and a failing one changes nothing', async () => {
    const fail = vi.fn(() => {
      throw new Error('broken');
    });
    Object.assign(world.people, {
      messages: fail,
      visitorWrote: fail,
      gaps: fail,
      contacts: fail,
      draft: fail,
    });
    world.state.active = false;
    world.say('Hallo');
    await world.write('你好');
    const path = 'conversations/ses_1';
    const before = await world.owner.ok('GET', path);
    expect(fail).not.toHaveBeenCalled();
    world.state.active = true;
    expect(await world.owner.ok('GET', path)).toEqual(before);
    expect(await world.owner.ok('POST', `${path}/draft`)).toEqual({ text: 'Hallo', sources: [] });
    world.say('Noch da?');
    await settle();
    expect(textsOf(world.staff.events).at(-1)).toBe('Noch da?');
    expect(fail).toHaveBeenCalled();
    world.logged.length = 0;
  });

  it('gives staff a draft in their language', async () => {
    world.people.draft = async (_site, id, draft) => ({ ...draft, text: `${id}: 你好` });
    expect(await world.owner.ok('POST', 'conversations/ses_1/draft')).toMatchObject({ text: 'ses_1: 你好' });
  });
});

describe('the language of notifications', () => {
  it('is the one in which the owner has the console open', async () => {
    const { webhookUrl } = world.site.settings.behavior;
    expect(webhookUrl).toBeTruthy();
    expect(sent[0]!.text).toContain('A visitor is waiting');
    const stream = await world.owner.send('GET', 'live/stream?lang=zh');
    await stream.body!.cancel();
    const { text } = await world.owner
      .ok<{ ok: boolean }>('POST', `sites/${world.site.id}/notify/test`)
      .then(() => sent.at(-1)!);
    expect(text).toContain('最近 7 天小结');
    // Nothing but the two languages that there are.
    const other = await world.owner.send('GET', 'live/stream?lang=fr');
    await other.body!.cancel();
    expect(world.db.prepare("SELECT value FROM kv WHERE key LIKE 'console.lang.%'").all()).toEqual([
      { value: 'zh' },
    ]);
  });

  const CONTACT = {
    ...{ id: 'ct_1', name: '', contact: 'anna@example.com', message: 'Rückruf bitte', lead: false },
    ...{ pageUrl: null, conversationId: 'ses_1', createdAt: 1 },
  };

  it('has the translation first and then the original, and tells the consoles when it is there', async () => {
    world.people.contactLeft = async (_site, contact) => ({ ...contact, ...CHINESE });
    createWebhook(world.services).contactCreated(world.site, CONTACT, 'zh');
    await settle();
    expect(sent.at(-1)).toMatchObject({
      text: '示例商店：“anna@example.com”\n“你好”\n原文：“Rückruf bitte”',
      contact: { message: 'Rückruf bitte', ...CHINESE },
    });
    expect(world.staff.events.at(-1)).toEqual({ type: 'contacts', siteId: world.site.id });

    world.people.visitorWrote = async (_site, _id, message) => ({ ...message, ...CHINESE });
    world.db
      .prepare(
        `INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES ('ses_2', ?, 'b', 'en', 1, 1)`,
      )
      .run(world.site.id);
    world.db
      .prepare(
        `INSERT INTO messages (id, session_id, site_id, role, text, status, created_at)
         VALUES ('q', 'ses_2', ?, 'user', 'Ist jemand da?', 'done', 1)`,
      )
      .run(world.site.id);
    world.live.request(world.site, { id: 'ses_2', siteId: world.site.id }, PAGE, 'b');
    await settle();
    expect(sent.at(-1)!.text).toContain('“你好”\nOriginal: “Ist jemand da?”');
    expect(sent.at(-1)!.conversation).toMatchObject({ question: 'Ist jemand da?', ...{ translation: {} } });
  });

  it('goes out without a translation that takes too long', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      world.people.contactLeft = () => new Promise(() => {});
      const before = sent.length;
      createWebhook(world.services).contactCreated(world.site, CONTACT, 'zh');
      await vi.advanceTimersByTimeAsync(7_000);
      expect(sent).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sent.at(-1)!.text).toBe('示例商店：“anna@example.com”\n“Rückruf bitte”');
    } finally {
      vi.useRealTimers();
    }
  });
});
