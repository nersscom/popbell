import { computed, effect, signal } from '@preact/signals';
import type {
  AdminLive,
  AdminLiveEvent,
  AdminSite,
  ChatMessage,
  LiveConversation,
} from '../../shared/api.ts';
import { describeError, pageName, t } from '../i18n/index.ts';
import { askPermission, chime, notify, withdraw } from './alerts.ts';
import { api, RequestError } from './api.ts';
import { API } from './base.ts';
import { inBrief } from './extension.ts';
import { navigate, route, sitePath } from './router.ts';
import { callout, currentSite, lang, me, refreshSites, sites, toast, toasts } from './store.ts';
import { amend, forgetTalks, receive, showTyping } from './talk.ts';

/** What the server said last. Null until it has said something. */
export const live = signal<AdminLive | null>(null);
/** "lost": nothing arrives, so visitors cannot reach this person at the moment. */
export const link = signal<'connecting' | 'open' | 'lost'>('connecting');
/** Goes up each time the connection comes back: what was said in between has to be fetched. */
export const resumed = signal(0);
/** Goes up when leads or messages have changed: a visitor left one, or somebody dealt with one. */
export const inboxChanges = signal(0);
/** The conversation on screen. */
export const viewing = signal<string | null>(null);
/** How many of the unanswered messages of a conversation this person has read. */
const seen = signal<ReadonlyMap<string, number>>(new Map());

export const isMine = (c: LiveConversation) =>
  c.stage === 'active' && c.agentId !== null && c.agentId === me.value?.user?.id;

export const groups = computed(() => {
  const siteId = currentSite.value?.id;
  // The trial console has the same shop in two languages.
  const all = (live.value?.conversations ?? []).filter((c) => !me.value?.trial || c.siteId === siteId);
  return {
    waiting: all.filter((c) => c.stage === 'waiting'),
    mine: all.filter(isMine).sort((a, b) => b.lastAt - a.lastAt),
    others: all.filter((c) => c.stage === 'active' && !isMine(c)),
  };
});

export const unread = (c: LiveConversation) => Math.max(0, c.unanswered - (seen.value.get(c.id) ?? 0));

/** Conversations that ask for attention. */
export const calls = computed(() => ({
  waiting: groups.value.waiting.length,
  unread: groups.value.mine.filter((c) => unread(c) > 0).length,
}));

export function markSeen({ id, unanswered }: LiveConversation): void {
  if ((seen.value.get(id) ?? 0) !== unanswered) seen.value = new Map(seen.value).set(id, unanswered);
  withdraw(`message-${id}`);
}

/** Conversations of every website are in one list, so the address keeps the website that is open. */
export const livePath = (...rest: string[]) => sitePath(currentSite.value?.id ?? '', 'live', ...rest);

// ---------------------------------------------------------------- what arrives

export function newlyWaiting(before: AdminLive | null, after: AdminLive): LiveConversation[] {
  const known = new Set(before?.conversations.filter((c) => c.stage === 'waiting').map((c) => c.id));
  return after.conversations.filter((c) => c.stage === 'waiting' && !known.has(c.id));
}

/** Keeps the list in step with a message, whether or not the server sends the list again as well. */
export function withMessage(state: AdminLive, id: string, message: ChatMessage): AdminLive {
  if (message.mode === 'notice') return state;
  return {
    ...state,
    conversations: state.conversations.map((c) => {
      if (c.id !== id || message.createdAt <= c.lastAt) return c;
      const visitor = message.role === 'user';
      return {
        ...c,
        lastText: message.text,
        // The one of the text before. That of this one comes with the next list.
        translation: undefined,
        lastAt: message.createdAt,
        unanswered: visitor ? c.unanswered + 1 : message.mode === 'human' ? 0 : c.unanswered,
        pageUrl: (visitor && message.pageUrl) || c.pageUrl,
        pageTitle: visitor && message.pageUrl ? message.pageTitle : c.pageTitle,
      };
    }),
  };
}

function show(next: AdminLive): void {
  const before = live.value;
  live.value = next;
  // An answer sets `unanswered` back to 0, and what was read with it.
  seen.value = new Map(
    next.conversations.map((c) => [c.id, Math.min(seen.value.get(c.id) ?? 0, c.unanswered)]),
  );
  const waiting = new Set(groups.value.waiting.map((c) => c.id));
  for (const c of before?.conversations ?? []) if (!waiting.has(c.id)) withdraw(`waiting-${c.id}`);
  if (!next.available) return;
  const fresh = newlyWaiting(before, next);
  if (fresh.length) chime('waiting');
  for (const c of fresh) announce(c, 'waiting', inBrief(c.lastText, c.translation));
}

function hear(id: string, message: ChatMessage): void {
  receive(id, message);
  if (!live.value) return;
  live.value = withMessage(live.value, id, message);
  const c = live.value.conversations.find((item) => item.id === id);
  if (message.role !== 'user' || !c || !isMine(c)) return;
  if (viewing.value === id && document.hasFocus()) return;
  chime('message');
  announce(c, 'message', inBrief(message.text, message.translation));
}

/** A browser notification for a person who is elsewhere, a line at the bottom for one on another page. */
function announce(c: LiveConversation, kind: 'waiting' | 'message', text: string): void {
  const w = t.value.live;
  const title = kind === 'waiting' ? w.alertWaiting : w.alertMessage;
  const page = c.pageTitle || (c.pageUrl && pageName(c.pageUrl));
  const open = () => navigate(livePath(c.id));
  if (!document.hasFocus()) notify(`${kind}-${c.id}`, title, [text, page].filter(Boolean).join('\n'), open);
  else if (route.value.page !== 'live') toast(title, 'call', { label: w.look, run: open });
}

function updateInbox(): void {
  inboxChanges.value += 1;
  // For the counters in the navigation.
  refreshSites().catch(() => {});
}

/** Someone who may want to buy does not wait long, so this shows on every page, and outside the browser as well. */
function announceContact(siteId: string, added: 'lead' | 'message'): void {
  const w = t.value.live;
  const page = added === 'lead' ? 'leads' : 'messages';
  const title = added === 'lead' ? w.alertLead : w.alertContact;
  const open = () => navigate(sitePath(siteId, page));
  const here = route.value;
  if (!document.hasFocus()) {
    notify(`contact-${siteId}`, title, sites.value.find((site) => site.id === siteId)?.name ?? '', open);
  } else if (here.page !== page || here.siteId !== siteId) toast(title, 'call', { label: w.look, run: open });
}

// ---------------------------------------------------------------- the connection

/** No timer of a page that is awake is this late, not even in a background tab. */
const ASLEEP = 150_000;

/**
 * Follows the server until the returned function is called. The browser reconnects by itself after a dropped
 * connection, but not after an HTTP error, and it does not notice that the computer was asleep.
 */
export function openStream(on: {
  event: (event: AdminLiveEvent) => void;
  state: (state: 'open' | 'lost') => void;
  /** Resolves when connecting makes sense again: asks for a new sign-in when the session has ended. */
  ready: () => Promise<unknown>;
}): () => void {
  let source: EventSource;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let closed = false;

  const connect = () => {
    clearTimeout(timer);
    source?.close();
    source = new EventSource(`${API}live/stream?lang=${lang.value}`);
    source.onmessage = ({ data }) => {
      failures = 0;
      on.state('open');
      on.event(JSON.parse(data));
    };
    source.onerror = () => {
      on.state('lost');
      if (source.readyState === EventSource.CLOSED) later();
    };
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        on.ready().then(
          () => closed || connect(),
          () => closed || later(),
        ),
      Math.min(30_000, 1000 * 2 ** failures++),
    );
  };

  let awake = Date.now();
  const look = () => {
    const slept = Date.now() - awake > ASLEEP;
    awake = Date.now();
    if (!slept) return;
    on.state('lost');
    connect();
  };
  const clock = setInterval(look, 20_000);
  const offline = () => on.state('lost');
  addEventListener('online', connect);
  addEventListener('offline', offline);
  document.addEventListener('visibilitychange', look);
  // Now, and again in another language: the server writes to people in the one they read here.
  const stopLang = effect(connect);
  return () => {
    closed = true;
    stopLang();
    clearTimeout(timer);
    clearInterval(clock);
    source.close();
    removeEventListener('online', connect);
    removeEventListener('offline', offline);
    document.removeEventListener('visibilitychange', look);
  };
}

/** In the trial console nothing happens, so one look is enough. Without a sound: nobody is really waiting. */
function lookOnce(): () => void {
  api.live().then(
    (now) => {
      live.value = now;
      link.value = 'open';
    },
    () => {},
  );
  return () => {};
}

function follow(): () => void {
  let reads = lang.peek();
  return openStream({
    event: (event) => {
      if (event.type === 'live') show(event.live);
      else if (event.type === 'message') hear(event.conversationId, event.message);
      else if (event.type === 'changed') amend(event.conversationId, event.message);
      else if (event.type === 'typing') showTyping(event.conversationId);
      else {
        updateInbox();
        if (event.added) announceContact(event.siteId, event.added);
      }
    },
    state: (state) => {
      // What was said while the page connected again in another language is missing as well.
      if (state === 'open' && (link.value === 'lost' || reads !== lang.value)) {
        reads = lang.value;
        resumed.value += 1;
        updateInbox();
      }
      link.value = state;
    },
    ready: api.live,
  });
}

/** Runs for as long as somebody is signed in: whoever takes conversations can be reached on every page. */
export function connectLive(): () => void {
  const close = me.value?.trial ? lookOnce() : follow();
  const stopTitle = effect(() => {
    const { waiting, unread } = calls.value;
    const w = t.value.live;
    if (waiting && live.value?.available) callout.value = `(${waiting}) ${w.alertWaiting}`;
    else callout.value = unread ? `(${unread}) ${w.alertMessage}` : '';
  });
  // On the page itself the list shows who is waiting.
  const stopCalls = effect(() => {
    if (route.value.page === 'live') toasts.value = toasts.peek().filter((item) => item.tone !== 'call');
  });
  return () => {
    close();
    stopTitle();
    stopCalls();
    for (const c of live.value?.conversations ?? []) {
      withdraw(`waiting-${c.id}`);
      withdraw(`message-${c.id}`);
    }
    live.value = null;
    link.value = 'connecting';
    seen.value = new Map();
    callout.value = '';
    forgetTalks();
  };
}

/** Call it from a click: switching on is the moment to ask for notifications. */
export async function setAvailable(on: boolean): Promise<void> {
  const before = live.value;
  if (!before) return;
  if (on) askPermission();
  live.value = { ...before, available: on };
  try {
    show(await api.setAvailable(on));
  } catch (error) {
    if (live.value) live.value = { ...live.value, available: before.available };
    throw error;
  }
}

const refresh = async () => show(await api.live());

/** Takes a conversation over. Returns whether it worked, and says so when it did not. */
export async function take(id: string): Promise<boolean> {
  try {
    await api.claim(id);
    await refresh();
    return true;
  } catch (error) {
    const refused = error instanceof RequestError && error.code === 'conflict';
    if (refused) await refresh().catch(() => {});
    const taken = refused && groups.value.others.some((c) => c.id === id);
    toast(taken ? t.value.live.taken : describeError(error), 'error');
    return false;
  }
}

/** Gives a conversation back to the assistant. */
export async function release(id: string): Promise<boolean> {
  try {
    await api.release(id);
    await refresh();
    return true;
  } catch (error) {
    toast(describeError(error), 'error');
    return false;
  }
}

/** Whether visitors of this website may talk to a person at all. */
export const isOffered = ({ settings: { behavior } }: AdminSite) =>
  behavior.handoff.enabled && behavior.handoff.live;

/** A visitor who wrote this recently is probably still there. */
export const isRecent = (at: number) => Date.now() - at < 5 * 60_000;
