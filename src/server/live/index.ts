import type {
  AdminLive,
  AdminLiveEvent,
  ChatMessage,
  HumanState,
  LiveEvent,
  NoticeCode,
} from '../../shared/api.ts';
import { PHRASES } from '../chat/phrases.ts';
import { ownMessage } from '../chat/store.ts';
import { createWebhook, TRANSLATION_MS } from '../chat/webhook.ts';
import { HttpError, type Live, type Services, type Site, type StaffUser } from '../contracts.ts';
import { tx } from '../db/index.ts';
import {
  awaitPeople,
  messagesFor,
  type PeopleHost,
  peopleOf,
  type StaffText,
  translationsOf,
  within,
} from '../extension/people.ts';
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
const STREAMS_EACH = 5;
const MAX_LISTED = 200;
const MAX_CHECKED = 1000;
const MAX_REPLAYED = 100;
const REPLAY_WITHIN_MS = 60 * MINUTE;

const AVAILABLE_KEY = 'live.available';

type LiveDeps = Pick<Services, 'db' | 'log' | 'config' | 'sites' | 'usage' | 'chat' | 'prep'> & {
  /** Asked at the moment of use: an add-on is loaded after this part. */
  addOn?: () => Services['extension'];
};

const conflict = (message: string) => new HttpError(409, 'conflict', message);
const ended = () => conflict('This conversation is not with a person');
/** What an add-on adds to a message. */
type Translated = Pick<ChatMessage, 'lang' | 'translation'>;

/** Conversations between visitors and staff. What must survive a restart is in the database: see sessions.human. */
export function createLive(deps: LiveDeps): Live {
  const { db, log, config, sites, usage, chat, prep, addOn } = deps;
  const services: PeopleHost & Pick<Services, 'config' | 'db' | 'sites'> = {
    ...{ config, db, log, sites },
    get extension() {
      return addOn?.() ?? null;
    },
  };
  const webhook = createWebhook(services);
  const startedAt = Date.now();
  /** Since when a person has no open console. Everyone gets the time to come back after a restart. */
  const lastSeen = new Map<string, number>();
  const available = loadAvailable();
  /** The address of each visitor whose stream stays open while the assistant answers. */
  const watching = new Map<string, string>();
  const visitors = new Streams<LiveEvent>(STREAMS_EACH, 'replace', (id) => watching.delete(id));
  const consoles = new Streams<AdminLiveEvent>(STREAMS_EACH, 'refuse', (userId) =>
    lastSeen.set(userId, Date.now()),
  );
  const typed = new SlidingWindow(TYPING_EVERY_MS, 5_000);
  /** The reply that is being translated or waits for its turn, for each conversation. */
  const writing = new Map<string, Promise<unknown>>();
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

  function conversations(): AdminLive['conversations'] {
    const rows = listLive(db, MAX_LISTED);
    const translated = translationsOf(
      services,
      rows.map(({ lastId }) => lastId),
    );
    return rows.map(({ lastId, ...conversation }) => {
      const translation = lastId === null ? undefined : translated.get(lastId)?.translation;
      return { ...conversation, ...(translation && { translation }) };
    });
  }
  const everyoneSees = () => ({ staff: staffList(), conversations: conversations() });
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

  /** Stored messages as this reader gets them. */
  function read(siteId: string, messages: ChatMessage[], reader: 'team' | 'visitor'): ChatMessage[] {
    const site = sites.get(siteId);
    return site ? messagesFor(services, site, messages, reader) : messages;
  }

  /** Shows a stored message to everyone who follows the conversation. */
  function show(message: ChatMessage, { id, siteId }: Talk): void {
    for (const seen of read(siteId, [message], 'visitor'))
      visitors.send(id, { type: 'message', message: seen });
    for (const seen of read(siteId, [message], 'team')) {
      consoles.sendAll({ type: 'message', conversationId: id, message: seen });
    }
    changed();
  }

  function post(talk: Talk, input: NewMessage, translated: Translated | null = null): ChatMessage {
    const message = tx(db, () => {
      const stored = addMessage(db, talk, input);
      const site = translated && sites.get(talk.siteId);
      if (site && !peopleOf(services)?.staffWrote?.(site, talk.id, { ...stored, ...translated })) {
        throw new Error('The translation was not stored');
      }
      return stored;
    });
    show(message, talk);
    return message;
  }

  /** The message is on the screens of staff already. Its translation follows when there is one. */
  function translateLater(site: Site, talk: Talk, message: ChatMessage): void {
    const translating = awaitPeople(services, (people) => people.visitorWrote?.(site, talk.id, message));
    void translating?.then((translated) => {
      if (!translated || closing) return;
      guarded('Showing a translation failed', () => {
        // As it is now: the conversation may be over and masked, or deleted.
        const now = ownMessage(db, talk.id, message.id);
        if (!now) return;
        for (const seen of read(site.id, [now], 'team')) {
          consoles.sendAll({ type: 'changed', conversationId: talk.id, message: seen });
        }
        changed();
      });
    });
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
    show(notice, talk);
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

  /** Visitors choose their clientIds themselves and cannot use a colon. */
  const staffKey = (clientId: string) => `staff:${clientId}`;

  function reply(
    user: StaffUser,
    conversationId: string,
    { text, clientId }: { text: string; clientId: string },
    translated: Translated | null = null,
  ): ChatMessage {
    const earlier = sentBefore(db, conversationId, staffKey(clientId));
    if (earlier) return earlier;
    const talk = ownTalk(user, conversationId);
    const author = nameOf(talk);
    return post(
      talk,
      { role: 'assistant', mode: 'human', text, author, clientId: staffKey(clientId) },
      translated,
    );
  }

  /**
   * Without an add-on. When staff has agreed to a translation before it went away, sending the original instead has to be their
   * decision.
   */
  function replyAsWritten(user: StaffUser, id: string, input: Parameters<Live['write']>[2]): ChatMessage {
    const { text, confirmed, clientId } = input;
    if (confirmed !== null && confirmed !== text && !sentBefore(db, id, staffKey(clientId))) {
      throw new HttpError(409, 'conflict', 'This message can only be sent as it was written', {
        reply: { state: 'failed', faults: ['unavailable'] },
      });
    }
    return reply(user, id, input);
  }

  /** Sends a reply with its translation, or throws when a person has to decide first. */
  async function replyTranslated(
    user: StaffUser,
    id: string,
    input: Parameters<Live['write']>[2],
  ): Promise<ChatMessage> {
    const { text, confirmed, mayStill = () => true } = input;
    // Nothing is translated for a message that is sent already or cannot be sent.
    if (sentBefore(db, id, staffKey(input.clientId))) return reply(user, id, input);
    const site = sites.get(ownTalk(user, id).siteId);
    const people = peopleOf(services);
    if (!site || !people?.staffWrites) return replyAsWritten(user, id, input);
    const isAsItIs = confirmed === text;
    const failed = (err: unknown): StaffText | null => {
      log.error('Translating a reply failed', { error: String(err) });
      return isAsItIs ? null : { state: 'failed', faults: [] };
    };
    const check = (found: Exclude<StaffText, { state: 'send' }>) =>
      new HttpError(409, 'conflict', 'Look at the translation of this message first', { reply: found });
    let found: StaffText | null;
    try {
      found = await people.staffWrites(site, id, text, { confirmed });
    } catch (err) {
      found = failed(err);
    }
    if (!mayStill()) throw new HttpError(401, 'unauthorized', 'Sign in first');
    if (found && found.state !== 'send' && !isAsItIs) throw check(found);
    const translated = found?.state === 'send' ? found.message : null;
    try {
      return reply(user, id, input, translated);
    } catch (err) {
      if (err instanceof HttpError || !translated) throw err;
      const unsent = failed(err);
      if (unsent && unsent.state !== 'send') throw check(unsent);
      return reply(user, id, input);
    }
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
        const first = firstQuestion(db, session.id);
        const tell = (translated: ChatMessage | null) =>
          webhook.humanWaiting(site, {
            conversationId: session.id,
            question: first?.text ?? '',
            translation: translated?.translation,
            pageUrl: page.url || null,
            lang: talk.lang,
          });
        const translating =
          first && awaitPeople(services, (people) => people.visitorWrote?.(site, session.id, first));
        if (translating) void within(TRANSLATION_MS, translating).then(tell);
        else tell(null);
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

    say({ site, session, text, clientId, page }) {
      const earlier = sentBefore(db, session.id, clientId);
      if (earlier) return earlier;
      const talk = findTalk(db, session.id);
      if (!talk?.stage) throw ended();
      const message = post(talk, { role: 'user', mode: 'human', text, clientId, page });
      translateLater(site, talk, message);
      return message;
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
        ...read(session.siteId, messagesAfter(db, session.id, after, MAX_REPLAYED), 'visitor').map(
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

    watch(user, signal, after, keyId) {
      const events = consoles.subscribe(
        user.id,
        () => [
          { type: 'live', live: overviewFor(user.id) },
          ...(after ? missedByStaff(db, after, Date.now() - REPLAY_WITHIN_MS, MAX_REPLAYED) : []).map(
            ({ conversationId, siteId, message }): AdminLiveEvent => ({
              type: 'message',
              conversationId,
              message: read(siteId, [message], 'team')[0]!,
            }),
          ),
        ],
        signal,
        keyId,
      );
      changed();
      return events;
    },

    seen(user) {
      const wasThere = isThere(user.id, RELOAD_MS);
      lastSeen.set(user.id, Date.now());
      if (!wasThere) changed();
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

    reply: (user, conversationId, input) => reply(user, conversationId, input),

    async write(user, id, input) {
      const forTeam = (message: ChatMessage) => read(talkFor(id).siteId, [message], 'team')[0]!;
      if (!peopleOf(services)?.staffWrites) return forTeam(replyAsWritten(user, id, input));
      const before = writing.get(id);
      // A reply that takes long to translate must not be overtaken by the next one.
      const work = (before ?? Promise.resolve()).then(
        () => replyTranslated(user, id, input),
        () => replyTranslated(user, id, input),
      );
      writing.set(id, work);
      try {
        return forTeam(await work);
      } finally {
        if (writing.get(id) === work) writing.delete(id);
      }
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
