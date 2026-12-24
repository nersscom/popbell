import type {
  AdminLive,
  AdminLiveEvent,
  ChatMessage,
  HumanState,
  LiveEvent,
  NoticeCode,
} from '../../shared/api.ts';
import { PHRASES } from '../chat/phrases.ts';
import { createWebhook } from '../chat/webhook.ts';
import { HttpError, type Live, type Services, type Site, type StaffUser } from '../contracts.ts';
import { tx } from '../db/index.ts';
import { SlidingWindow } from '../security/limiter.ts';
import { lessonsOf } from './learn.ts';
import {
  addMessage,
  findTalk,
  firstQuestion,
  isFirst,
  listLive,
  messagesAfter,
  missedByStaff,
  type NewMessage,
  openTalks,
  positionOf,
  queueOf,
  redactVisitor,
  runningAnswer,
  sentBefore,
  setAddress,
  setStage,
  type Talk,
  type Watched,
  watchedTalks,
} from './store.ts';
import { replay, Streams } from './streams.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const CHECK_EVERY_MS = 5 * SECOND;
/** Changes of the list are told together, so that a flood of messages costs ten updates a second and not more. */
const TELL_AFTER_MS = 100;

/** Nobody takes the conversation. */
const CLAIM_WITHIN_MS = 3 * MINUTE;
/** Nobody writes. */
const SILENCE_MS = 30 * MINUTE;
/** A console that is reloaded or changes networks comes back within this time. */
const RELOAD_MS = 30 * SECOND;
/** After this time the person is gone for a conversation they have. */
const GONE_MS = 2 * MINUTE;
/** Older conversations have nobody in front of them any more. */
const RECENT_MS = 24 * 60 * MINUTE;
/** Staff who step in without being asked mostly do so while the visitor is still reading. */
const WATCH_MS = 15 * MINUTE;
/** An owner who claims a conversation this soon after someone else pressed the same button at the same time. */
const SAME_MOMENT_MS = 10 * SECOND;
const TYPING_EVERY_MS = 2 * SECOND;

/** How many places there are, and how many of them one address or a whole IPv6 /48 may take. See the guard. */
interface Places {
  total: number;
  perAddress: number;
  perNetwork: number;
}
/** For each site. */
const WAITING: Places = { total: 50, perAddress: 3, perNetwork: 15 };
/**
 * Visitors beyond it see a person who steps in only when they ask or open the next page. A share is generous, because
 * a large office or a mobile network can be behind one address.
 */
const WATCHING: Places = { total: 1000, perAddress: 100, perNetwork: 300 };
const STREAMS_PER_KEY = 5;
const MAX_LISTED = 200;
const MAX_CHECKED = 1000;
const MAX_REPLAYED = 100;
const REPLAY_WITHIN_MS = 60 * MINUTE;

const AVAILABLE_KEY = 'live.available';

type LiveDeps = Pick<Services, 'db' | 'log' | 'config' | 'sites' | 'usage' | 'chat' | 'prep'>;

const conflict = (message: string) => new HttpError(409, 'conflict', message);
const ended = () => conflict('This conversation is not with a person');

/** Conversations between visitors and staff. What must survive a restart is in the database: see sessions.human. */
export function createLive({ db, log, config, sites, usage, chat, prep }: LiveDeps): Live {
  const webhook = createWebhook({ config, log });
  const startedAt = Date.now();
  /** Since when a person has no open console. Everyone gets the time to come back after a restart. */
  const lastSeen = new Map<string, number>();
  const available = loadAvailable();
  /** The address of each visitor whose stream stays open while the assistant answers. */
  const watching = new Map<string, string>();
  const visitors = new Streams<LiveEvent>(STREAMS_PER_KEY, 'replace', (id) => watching.delete(id));
  const consoles = new Streams<AdminLiveEvent>(STREAMS_PER_KEY, 'refuse', (userId) =>
    lastSeen.set(userId, Date.now()),
  );
  const typed = new SlidingWindow(TYPING_EVERY_MS, 5_000);
  /** The place in the queue that each waiting visitor was told. */
  let positions = new Map<string, number>();
  let staffTold = '[]';
  let telling: NodeJS.Timeout | undefined;
  let closing = false;
  /** Runs only while there is something to check. */
  let checking: NodeJS.Timeout | undefined;
  if (openTalks(db, 1).length > 0) checking = setInterval(check, CHECK_EVERY_MS);

  // ------------------------------------------------------------- who is there

  function loadAvailable(): Set<string> {
    const rows = db
      .prepare(
        `SELECT u.id FROM kv, json_each(kv.value) one JOIN users u ON u.id = one.value
         WHERE kv.key = ? AND u.disabled = 0`,
      )
      .all(AVAILABLE_KEY) as { id: string }[];
    return new Set(rows.map((row) => row.id));
  }

  const works = db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0');
  /** An account that is removed or switched off is gone at once, although its console may be open a little longer. */
  const isThere = (userId: string, within: number) =>
    (consoles.has(userId) || Date.now() - (lastSeen.get(userId) ?? startedAt) < within) &&
    works.get(userId) !== undefined;

  const staffIds = () => [...available].filter((id) => isThere(id, RELOAD_MS));

  function online(site: Site): boolean {
    const { enabled, live } = site.settings.behavior.handoff;
    return enabled && live && staffIds().length > 0;
  }

  /** The same for one round of checks, which asks once for each site and not for each visitor. */
  function onlineSites(): (siteId: string) => boolean {
    const known = new Map<string, boolean>();
    return (siteId) => {
      let isOnline = known.get(siteId);
      if (isOnline === undefined) {
        const site = sites.get(siteId);
        isOnline = !!site && online(site);
        known.set(siteId, isOnline);
      }
      return isOnline;
    };
  }

  function staffList(): AdminLive['staff'] {
    return db
      .prepare(
        `SELECT id, coalesce(nullif(name, ''), login) AS name FROM users
         WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name`,
      )
      .all(JSON.stringify(staffIds())) as unknown as AdminLive['staff'];
  }

  // ------------------------------------------------------------- telling everyone

  /** Visitors never learn a login name. */
  const nameOf = ({ userName, lang }: Talk) => userName || PHRASES[lang].staff;

  function stateOf(talk: Talk | null): HumanState | null {
    if (!talk?.stage) return null;
    const { stage, since } = talk;
    return stage === 'waiting'
      ? { stage, since, position: positionOf(db, talk.id) }
      : { stage, since, agent: nameOf(talk) };
  }

  const everyoneSees = () => ({ staff: staffList(), conversations: listLive(db, MAX_LISTED) });
  const overviewFor = (userId: string, shared = everyoneSees()): AdminLive => ({
    available: available.has(userId),
    ...shared,
  });

  /** The list, the staff or the queue may have changed. */
  function changed(): void {
    if (closing) return;
    telling ??= setTimeout(tell, TELL_AFTER_MS);
    checking ??= setInterval(check, CHECK_EVERY_MS);
  }

  function tell(): void {
    telling = undefined;
    guarded('Announcing live conversations failed', () => {
      const shared = everyoneSees();
      staffTold = JSON.stringify(shared.staff);
      for (const userId of consoles.keys) {
        consoles.send(userId, { type: 'live', live: overviewFor(userId, shared) });
      }
      const waiting = openTalks(db, MAX_CHECKED).filter(({ stage }) => stage === 'waiting');
      const before = positions;
      positions = new Map(waiting.map(({ id }, i) => [id, i + 1]));
      for (const [i, { id, since }] of waiting.entries()) {
        if (before.get(id) === i + 1) continue;
        visitors.send(id, { type: 'state', human: { stage: 'waiting', since, position: i + 1 } });
      }
    });
  }

  /** Timers must not take the server down. */
  function guarded(what: string, work: () => void): void {
    try {
      work();
    } catch (err) {
      log.error(what, { error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
    }
  }

  /** Shows a stored message to everyone who follows the conversation. */
  function show(message: ChatMessage, conversationId: string): void {
    visitors.send(conversationId, { type: 'message', message });
    consoles.sendAll({ type: 'message', conversationId, message });
    changed();
  }

  function post(talk: Talk, input: NewMessage): ChatMessage {
    const message = tx(db, () => addMessage(db, talk, input));
    show(message, talk.id);
    return message;
  }

  /** Moves a conversation on, and says so in it. Both or neither: the disk may be full. */
  function move(
    talk: Talk,
    change: () => void,
    code: NoticeCode,
    more: Pick<NewMessage, 'author' | 'page'> = {},
  ): void {
    const notice = tx(db, () => {
      change();
      return addMessage(db, talk, { role: 'assistant', mode: 'notice', text: code, ...more });
    });
    show(notice, talk.id);
  }

  // ------------------------------------------------------------- beginning and end

  /** Back to the assistant. */
  function finish(talk: Talk, code: 'human.left' | 'human.missed'): void {
    const site = sites.get(talk.siteId);
    const lessons = talk.stage === 'active' ? lessonsOf(db, talk.id) : [];
    const end = () => {
      setStage(db, talk.id, null);
      if (site?.settings.privacy.redactPii !== false) redactVisitor(db, talk.id);
    };
    move(talk, end, code, talk.stage === 'active' ? { author: nameOf(talk) } : {});
    visitors.send(talk.id, { type: 'state', human: null });
    visitors.end(talk.id);
    for (const lesson of lessons) {
      guarded('Learning from a conversation failed', () => prep.learn(talk.siteId, lesson));
    }
  }

  /** Ends what nobody takes part in any more. */
  function check(): void {
    guarded('Checking live conversations failed', () => {
      const now = Date.now();
      const isOnline = onlineSites();
      const talks = openTalks(db, MAX_CHECKED);
      for (const talk of talks) {
        if (talk.stage === 'waiting') {
          if (now - talk.since >= CLAIM_WITHIN_MS || !isOnline(talk.siteId)) finish(talk, 'human.missed');
        } else {
          const isGone = talk.userId === null || !isThere(talk.userId, GONE_MS);
          if (isGone || now - Math.max(talk.since, talk.lastActiveAt) >= SILENCE_MS)
            finish(talk, 'human.left');
        }
      }
      const ids = visitors.keys;
      const watched = watchedTalks(db, ids);
      for (const id of ids) {
        const talk = watched.get(id);
        if (!talk?.stage && !mayBeJoined(talk, isOnline)) endStreams(id);
      }
      if (JSON.stringify(staffList()) !== staffTold) changed();
      else if (talks.length + visitors.keys.length + consoles.keys.length === 0) {
        clearInterval(checking);
        checking = undefined;
      }
    });
  }

  function endStreams(sessionId: string): void {
    visitors.send(sessionId, { type: 'state', human: null });
    visitors.end(sessionId);
  }

  /** The assistant answers, but someone from staff is there and may step in. */
  function mayBeJoined(talk: Watched | undefined, isOnline = onlineSites()): boolean {
    // Only what the visitor writes counts. Asking for a person and leaving again must not keep a place for ever.
    return !!talk?.wroteAt && Date.now() - talk.wroteAt < WATCH_MS && isOnline(talk.siteId);
  }

  /** `taken`: the address of everyone who has a place. */
  function isFull(taken: string[], own: string, { total, perAddress, perNetwork }: Places): boolean {
    const network = own.split('.')[1];
    return (
      taken.length >= total ||
      taken.filter((hash) => hash === own).length >= perAddress ||
      (!!network && taken.filter((hash) => hash.split('.')[1] === network).length >= perNetwork)
    );
  }

  const mayWatch = (id: string, ipHash: string) =>
    (watching.has(id) || !isFull([...watching.values()], ipHash, WATCHING)) &&
    mayBeJoined(watchedTalks(db, [id]).get(id));

  function talkFor(id: string): Talk {
    const talk = findTalk(db, id);
    if (!talk) throw new HttpError(404, 'not_found', 'This conversation does not exist');
    return talk;
  }

  /** The conversation, if this person has it. */
  function ownTalk(user: StaffUser, id: string): Talk {
    const talk = talkFor(id);
    if (talk.stage !== 'active') throw ended();
    if (talk.userId !== user.id) throw conflict('Someone else has this conversation');
    return talk;
  }

  function isTooSoon(key: string): boolean {
    if (typed.retryAfter(key, 1) > 0) return true;
    typed.hit(key);
    return false;
  }

  return {
    online,
    state: (sessionId) => stateOf(findTalk(db, sessionId)),

    // ----------------------------------------------------------- the visitor's side

    request(site, session, page, ipHash) {
      const talk = findTalk(db, session.id);
      if (!talk || talk.stage) return stateOf(talk);
      if (closing || !online(site) || isFull(queueOf(db, site.id), ipHash, WAITING)) return null;
      const wait = () => {
        setAddress(db, session.id, ipHash);
        setStage(db, session.id, 'waiting');
      };
      move(talk, wait, 'human.waiting', { page });
      if (isFirst(db, session.id, 'human.waiting')) {
        webhook.humanWaiting(site, {
          conversationId: session.id,
          question: firstQuestion(db, session.id),
          pageUrl: page.url || null,
          lang: talk.lang,
        });
      }
      return stateOf(findTalk(db, session.id));
    },

    leave(sessionId) {
      const talk = findTalk(db, sessionId);
      if (talk?.stage) finish(talk, 'human.left');
      else {
        // The conversation may have been deleted while tabs and consoles still show it.
        endStreams(sessionId);
        if (!talk) changed();
      }
    },

    say({ session, text, clientId, page }) {
      const earlier = sentBefore(db, session.id, clientId);
      if (earlier) return earlier;
      const talk = findTalk(db, session.id);
      if (!talk?.stage) throw ended();
      return post(talk, { role: 'user', mode: 'human', text, clientId, page });
    },

    typing(sessionId) {
      if (!findTalk(db, sessionId)?.stage || isTooSoon(sessionId)) return;
      consoles.sendAll({ type: 'typing', conversationId: sessionId });
    },

    contactsChanged(siteId, added) {
      consoles.sendAll({ type: 'contacts', siteId, ...(added && { added }) });
    },

    events(session, { after, watch, ipHash }, signal) {
      const human = stateOf(findTalk(db, session.id));
      const opening = (): LiveEvent[] => [
        { type: 'state', human },
        ...messagesAfter(db, session.id, after, MAX_REPLAYED).map(
          (message): LiveEvent => ({ type: 'message', message }),
        ),
      ];
      // Nothing more will come: what a late tab missed, and then the end. Other tabs keep their streams.
      if (!human && !(watch && mayWatch(session.id, ipHash))) return replay(opening());
      const events = visitors.subscribe(session.id, opening, signal);
      if (!human && visitors.has(session.id)) watching.set(session.id, ipHash);
      checking ??= setInterval(check, CHECK_EVERY_MS);
      return events;
    },

    // ----------------------------------------------------------- the console's side

    overview: (user) => overviewFor(user.id),

    watch(user, signal, after) {
      const events = consoles.subscribe(
        user.id,
        () => [
          { type: 'live', live: overviewFor(user.id) },
          ...(after ? missedByStaff(db, after, Date.now() - REPLAY_WITHIN_MS, MAX_REPLAYED) : []).map(
            (missed): AdminLiveEvent => ({ type: 'message', ...missed }),
          ),
        ],
        signal,
      );
      changed();
      return events;
    },

    setAvailable(user, on) {
      if (on) available.add(user.id);
      else available.delete(user.id);
      db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(
        AVAILABLE_KEY,
        JSON.stringify([...available]),
      );
      // Whoever waits learns at once that the last person has left.
      if (!on) check();
      changed();
      return overviewFor(user.id);
    },

    claim(user, conversationId) {
      const talk = talkFor(conversationId);
      const { behavior } = sites.get(talk.siteId)!.settings;
      const now = Date.now();
      if (talk.stage === 'active' && talk.userId !== null) {
        if (talk.userId === user.id) return;
        // Two people who press the button at once are not one who takes over from the other.
        if (user.role !== 'owner' || now - talk.since < SAME_MOMENT_MS) {
          throw conflict('Someone else has this conversation');
        }
      } else if (!talk.stage) {
        if (!behavior.handoff.enabled || !behavior.handoff.live) {
          throw conflict('Conversations with staff are switched off for this site');
        }
        if (now - talk.lastActiveAt > RECENT_MS) throw conflict('This visitor left long ago');
      }
      const answer = runningAnswer(db, talk.id);
      if (answer) chat.stop({ id: talk.id, siteId: talk.siteId }, answer);
      const join = () => setStage(db, talk.id, 'active', user.id);
      move(talk, join, 'human.joined', { author: nameOf({ ...talk, userName: user.name }) });
      if (talk.stage !== 'active') usage.add(talk.siteId, { human: 1 });
      visitors.send(talk.id, { type: 'state', human: stateOf(talkFor(talk.id)) });
    },

    reply(user, conversationId, { text, clientId }) {
      // Visitors choose their clientIds themselves and cannot use a colon.
      const key = `staff:${clientId}`;
      const earlier = sentBefore(db, conversationId, key);
      if (earlier) return earlier;
      const talk = ownTalk(user, conversationId);
      return post(talk, { role: 'assistant', mode: 'human', text, author: nameOf(talk), clientId: key });
    },

    staffTyping(user, conversationId) {
      const talk = findTalk(db, conversationId);
      if (talk?.stage !== 'active' || talk.userId !== user.id || isTooSoon(`staff ${talk.id}`)) return;
      visitors.send(talk.id, { type: 'typing' });
    },

    release(user, conversationId) {
      const talk = talkFor(conversationId);
      // The visitor may have left a moment earlier.
      if (talk.stage) finish(ownTalk(user, conversationId), 'human.left');
    },

    async close() {
      closing = true;
      clearInterval(checking);
      clearTimeout(telling);
      visitors.close();
      consoles.close();
    },
  };
}
