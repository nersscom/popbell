import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminLiveEvent } from '../../../src/shared/api.ts';
import { httpError } from '../core/helpers.ts';
import { createLiveWorld, fakeTime, textsOf } from './world.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let world: ReturnType<typeof createLiveWorld>;
beforeEach(() => {
  fakeTime();
  world = createLiveWorld();
});
afterEach(async () => {
  await Promise.all([world.live.close(), world.services.prep.close()]);
  expect(vi.getTimerCount()).toBe(0);
  expect(world.logged).toEqual([]);
  vi.useRealTimers();
});

/** Lets streams deliver what was sent. */
const settled = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const lastList = (events: AdminLiveEvent[]) => events.findLast((event) => event.type === 'live')!.live;

describe('who is available', () => {
  it('needs the switch and an open console, and forgives a reload', async () => {
    const { live, mia, site } = world;
    live.setAvailable(mia, true);
    await settled(31 * SECOND);
    expect(live.online(site)).toBe(false);
    const console_ = world.console(mia);
    expect(live.online(site)).toBe(true);
    await console_.leave();
    await settled(29 * SECOND);
    expect(live.online(site)).toBe(true);
    await settled(2 * SECOND);
    expect(live.online(site)).toBe(false);
  });

  it('can be switched off by the person, and for a site', async () => {
    const { live, mia } = world;
    const console_ = world.arrive(mia);
    for (const handoff of [{ live: false }, { live: true, enabled: false }]) {
      world.sites.update(world.site.id, { settings: { behavior: { handoff } } });
      expect(live.online(world.site)).toBe(false);
      expect(world.request(world.visitor(JSON.stringify(handoff)))).toBeNull();
    }
    world.sites.update(world.site.id, { settings: { behavior: { handoff: { enabled: true } } } });
    expect(live.online(world.site)).toBe(true);
    expect(live.setAvailable(mia, false)).toMatchObject({ available: false, staff: [] });
    expect(live.online(world.site)).toBe(false);
    await console_.leave();
  });

  it('remembers the switch across a restart', async () => {
    const { mia, leo } = world;
    const console_ = world.arrive(mia);
    await world.restart();
    await console_.leave();
    // The console gets the time to come back.
    expect(world.live.online(world.site)).toBe(true);
    await settled(31 * SECOND);
    expect(world.live.online(world.site)).toBe(false);
    const again = world.console(mia);
    expect(world.live.overview(mia)).toMatchObject({ available: true, staff: [{ id: 'mia', name: '小米' }] });
    expect(world.live.overview(leo).available).toBe(false);
    await again.leave();
  });

  it('forgets people whose account is gone', async () => {
    const console_ = world.arrive(world.mia);
    await console_.leave();
    world.db.exec("UPDATE users SET disabled = 1 WHERE id = 'mia'");
    await world.restart();
    expect(world.live.online(world.site)).toBe(false);
  });
});

describe('a conversation with a person', () => {
  it('shows staff what a waiting visitor said last, not what the assistant did', () => {
    const { live, mia } = world;
    world.arrive(mia);
    const visitor = world.visitor('v');
    const silent = world.visitor('w');
    world.asked(visitor, '能退吗', '没有找到', { answered: 0 });
    world.request(visitor);
    world.request(silent);
    const previews = () => live.overview(mia).conversations.map(({ lastText }) => lastText);
    expect(previews()).toEqual(['能退吗', '']);
    live.claim(mia, 'v');
    // Whoever waits comes first.
    expect(previews()).toEqual(['', '没有找到']);
  });

  it('goes from the queue to a person and back, and everyone sees the same', async () => {
    const { live, mia } = world;
    const console_ = world.arrive(mia);
    const visitor = world.visitor('v');
    expect(world.request(visitor)).toMatchObject({ stage: 'waiting', position: 1 });
    // A second click changes nothing.
    expect(world.request(visitor)).toMatchObject({ stage: 'waiting', position: 1 });
    const tabs = [world.tab(visitor), world.tab(visitor)];
    world.say(visitor, '在吗，订单 A1');
    live.claim(mia, 'v');
    live.claim(mia, 'v');
    world.reply(mia, visitor, '在的');
    live.staffTyping(mia, 'v');
    live.typing('v');
    await settled(200);
    const { conversations } = lastList(console_.events);
    expect(conversations).toMatchObject([
      { id: 'v', siteName: '示例商店', stage: 'active', agentId: 'mia', agentName: '小米', unanswered: 0 },
    ]);
    expect(conversations[0]).toMatchObject({ lastText: '在的', pageUrl: 'https://shop.example.com/refund' });
    live.release(mia, 'v');
    // The visitor may have left at the same moment.
    live.release(mia, 'v');
    await settled(200);

    const texts = ['human.waiting', '在吗，订单 A1', 'human.joined', '在的', 'human.left'];
    for (const { events, reading } of tabs) {
      expect(textsOf(events)).toEqual(texts);
      expect(events[0]).toMatchObject({ type: 'state', human: { stage: 'waiting', position: 1 } });
      expect(events).toContainEqual({
        type: 'state',
        human: { stage: 'active', since: expect.any(Number), agent: '小米' },
      });
      expect(events).toContainEqual({ type: 'typing' });
      expect(events.at(-1)).toEqual({ type: 'state', human: null });
      expect(reading.ended).toBe(true);
    }
    expect(textsOf(console_.events)).toEqual(texts);
    expect(console_.events).toContainEqual({ type: 'typing', conversationId: 'v' });
    expect(lastList(console_.events).conversations).toEqual([]);
    expect(live.state('v')).toBeNull();
    expect(httpError(() => world.say(visitor, 'noch da?')).code).toBe('conflict');
    expect(world.rows(visitor).map((row) => [row.role, row.mode, row.author])).toEqual([
      ['assistant', 'notice', null],
      ['user', 'human', null],
      ['assistant', 'notice', '小米'],
      ['assistant', 'human', '小米'],
      ['assistant', 'notice', '小米'],
    ]);
    expect(world.db.prepare('SELECT human FROM usage_daily').get()).toEqual({ human: 1 });
    await console_.leave();
  });

  it('gives a neutral word instead of the login of a person without a name', async () => {
    const console_ = world.arrive(world.leo);
    const visitor = world.visitor('v');
    world.request(visitor);
    world.live.claim(world.leo, 'v');
    world.reply(world.leo, visitor, '你好');
    expect(world.live.state('v')).toMatchObject({ stage: 'active', agent: '客服' });
    expect(world.live.overview(world.leo).conversations[0]!.agentName).toBe('leo-login');
    const tab = world.tab(visitor);
    await settled();
    expect(JSON.stringify(tab.events)).not.toContain('leo');
    await tab.leave();
    await console_.leave();
  });

  it('has one winner when two people claim at once, whoever they are', () => {
    const { live, mia, leo, boss } = world;
    const visitor = world.visitor('v');
    for (const user of [mia, leo, boss]) world.console(user);
    live.setAvailable(mia, true);
    world.request(visitor);
    live.claim(mia, 'v');
    for (const late of [leo, boss]) {
      const { status, code } = httpError(() => live.claim(late, 'v'));
      expect([status, code]).toEqual([409, 'conflict']);
      expect(httpError(() => world.reply(late, visitor, 'x')).status).toBe(409);
      expect(httpError(() => live.release(late, 'v')).status).toBe(409);
    }
    expect(world.notices(visitor)).toEqual(['human.waiting', 'human.joined']);
  });

  it('can be taken over by an owner later, and by nobody else', async () => {
    const { live, mia, leo, boss } = world;
    const visitor = world.visitor('v');
    for (const user of [mia, leo, boss]) world.console(user);
    live.claim(mia, 'v');
    await settled(MINUTE);
    expect(httpError(() => live.claim(leo, 'v')).status).toBe(409);
    live.claim(boss, 'v');
    expect(httpError(() => world.reply(mia, visitor, 'x')).status).toBe(409);
    expect(world.reply(boss, visitor, 'Hi').author).toBe('老板');
    // One conversation, however many people take part.
    expect(world.db.prepare('SELECT human FROM usage_daily').get()).toEqual({ human: 1 });
  });

  it('may start with staff, who then stop the running answer', () => {
    const { live, mia, db, site } = world;
    world.visitor('v');
    db.prepare(
      `INSERT INTO messages (id, session_id, site_id, role, text, status, created_at)
       VALUES ('busy', 'v', ?, 'assistant', '7 天', 'streaming', 0)`,
    ).run(site.id);
    world.console(mia);
    live.claim(mia, 'v');
    expect(world.stopped).toEqual(['busy']);
    expect(live.state('v')).toMatchObject({ stage: 'active', agent: '小米' });
    db.prepare('UPDATE sessions SET human = NULL, last_active_at = 0').run();
    expect(httpError(() => live.claim(mia, 'v')).code).toBe('conflict');
    expect(httpError(() => live.claim(mia, 'nope')).code).toBe('not_found');
  });

  it('sends each message once, whoever repeats it', () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    world.console(mia);
    live.claim(mia, 'v');
    const id = crypto.randomUUID();
    const first = world.say(visitor, '一', id);
    expect(world.say(visitor, '一', id)).toEqual(first);
    // The same id from the other side is another message.
    const reply = world.reply(mia, visitor, '二', id);
    expect(world.reply(mia, visitor, '二', id)).toEqual(reply);
    live.release(mia, 'v');
    expect(world.say(visitor, '一', id).id).toBe(first.id);
    expect(world.reply(mia, visitor, '二', id).id).toBe(reply.id);
    expect(world.rows(visitor).filter((row) => row.mode === 'human')).toHaveLength(2);
  });
});

describe('the end of a conversation', () => {
  it('comes after three minutes when nobody takes it', async () => {
    const console_ = world.arrive(world.mia);
    const visitor = world.visitor('v');
    world.request(visitor);
    const tab = world.tab(visitor);
    await settled(2.9 * MINUTE);
    expect(world.live.state('v')).not.toBeNull();
    await settled(0.2 * MINUTE);
    expect(world.live.state('v')).toBeNull();
    expect(textsOf(tab.events)).toEqual(['human.waiting', 'human.missed']);
    expect(tab.reading.ended).toBe(true);
    await console_.leave();
  });

  it('comes soon when all staff leave, and at once when they switch off', async () => {
    const consoles = [world.arrive(world.mia), world.arrive(world.leo)];
    const [one, two] = [world.visitor('1'), world.visitor('2')];
    world.request(one);
    world.live.setAvailable(world.mia, false);
    expect(world.live.state('1')).not.toBeNull();
    world.live.setAvailable(world.leo, false);
    expect(world.notices(one)).toEqual(['human.waiting', 'human.missed']);
    world.live.setAvailable(world.leo, true);
    world.request(two);
    for (const console_ of consoles) await console_.leave();
    await settled(40 * SECOND);
    expect(world.notices(two)).toEqual(['human.waiting', 'human.missed']);
  });

  it('comes when the person is gone for two minutes, not when they reload', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const first = world.console(mia);
    live.claim(mia, 'v');
    await first.leave();
    await settled(1.9 * MINUTE);
    const second = world.console(mia);
    await settled(10 * MINUTE);
    expect(live.state('v')).not.toBeNull();
    await second.leave();
    await settled(2.2 * MINUTE);
    expect(world.notices(visitor)).toEqual(['human.joined', 'human.left']);
  });

  it('comes after half an hour of silence, counted from the last message', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const console_ = world.console(mia);
    live.claim(mia, 'v');
    await settled(25 * MINUTE);
    world.say(visitor, '稍等我找一下');
    await settled(25 * MINUTE);
    expect(live.state('v')).not.toBeNull();
    await settled(6 * MINUTE);
    expect(live.state('v')).toBeNull();
    await console_.leave();
  });

  it('comes when the account is deleted', async () => {
    const { live, mia, db } = world;
    world.visitor('v');
    const console_ = world.console(mia);
    live.claim(mia, 'v');
    db.exec("DELETE FROM users WHERE id = 'mia'");
    await settled(6 * SECOND);
    expect(live.state('v')).toBeNull();
    await console_.leave();
  });

  it('reaches tabs whose conversation was deleted', async () => {
    const { live, mia, db } = world;
    const [one, two] = [world.visitor('1'), world.visitor('2')];
    const console_ = world.console(mia);
    for (const id of ['1', '2']) live.claim(mia, id);
    const tabs = [world.tab(one), world.tab(two)];
    db.exec('DELETE FROM sessions');
    // Told by the route, or found at the next check, for example when a whole site was deleted.
    live.leave('1');
    await settled(200);
    expect(tabs.map(({ reading }) => reading.ended)).toEqual([true, false]);
    expect(lastList(console_.events).conversations).toEqual([]);
    await settled(6 * SECOND);
    expect(tabs[1]!.events.at(-1)).toEqual({ type: 'state', human: null });
    expect(tabs[1]!.reading.ended).toBe(true);
    await console_.leave();
  });

  it('is caught up on after a restart, and what still runs goes on', async () => {
    const { mia } = world;
    const [old, waiting, active] = ['old', 'waiting', 'active'].map((id) => world.visitor(id)) as [
      never,
      never,
      never,
    ];
    world.arrive(mia);
    world.request(old);
    await settled(2.5 * MINUTE);
    world.request(waiting);
    world.live.claim(mia, 'active');
    world.say(active, '我的手机 13812345678');
    await world.restart();
    const console_ = world.console(mia);
    expect(world.live.state('active')).toMatchObject({ stage: 'active', agent: '小米' });
    await settled(MINUTE);
    expect(world.live.state('old')).toBeNull();
    expect(world.notices(old)).toEqual(['human.waiting', 'human.missed']);
    expect(world.live.state('waiting')).toMatchObject({ stage: 'waiting', position: 1 });
    expect(world.reply(mia, active, '收到').text).toBe('收到');
    // Nobody comes back.
    await world.restart();
    await console_.leave();
    await settled(3 * MINUTE);
    expect([world.live.state('waiting'), world.live.state('active')]).toEqual([null, null]);
    expect(JSON.stringify(world.rows(active))).not.toContain('13812345678');
  });
});

describe('the queue', () => {
  it('tells everyone their place when it moves', async () => {
    const { live, mia } = world;
    const console_ = world.arrive(mia);
    const visitors = ['a', 'b', 'c'].map((id) => world.visitor(id));
    expect(visitors.map((visitor) => world.request(visitor))).toMatchObject([
      { position: 1 },
      { position: 2 },
      { position: 3 },
    ]);
    const last = world.tab(visitors[2]!);
    await settled(200);
    live.claim(mia, 'a');
    await settled(200);
    live.leave('b');
    await settled(200);
    const places = last.events.flatMap((e) =>
      e.type === 'state' && e.human?.stage === 'waiting' ? e.human.position : [],
    );
    expect([...new Set(places)]).toEqual([3, 2, 1]);
    expect(live.overview(mia).conversations.map(({ id, stage }) => [id, stage])).toEqual([
      ['c', 'waiting'],
      ['a', 'active'],
    ]);
    await last.leave();
    await console_.leave();
  });

  it('is limited per address, per network and per site', () => {
    world.arrive(world.mia);
    const accepted = (count: number, ip: (i: number) => string) =>
      Array.from({ length: count }, (_, i) =>
        world.request(world.visitor(crypto.randomUUID(), ip(i))),
      ).filter(Boolean).length;
    expect(accepted(6, () => 'office')).toBe(3);
    expect(accepted(20, (i) => `${i}.customer`)).toBe(15);
    expect(accepted(60, (i) => `ip${i}`)).toBe(50 - 18);
  });

  it('counts the address a visitor asks from, not the one the conversation began at', () => {
    world.arrive(world.mia);
    const accepted = Array.from({ length: 5 }, (_, i) => {
      const visitor = world.visitor(`v${i}`, `yesterday${i}`);
      world.move(visitor, 'today');
      return world.request(visitor) !== null;
    });
    expect(accepted).toEqual([true, true, true, false, false]);
  });
});

describe('streams', () => {
  it('give a tab that comes back what it missed, and nothing of anyone else', async () => {
    const { live, mia } = world;
    const [visitor, other] = [world.visitor('v'), world.visitor('w')];
    const console_ = world.console(mia);
    live.claim(mia, 'v');
    live.claim(mia, 'w');
    const secret = world.say(other, '别人的秘密');
    const seen = world.say(visitor, '一');
    world.reply(mia, visitor, '二');
    world.say(visitor, '三');
    const back = world.tab(visitor, seen.id);
    await settled();
    expect(textsOf(back.events)).toEqual(['二', '三']);
    // An id of another conversation opens nothing and tells nothing.
    const [foreign, unknown] = [world.tab(visitor, secret.id), world.tab(visitor, 'nope')];
    await settled();
    expect(foreign.events).toEqual(unknown.events);
    expect(textsOf(foreign.events)).toEqual(['human.joined', '一', '二', '三']);
    world.reply(mia, other, '只给 w');
    await settled(200);
    for (const tab of [back, foreign]) expect(JSON.stringify(tab.events)).not.toMatch(/秘密|只给/);

    live.release(mia, 'v');
    const late = world.tab(visitor, seen.id);
    await settled();
    expect(late.events[0]).toEqual({ type: 'state', human: null });
    expect(textsOf(late.events)).toEqual(['二', '三', 'human.left']);
    expect(late.reading.ended).toBe(true);
    await console_.leave();
  });

  it('tell every console about a new lead, but not who it is', async () => {
    const { live, mia, leo, site } = world;
    const consoles = [world.console(mia), world.console(leo)];
    live.contactsChanged(site.id, 'lead');
    live.contactsChanged(site.id);
    await settled();
    for (const { events } of consoles) {
      expect(events.filter(({ type }) => type === 'contacts')).toEqual([
        { type: 'contacts', siteId: site.id, added: 'lead' },
        { type: 'contacts', siteId: site.id },
      ]);
    }
    for (const stream of consoles) await stream.leave();
  });

  it('give a console that comes back the messages it missed', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const first = world.console(mia);
    live.claim(mia, 'v');
    const seen = world.say(visitor, '一');
    await first.leave();
    world.say(visitor, '二');
    world.asked(world.visitor('w'), '问助手', '答');
    const again = world.console(mia, seen.id);
    await settled();
    expect(again.events[0]!.type).toBe('live');
    expect(textsOf(again.events)).toEqual(['二']);
    const unknown = world.console(mia, 'nope');
    await settled(2 * 60 * MINUTE);
    const stale = world.console(mia, seen.id);
    await settled();
    expect([textsOf(unknown.events), textsOf(stale.events)]).toEqual([['human.left'], []]);
    for (const stream of [again, unknown, stale]) await stream.leave();
  });

  it('tell a visitor at once that staff step in, although nobody asked for them', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const console_ = world.arrive(mia);
    world.asked(visitor, '能便宜点吗', '材料里没有写。', { answered: 0 });
    const [watching, other] = [world.tab(visitor, null, true), world.tab(world.visitor('w'))];
    await settled(MINUTE);
    // The answers of the assistant come another way.
    expect(watching.events).toEqual([{ type: 'state', human: null }]);
    expect([watching.reading.ended, other.reading.ended]).toEqual([false, true]);
    live.claim(mia, 'v');
    world.reply(mia, visitor, '可以，给你九折');
    await settled();
    expect(textsOf(watching.events)).toEqual(['human.joined', '可以，给你九折']);
    expect(watching.events).toContainEqual({
      type: 'state',
      human: expect.objectContaining({ stage: 'active', agent: '小米' }),
    });
    live.release(mia, 'v');
    await settled();
    expect(watching.reading.ended).toBe(true);
    await console_.leave();
  });

  it('do not wait for staff who are away, or with a visitor who has left', async () => {
    const { live, mia } = world;
    const [one, two] = [world.visitor('1'), world.visitor('2')];
    world.asked(one, '在吗', '在');
    const early = world.tab(one, null, true);
    await settled();
    expect(early.reading.ended).toBe(true);

    const console_ = world.arrive(mia);
    await settled(10 * MINUTE);
    world.asked(two, '在吗', '在');
    const tabs = [world.tab(one, null, true), world.tab(two, null, true)];
    await settled(6 * MINUTE);
    expect(tabs.map(({ reading }) => reading.ended)).toEqual([true, false]);
    const late = world.tab(one, null, true);
    live.setAvailable(mia, false);
    await settled();
    expect([late, tabs[1]!].map(({ reading }) => reading.ended)).toEqual([true, true]);
    await console_.leave();
  });

  it('are kept open by questions, not by asking for a person and leaving again', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const console_ = world.arrive(mia);
    world.asked(visitor, '在吗', '在');
    const watch = async () => {
      const tab = world.tab(visitor, null, true);
      await settled();
      return !tab.reading.ended;
    };
    const kept = [];
    for (let i = 0; i < 4; i++) {
      kept.push(await watch());
      await settled(5 * MINUTE);
      expect(world.request(visitor)).not.toBeNull();
      live.leave('v');
    }
    expect(kept).toEqual([true, true, true, false]);
    world.asked(visitor, '还在吗', '在');
    expect(await watch()).toBe(true);
    await console_.leave();
  });

  it('that wait for staff are shared between addresses and networks', async () => {
    const console_ = world.arrive(world.mia);
    const watch = async (count: number, ip: (i: number) => string) => {
      const tabs = Array.from({ length: count }, (_, i) => {
        const visitor = world.visitor(crypto.randomUUID(), ip(i));
        world.asked(visitor, '在吗', '在');
        return Object.assign(world.tab(visitor, null, true), { visitor });
      });
      await settled();
      return tabs.filter(({ reading }) => !reading.ended);
    };
    const office = await watch(110, () => 'office');
    expect(office).toHaveLength(100);
    expect(await watch(310, (i) => `${i}.customer`)).toHaveLength(300);
    expect(await watch(1, () => 'home')).toHaveLength(1);
    // Another tab takes no other place, and whoever leaves makes room.
    const second = world.tab(office[0]!.visitor, null, true);
    await office[1]!.leave();
    expect(await watch(2, () => 'office')).toHaveLength(1);
    expect(second.reading.ended).toBe(false);
    await console_.leave();
  });

  it('without anything to wait for end alone', async () => {
    const visitor = world.visitor('v');
    const console_ = world.arrive(world.mia);
    world.asked(visitor, '在吗', '在');
    const watching = world.tab(visitor, null, true);
    await settled();
    const other = world.tab(visitor);
    await settled();
    expect([watching, other].map(({ reading }) => reading.ended)).toEqual([false, true]);
    world.live.claim(world.mia, 'v');
    await settled();
    expect(textsOf(watching.events)).toEqual(['human.joined']);
    await console_.leave();
  });

  it('cost one look at the site per round, however many there are', async () => {
    const console_ = world.arrive(world.mia);
    for (let i = 0; i < 20; i++) {
      const visitor = world.visitor(`v${i}`);
      world.asked(visitor, '在吗', '在');
      world.tab(visitor, null, true);
    }
    await settled(SECOND);
    const looks = vi.spyOn(world.services.sites, 'get');
    await settled(5 * SECOND);
    expect(looks).toHaveBeenCalledTimes(1);
    await console_.leave();
  });

  it('are at most five per visitor; the oldest gives way', async () => {
    world.arrive(world.mia);
    const visitor = world.visitor('v');
    world.request(visitor);
    const tabs = Array.from({ length: 7 }, () => world.tab(visitor));
    await settled();
    expect(tabs.map(({ reading }) => reading.ended)).toEqual([true, true, false, false, false, false, false]);
    for (const tab of tabs) await tab.leave();
  });

  it('are at most five per member of staff; the newest is refused, so that tabs do not push each other out', async () => {
    const tabs = Array.from({ length: 5 }, () => world.console(world.mia));
    expect(() => world.live.watch(world.mia, new AbortController().signal)).toThrow(
      expect.objectContaining({ status: 429, code: 'rate_limited' }),
    );
    await tabs[0]!.leave();
    const next = world.console(world.mia);
    await settled();
    expect([...tabs.slice(1), next].map(({ reading }) => reading.ended)).toEqual(Array(5).fill(false));
    for (const tab of [...tabs, next]) await tab.leave();
  });

  it('do not grow for a reader who does not read', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    world.console(mia);
    live.claim(mia, 'v');
    const leaving = new AbortController();
    const slow = live
      .events(visitor, { after: null, watch: false, ipHash: 'v' }, leaving.signal)
      [Symbol.asyncIterator]();
    await slow.next();
    for (let i = 0; i < 400; i++) world.reply(mia, visitor, `${i}`);
    let left = 0;
    while (!(await slow.next()).done) left++;
    expect(left).toBeLessThanOrEqual(210);
    leaving.abort();
  });

  it('end when the server stops, also those that are opened afterwards', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const console_ = world.console(mia);
    live.claim(mia, 'v');
    const tab = world.tab(visitor);
    await live.close();
    const late = world.console(mia);
    await settled();
    expect([console_, tab, late].map(({ reading }) => reading.ended)).toEqual([true, true, true]);
    expect(live.state('v')).not.toBeNull();
  });

  it('tell consoles about a flood of messages in few updates', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const console_ = world.console(mia);
    live.claim(mia, 'v');
    await settled(200);
    const before = console_.events.filter(({ type }) => type === 'live').length;
    for (let i = 0; i < 100; i++) world.say(visitor, `${i}`);
    await settled(200);
    expect(console_.events.filter(({ type }) => type === 'live').length - before).toBe(1);
    expect(lastList(console_.events).conversations[0]).toMatchObject({ unanswered: 100, lastText: '99' });
    await console_.leave();
  });
});

describe('what stays', () => {
  it('shows staff everything while they talk and masks it afterwards', async () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    const console_ = world.console(mia);
    live.claim(mia, 'v');
    world.say(visitor, '手机 13812345678，邮箱 a@b.cn');
    world.reply(mia, visitor, '好的，打 010-88886666 找我们');
    await settled(200);
    expect(textsOf(console_.events)).toContain('手机 13812345678，邮箱 a@b.cn');
    live.leave('v');
    const texts = world.rows(visitor).map((row) => row.text);
    expect(texts).toContain('手机 [phone]，邮箱 [email]');
    // The number the visitor was told is still there when they come back.
    expect(texts).toContain('好的，打 010-88886666 找我们');
    world.sites.update(world.site.id, { settings: { privacy: { redactPii: false } } });
    live.claim(mia, 'v');
    world.say(visitor, '13812345678');
    live.leave('v');
    expect(world.rows(visitor).map((row) => row.text)).toContain('13812345678');
    await console_.leave();
  });

  it('is offered for learning when a question has one clear answer that concerns everyone', () => {
    const { live, mia } = world;
    const visitor = world.visitor('v');
    world.console(mia);
    world.asked(visitor, '支持货到付款吗', '没找到', { answered: 0 });
    live.claim(mia, 'v');
    world.reply(mia, visitor, '您好');
    world.reply(mia, visitor, '支持，满 100 元可以货到付款');
    world.say(visitor, '好的谢谢');
    const pairs = [
      ['周末发货吗', '周末照常发货，当天 16 点前下单当天发'],
      ['我的订单到哪了', '已经到杭州了，明天送达'],
      ['单号 SF1234567890 能改地址吗', '可以，已经改好了'],
      ['能便宜点吗亲爱的客服', '您想买哪一款呢？'],
      ['可以开专用发票吗', '好的'],
      ['加我微信 13812345678 聊聊合作', '合作请发邮件给商务部门'],
    ] as const;
    for (const [question, answer] of pairs) {
      world.say(visitor, question);
      world.reply(mia, visitor, '稍等');
      world.reply(mia, visitor, answer);
    }
    world.say(visitor, '尺码偏大吗');
    world.say(visitor, '羽绒服掉毛吗');
    world.reply(mia, visitor, '偏大半码，不掉毛');
    live.release(mia, 'v');
    expect(world.lessons).toEqual([
      { question: '支持货到付款吗', answer: '支持，满 100 元可以货到付款', pageUrl: null },
      {
        question: '周末发货吗',
        answer: '周末照常发货，当天 16 点前下单当天发',
        pageUrl: 'https://shop.example.com/refund',
      },
    ]);
    // The next conversation does not teach the same again.
    live.claim(mia, 'v');
    live.release(mia, 'v');
    expect(world.lessons).toHaveLength(2);
  });
});
