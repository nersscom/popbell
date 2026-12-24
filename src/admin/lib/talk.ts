import { type Signal, signal } from '@preact/signals';
import type { ChatMessage, ReplyCheck, Source } from '../../shared/api.ts';
import { api, RequestError } from './api.ts';
import { extension } from './extension.ts';
import { me } from './store.ts';
import { newId } from './visitor.ts';

/** One conversation as the live page shows it: what was said, what is being sent, and what is being typed. */
export interface Talk {
  items: ChatMessage[];
  /** Null until the history has arrived. */
  startedAt: number | null;
}

/** A message that the server has not confirmed yet. */
export interface Outgoing {
  clientId: string;
  text: string;
  failed: boolean;
  /** The person has to decide about the translation first. */
  held?: { check: ReplyCheck; decide: (decision: Decision) => void };
  /** The person has decided what goes out. */
  confirmed?: boolean;
}

/** `null` takes the message back. Without `confirmed` it is tried again. */
type Decision = { confirmed?: string } | null;

export interface Draft {
  text: string;
  /** The assistant is writing one. */
  busy?: boolean;
  /** What the assistant found. Without an answer it leaves the text alone, and `replaced` is missing. */
  proposal?: { sources: Source[]; replaced?: string };
}

// By conversation. Each change makes a new map, so that whoever shows it notices.
type Book<T> = Signal<ReadonlyMap<string, T>>;
const book = <T>(): Book<T> => signal(new Map());

export const talks: Book<Talk> = book();
export const outbox: Book<Outgoing[]> = book();
const drafts: Book<Draft> = book();
/** Conversations whose visitor is typing, with the timer that ends it. */
export const typing: Book<ReturnType<typeof setTimeout>> = book();

function write<T>(where: Book<T>, id: string, value: T | null): void {
  const next = new Map(where.value);
  if (value === null) next.delete(id);
  else next.set(id, value);
  where.value = next;
}

const NO_DRAFT: Draft = { text: '' };
export const draftOf = (id: string): Draft => drafts.value.get(id) ?? NO_DRAFT;

/** The newer version of a message wins, but an unfinished answer never replaces a finished one. */
export function mergeMessages(known: ChatMessage[], newer: ChatMessage[]): ChatMessage[] {
  const byId = new Map(known.map((message) => [message.id, message]));
  const isDone = (message: ChatMessage | undefined) =>
    message !== undefined && message.status !== 'streaming';
  for (const message of newer) {
    const before = byId.get(message.id);
    if (!isDone(message) && isDone(before)) continue;
    // A history that was asked for before the translation was there does not take it away again.
    const translation = message.translation ?? before?.translation;
    byId.set(message.id, translation ? { ...message, translation } : message);
  }
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

/** Messages from the stream that arrive while the history is on its way are kept. */
export async function loadTalk(id: string, signal: AbortSignal): Promise<void> {
  if (!talks.value.has(id)) write(talks, id, { items: [], startedAt: null });
  const { items, startedAt } = await api.conversation(id, signal);
  write(talks, id, { items: mergeMessages(talks.value.get(id)?.items ?? [], items), startedAt });
}

/** Returns whether the message is new. Conversations that were never opened are fetched when they are. */
function add(id: string, message: ChatMessage): boolean {
  const talk = talks.value.get(id);
  if (!talk) return false;
  write(talks, id, { ...talk, items: mergeMessages(talk.items, [message]) });
  return !talk.items.some((known) => known.id === message.id);
}

/** A message that was here before, now with its translation. Nobody has said anything. */
export const amend = (id: string, message: ChatMessage): void => void add(id, message);

/** A message from the stream. */
export function receive(id: string, message: ChatMessage): void {
  if (message.role === 'user') stopTyping(id);
  // The stream is often faster than the response to the request that sent it.
  if (add(id, message) && message.role === 'assistant' && message.mode === 'human') {
    const sent = outbox.value.get(id)?.find((entry) => !entry.failed && entry.text === message.text);
    if (sent) dropOutgoing(id, sent.clientId);
  }
}

// ---------------------------------------------------------------- the visitor is typing

export function showTyping(id: string): void {
  clearTimeout(typing.value.get(id));
  write(
    typing,
    id,
    setTimeout(() => stopTyping(id), 5000),
  );
}

function stopTyping(id: string): void {
  if (!typing.value.has(id)) return;
  clearTimeout(typing.value.get(id));
  write(typing, id, null);
}

// ---------------------------------------------------------------- writing

/** When the visitor was last told that somebody is typing. */
let told = { id: '', at: 0 };

export function type(id: string, text: string): void {
  write(drafts, id, { ...draftOf(id), text });
  if (!text || (told.id === id && Date.now() - told.at < 3000)) return;
  told = { id, at: Date.now() };
  api.staffTyping(id).catch(() => {});
}

/** The marks that point to sources mean nothing to a visitor who does not see the sources. */
export const withoutMarks = (text: string) => text.replace(/[ \t]*\[\d{1,2}\]/g, '').trim();

/** Puts a proposal into the composer. Returns whether the assistant found anything. */
export async function propose(id: string): Promise<boolean> {
  write(drafts, id, { ...draftOf(id), busy: true });
  try {
    const { text, sources } = await api.draft(id);
    // Something was sent while the assistant was writing.
    if (!draftOf(id).busy) return true;
    const found = withoutMarks(text);
    const { text: typed } = draftOf(id);
    if (found) write(drafts, id, { text: found, proposal: { sources, replaced: typed } });
    else if (sources.length) write(drafts, id, { text: typed, proposal: { sources } });
    return Boolean(found || sources.length);
  } finally {
    if (draftOf(id).busy) write(drafts, id, { ...draftOf(id), busy: false });
  }
}

/** Takes the proposal back. */
export function undoProposal(id: string): void {
  const { text, proposal } = draftOf(id);
  write(drafts, id, { text: proposal?.replaced ?? text });
}

// ---------------------------------------------------------------- sending

const setOutgoing = (id: string, change: (list: Outgoing[]) => Outgoing[]) =>
  write(outbox, id, change(outbox.value.get(id) ?? []));

export function dropOutgoing(id: string, clientId: string): void {
  setOutgoing(id, (list) => list.filter((entry) => entry.clientId !== clientId));
}

const patchOutgoing = (id: string, clientId: string, change: Partial<Outgoing>) =>
  setOutgoing(id, (list) =>
    list.map((entry) => (entry.clientId === clientId ? { ...entry, ...change } : entry)),
  );

/** Waits for the person. What was written after this message waits behind it, so that the order stays. */
const settle = (id: string, clientId: string, check: ReplyCheck) =>
  new Promise<Decision>((resolve) => {
    const decide = (decision: Decision) => {
      patchOutgoing(id, clientId, { held: undefined, confirmed: decision?.confirmed !== undefined });
      resolve(decision);
    };
    patchOutgoing(id, clientId, { held: { check, decide } });
  });

/** One message at a time, so that they arrive in the order in which they were written. */
const queues = new Map<string, Promise<void>>();
const PATIENCE = 20_000;
/** An add-on may ask a model before it lets a message through, twice if need be. */
const patience = () => (me.value?.extension ? 45_000 : PATIENCE);

function deliver(id: string, { clientId, text }: Outgoing): Promise<void> {
  /** The text goes back to where it was typed. */
  const takeBack = () => {
    dropOutgoing(id, clientId);
    const { text: typed } = draftOf(id);
    write(drafts, id, { text: typed ? `${text}\n${typed}` : text });
  };
  const attempt = async (decided: { confirmed?: string }): Promise<void> => {
    try {
      const { message } = await api.reply(
        id,
        { ...decided, text, clientId },
        AbortSignal.timeout(patience()),
      );
      add(id, message);
      dropOutgoing(id, clientId);
    } catch (error) {
      const { code, reply } = error instanceof RequestError ? error : {};
      if (reply && extension.value.reply) {
        const decision = await settle(id, clientId, reply);
        return decision ? attempt(decision) : takeBack();
      }
      const over = code === 'conflict' && !reply;
      if (!over) return patchOutgoing(id, clientId, { failed: true });
      // The conversation is no longer with this person.
      takeBack();
    }
  };
  const task = (queues.get(id) ?? Promise.resolve()).then(() => attempt({}));
  queues.set(id, task);
  return task;
}

/** Sends what is in the composer. */
export function send(id: string): Promise<void> {
  const text = draftOf(id).text.trim();
  if (!text) return Promise.resolve();
  const entry: Outgoing = { clientId: newId(), text, failed: false };
  write(drafts, id, null);
  setOutgoing(id, (list) => [...list, entry]);
  told = { id: '', at: 0 };
  return deliver(id, entry);
}

/** The same clientId: a message that did arrive is not sent twice. */
export function resend(id: string, entry: Outgoing): Promise<void> {
  patchOutgoing(id, entry.clientId, { failed: false });
  return deliver(id, entry);
}

/** For signing out: the next person at this computer starts with nothing. */
export function forgetTalks(): void {
  for (const id of typing.value.keys()) stopTyping(id);
  queues.clear();
  told = { id: '', at: 0 };
  for (const what of [talks, outbox, drafts]) what.value = new Map();
}
