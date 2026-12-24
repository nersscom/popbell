import { vi } from 'vitest';
import type { Chat, Live, Prep, StaffUser, VisitorSession } from '../../../src/server/contracts.ts';
import { createLive } from '../../../src/server/live/index.ts';
import type { AdminLiveEvent, ChatMessage, LiveEvent } from '../../../src/shared/api.ts';
import { testServices } from '../core/helpers.ts';

export const PAGE = { url: 'https://shop.example.com/refund', title: '退货' };

/** Collects what one stream delivers until it ends or is left. */
export function follow<T>(open: (signal: AbortSignal) => AsyncIterable<T>) {
  const leaving = new AbortController();
  const events: T[] = [];
  const reading = { ended: false };
  const done = (async () => {
    for await (const event of open(leaving.signal)) events.push(event);
    reading.ended = true;
  })();
  return {
    events,
    reading,
    async leave() {
      leaving.abort();
      await done;
    },
  };
}

/** Live support with a real database, two members of staff and an owner. No HTTP. */
export function createLiveWorld() {
  const base = testServices();
  const { db, services } = base;
  base.sites.create({ name: '示例商店', baseUrl: 'https://shop.example.com' });
  const site = () => services.sites.list()[0]!;
  const lessons: Parameters<Prep['learn']>[1][] = [];
  const stopped: string[] = [];
  const addresses = new Map<string, string>();
  const deps = {
    ...services,
    chat: { stop: (_: VisitorSession, id: string) => void stopped.push(id) } as Partial<Chat> as Chat,
    prep: { learn: (_: string, lesson: never) => void lessons.push(lesson) } as Partial<Prep> as Prep,
  };
  const staff = (id: string, name: string, role: StaffUser['role'] = 'agent'): StaffUser => {
    db.prepare('INSERT INTO users (id, login, name, role, created_at) VALUES (?, ?, ?, ?, 0)').run(
      id,
      `${id}-login`,
      name,
      role,
    );
    return { id, login: `${id}-login`, name, role };
  };
  const world = {
    ...base,
    get site() {
      return site();
    },
    lessons,
    stopped,
    mia: staff('mia', '小米'),
    leo: staff('leo', ''),
    boss: staff('boss', '老板', 'owner'),
    live: createLive(deps) as Live,
    /** The same database in a new process. */
    async restart() {
      await world.live.close();
      world.live = createLive(deps);
    },
    visitor(id: string, ip = id): VisitorSession {
      db.prepare(
        "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, ?, 'zh', ?, ?)",
      ).run(id, site().id, ip, Date.now(), Date.now());
      addresses.set(id, ip);
      return { id, siteId: site().id };
    },
    console: (user: StaffUser, after?: string) =>
      follow<AdminLiveEvent>((signal) => world.live.watch(user, signal, after)),
    tab: (session: VisitorSession, after: string | null = null, watch = false) =>
      follow<LiveEvent>((signal) =>
        world.live.events(session, { after, watch, ipHash: addresses.get(session.id)! }, signal),
      ),
    /** From now on this visitor comes from somewhere else. */
    move: (session: VisitorSession, ip: string) => void addresses.set(session.id, ip),
    /** Opens a console and takes conversations. */
    arrive(user: StaffUser) {
      const stream = world.console(user);
      world.live.setAvailable(user, true);
      return stream;
    },
    request: (session: VisitorSession) =>
      world.live.request(site(), session, PAGE, addresses.get(session.id)!),
    say: (session: VisitorSession, text: string, clientId: string = crypto.randomUUID()) =>
      world.live.say({ site: site(), session, text, clientId, page: PAGE }),
    reply: (user: StaffUser, session: VisitorSession, text: string, clientId: string = crypto.randomUUID()) =>
      world.live.reply(user, session.id, { text, clientId }),
    /** A finished exchange with the assistant. */
    asked(session: VisitorSession, question: string, answer: string, over: { answered?: 0 | 1 } = {}) {
      const id = crypto.randomUUID();
      const insert = db.prepare(
        `INSERT INTO messages (id, session_id, site_id, reply_to, role, text, status, mode, answered, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'done', ?, ?, ?)`,
      );
      insert.run(`q-${id}`, session.id, session.siteId, null, 'user', question, null, null, Date.now());
      const { answered = 1 } = over;
      insert.run(
        `a-${id}`,
        session.id,
        session.siteId,
        `q-${id}`,
        'assistant',
        answer,
        'llm',
        answered,
        Date.now(),
      );
    },
    rows: (session: VisitorSession) =>
      db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY rowid').all(session.id) as Record<
        string,
        unknown
      >[],
    notices: (session: VisitorSession) =>
      world
        .rows(session)
        .filter((row) => row.mode === 'notice')
        .map((row) => row.text),
  };
  return world;
}

export const fakeTime = () =>
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });

export const textsOf = (events: (LiveEvent | AdminLiveEvent)[]) =>
  events.flatMap((event) => (event.type === 'message' ? [(event.message as ChatMessage).text] : []));
