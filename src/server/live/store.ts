import type { ChatMessage, HumanState, Lang, LiveConversation, NoticeCode } from '../../shared/api.ts';
import { redactPii } from '../../shared/redact.ts';
import { type MessageRow, toMessage } from '../chat/store.ts';
import type { Db } from '../db/index.ts';
import { noteEvent } from '../events.ts';
import { newId } from '../security/crypto.ts';

/** A conversation, with or without a person in it. */
export interface Talk {
  id: string;
  siteId: string;
  /** Null while the assistant answers. */
  stage: HumanState['stage'] | null;
  /** The member of staff who has it. Null as well when the account was deleted. */
  userId: string | null;
  userName: string | null;
  since: number;
  lastActiveAt: number;
  lang: Lang;
}

const TALK = `SELECT s.id, s.site_id AS siteId, s.human AS stage, s.human_user AS userId, u.name AS userName,
    coalesce(s.human_since, 0) AS since, s.last_active_at AS lastActiveAt, s.lang
  FROM sessions s LEFT JOIN users u ON u.id = s.human_user`;

export function findTalk(db: Db, id: string): Talk | null {
  return (db.prepare(`${TALK} WHERE s.id = ?`).get(id) as unknown as Talk | undefined) ?? null;
}

/** Every conversation that waits for a person or has one, the longest wait first. */
export function openTalks(db: Db, limit: number): Talk[] {
  return db
    .prepare(`${TALK} WHERE s.human IS NOT NULL ORDER BY s.human_since, s.rowid LIMIT ?`)
    .all(limit) as unknown as Talk[];
}

/** 1 is next. One queue for all sites, because the same people serve them. */
export function positionOf(db: Db, id: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM sessions me JOIN sessions s
         ON s.human = 'waiting' AND (s.human_since, s.rowid) <= (me.human_since, me.rowid)
       WHERE me.id = ?`,
    )
    .get(id) as { n: number };
  return row.n;
}

/** The address hashes of everyone who waits on this site. */
export function queueOf(db: Db, siteId: string): string[] {
  const rows = db
    .prepare("SELECT ip_hash FROM sessions WHERE human = 'waiting' AND site_id = ? LIMIT 1000")
    .all(siteId) as { ip_hash: string }[];
  return rows.map((row) => row.ip_hash);
}

/** Hashes change every day and conversations move between addresses, so the queue counts the latest one. */
export function setAddress(db: Db, id: string, ipHash: string): void {
  db.prepare('UPDATE sessions SET ip_hash = ? WHERE id = ?').run(ipHash, id);
}

export interface Watched {
  siteId: string;
  stage: Talk['stage'];
  /** When the visitor last wrote something. Null when they have not. */
  wroteAt: number | null;
}

/** For many conversations at once, because this is asked again and again. Those that are gone are left out. */
export function watchedTalks(db: Db, ids: string[]): Map<string, Watched> {
  const rows = db
    .prepare(
      `SELECT s.id, s.site_id AS siteId, s.human AS stage,
         (SELECT created_at FROM messages WHERE session_id = s.id AND role = 'user'
          ORDER BY created_at DESC LIMIT 1) AS wroteAt
       FROM json_each(?) one JOIN sessions s ON s.id = one.value`,
    )
    .all(JSON.stringify(ids)) as unknown as (Watched & { id: string })[];
  return new Map(rows.map(({ id, ...talk }) => [id, talk]));
}

export function setStage(db: Db, id: string, stage: Talk['stage'], userId: string | null = null): void {
  db.prepare('UPDATE sessions SET human = ?, human_user = ?, human_since = ? WHERE id = ?').run(
    stage,
    userId,
    stage && Date.now(),
    id,
  );
}

export interface NewMessage {
  role: ChatMessage['role'];
  mode: 'human' | 'notice';
  text: string;
  author?: string;
  clientId?: string;
  page?: { url: string; title: string };
}

/** Visitors' messages to a person are marked with mode "human" too: they are no questions to the assistant. */
export function addMessage(db: Db, talk: Pick<Talk, 'id' | 'siteId'>, m: NewMessage): ChatMessage {
  const now = Date.now();
  const id = newId('msg');
  db.prepare(
    `INSERT INTO messages (id, session_id, site_id, client_id, role, mode, text, status, author, page_url, page_title,
       created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, ?)`,
  ).run(
    id,
    talk.id,
    talk.siteId,
    m.clientId ?? null,
    m.role,
    m.mode,
    m.text,
    m.author ?? null,
    m.page?.url || null,
    m.page?.title || null,
    now,
  );
  db.prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?').run(now, talk.id);
  if (m.mode === 'notice' && (m.text === 'human.waiting' || m.text === 'human.missed')) {
    noteEvent(db, m.text, { siteId: talk.siteId, conversationId: talk.id });
  }
  return toMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as unknown as MessageRow);
}

/** What an earlier attempt with the same clientId stored. */
export function sentBefore(db: Db, sessionId: string, clientId: string): ChatMessage | null {
  const row = db
    .prepare('SELECT * FROM messages WHERE session_id = ? AND client_id = ?')
    .get(sessionId, clientId);
  return row ? toMessage(row as unknown as MessageRow) : null;
}

/** Whether this notice stands in the conversation exactly once. */
export function isFirst(db: Db, sessionId: string, code: NoticeCode): boolean {
  const { n } = db
    .prepare("SELECT count(*) AS n FROM messages WHERE session_id = ? AND mode = 'notice' AND text = ?")
    .get(sessionId, code) as { n: number };
  return n === 1;
}

/** Where this conversation started, for a person who was not there. */
export function firstQuestion(db: Db, sessionId: string): ChatMessage | null {
  const row = db
    .prepare(
      "SELECT * FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at, rowid LIMIT 1",
    )
    .get(sessionId);
  return row ? toMessage(row as unknown as MessageRow) : null;
}

/**
 * What visitor and staff wrote after a message, with the notices, oldest first, at most the latest `limit`. An id from
 * another conversation is as unknown as one that never existed: then the latest messages are returned.
 */
export function messagesAfter(db: Db, sessionId: string, after: string | null, limit: number): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE session_id = ?1 AND mode IN ('human', 'notice')
         AND rowid > coalesce((SELECT rowid FROM messages WHERE id = ?2 AND session_id = ?1), 0)
       ORDER BY rowid DESC LIMIT ?3`,
    )
    .all(sessionId, after, limit) as unknown as MessageRow[];
  return rows.reverse().map(toMessage);
}

/** What a console missed since a message it has, when that was not long ago. Otherwise it loads everything anew. */
export function missedByStaff(
  db: Db,
  after: string,
  since: number,
  limit: number,
): { conversationId: string; siteId: string; message: ChatMessage }[] {
  const last = db
    .prepare('SELECT rowid AS at FROM messages WHERE id = ? AND created_at >= ?')
    .get(after, since) as { at: number } | undefined;
  if (!last) return [];
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE rowid > ? AND mode IN ('human', 'notice') ORDER BY rowid DESC LIMIT ?`,
    )
    .all(last.at, limit) as unknown as (MessageRow & { site_id: string })[];
  return rows.reverse().map((row) => ({
    conversationId: row.session_id,
    siteId: row.site_id,
    message: toMessage(row),
  }));
}

/** An answer of the assistant that is still being written. */
export function runningAnswer(db: Db, sessionId: string): string | null {
  const row = db
    .prepare("SELECT id FROM messages WHERE session_id = ? AND status = 'streaming'")
    .get(sessionId) as { id: string } | undefined;
  return row?.id ?? null;
}

const PREVIEW_CHARS = 200;

/** `lastId`: the message that `lastText` is from. Null for one of staff, who can read it. */
export function listLive(db: Db, limit: number): (LiveConversation & { lastId: string | null })[] {
  const last = (what: string, condition: string) =>
    `(SELECT ${what} FROM messages m WHERE m.session_id = s.id AND ${condition} ORDER BY m.rowid DESC LIMIT 1)`;
  const isText = "m.mode IS NOT 'notice' AND m.text <> ''";
  // While nobody has taken it, the visitor's words say more than the last answer of the assistant.
  const preview = (what: string) =>
    `coalesce(${last(what, `s.human = 'waiting' AND m.role = 'user' AND ${isText}`)}, ${last(what, isText)})`;
  return db
    .prepare(
      `SELECT s.id, s.site_id AS siteId, t.name AS siteName, s.human AS stage, s.human_user AS agentId,
         coalesce(nullif(u.name, ''), u.login) AS agentName, s.human_since AS since,
         (SELECT count(*) FROM messages m WHERE m.session_id = s.id AND m.role = 'user' AND m.rowid >
            coalesce(${last('m.rowid', `m.role = 'assistant' AND ${isText}`)}, 0)) AS unanswered,
         coalesce(substr(${preview('m.text')}, 1, ${PREVIEW_CHARS}), '') AS lastText,
         ${preview("CASE WHEN m.role = 'user' OR m.mode IS NOT 'human' THEN m.id END")} AS lastId,
         coalesce(${preview('m.created_at')}, s.human_since) AS lastAt,
         ${last('m.page_url', 'm.page_url IS NOT NULL')} AS pageUrl,
         ${last('m.page_title', 'm.page_url IS NOT NULL')} AS pageTitle, s.lang
       FROM sessions s JOIN sites t ON t.id = s.site_id LEFT JOIN users u ON u.id = s.human_user
       WHERE s.human IS NOT NULL
       ORDER BY s.human = 'active', s.human_since, s.rowid LIMIT ?`,
    )
    .all(limit) as unknown as (LiveConversation & { lastId: string | null })[];
}

/** Masks personal data in what the visitor wrote to a person. Until then staff may need an order or phone number. */
export function redactVisitor(db: Db, sessionId: string): void {
  const rows = db
    .prepare("SELECT id, text FROM messages WHERE session_id = ? AND role = 'user' AND mode = 'human'")
    .all(sessionId) as { id: string; text: string }[];
  const update = db.prepare('UPDATE messages SET text = ? WHERE id = ?');
  for (const { id, text } of rows) {
    const masked = redactPii(text);
    if (masked !== text) update.run(masked, id);
  }
}
