import type { AnswerMode, ChatMessage, Lang, Source } from '../../shared/api.ts';
import { type Db, tx } from '../db/index.ts';
import { noteEvent } from '../events.ts';
import type { Turn } from './prompt.ts';
import { smallTalk, wantsPerson } from './question.ts';

export interface MessageRow {
  id: string;
  session_id: string;
  role: ChatMessage['role'];
  text: string;
  status: ChatMessage['status'];
  mode: AnswerMode | null;
  answered: number | null;
  page_url: string | null;
  page_title: string | null;
  sources: string | null;
  followups: string | null;
  author: string | null;
  offer_human: number;
  offer_contact: number;
  rating: 1 | -1 | null;
  first_token_ms: number | null;
  created_at: number;
}

export function toMessage(row: MessageRow): ChatMessage {
  const base: ChatMessage = {
    id: row.id,
    role: row.role,
    text: row.text,
    status: row.status,
    createdAt: row.created_at,
    pageUrl: row.page_url,
    pageTitle: row.page_title,
  };
  if (row.role === 'user') return base;
  return {
    ...base,
    ...(row.mode && { mode: row.mode }),
    ...(row.answered !== null && { answered: row.answered === 1 }),
    ...(row.offer_human === 1 && { offerHuman: true }),
    ...(row.offer_contact === 1 && { offerContact: true }),
    ...(row.author !== null && { author: row.author }),
    sources: row.sources ? (JSON.parse(row.sources) as Source[]) : [],
    followups: row.followups ? (JSON.parse(row.followups) as string[]) : [],
    rating: row.rating,
    ...(row.first_token_ms !== null && { firstTokenMs: row.first_token_ms }),
  };
}

/** The latest messages of a conversation, oldest first. */
export function listMessages(db: Db, sessionId: string, limit: number): ChatMessage[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(sessionId, limit) as unknown as MessageRow[];
  return rows.reverse().map(toMessage);
}

/** Without failed answers whose question was asked again: the widget took them away when the visitor tried again. */
export function withoutRetried(messages: ChatMessage[]): ChatMessage[] {
  const lastAsked = new Map(messages.map(({ role, text }, i) => [role === 'user' ? text : null, i]));
  const isRetried = (i: number) =>
    messages[i]?.role === 'user' &&
    messages[i + 1]?.role === 'assistant' &&
    messages[i + 1]!.status === 'error' &&
    lastAsked.get(messages[i]!.text)! > i;
  return messages.filter((_, i) => !isRetried(i) && !isRetried(i - 1));
}

/** Null unless the message belongs to this session. */
export function ownMessage(db: Db, sessionId: string, messageId: string): ChatMessage | null {
  const row = db.prepare('SELECT * FROM messages WHERE id = ? AND session_id = ?').get(messageId, sessionId);
  return row ? toMessage(row as unknown as MessageRow) : null;
}

export interface Exchange {
  question: ChatMessage;
  answer: ChatMessage;
}

export function exchangeOf(db: Db, answerId: string): Exchange | null {
  const answer = db.prepare('SELECT * FROM messages WHERE id = ?').get(answerId) as unknown as
    | (MessageRow & { reply_to: string })
    | undefined;
  const question = answer && db.prepare('SELECT * FROM messages WHERE id = ?').get(answer.reply_to);
  return question
    ? { question: toMessage(question as unknown as MessageRow), answer: toMessage(answer) }
    : null;
}

/** The answer that an earlier attempt with the same clientId started. */
export function answerFor(db: Db, sessionId: string, clientId: string): string | null {
  const row = db
    .prepare(
      `SELECT a.id FROM messages q JOIN messages a ON a.session_id = q.session_id AND a.reply_to = q.id
       WHERE q.session_id = ? AND q.client_id = ?`,
    )
    .get(sessionId, clientId) as { id: string } | undefined;
  return row?.id ?? null;
}

export function saveExchange(
  db: Db,
  siteId: string,
  sessionId: string,
  clientId: string,
  ex: Exchange,
): void {
  const insert = db.prepare(
    `INSERT INTO messages (id, session_id, site_id, client_id, reply_to, role, text, status, page_url, page_title, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  tx(db, () => {
    for (const m of [ex.question, ex.answer]) {
      const isUser = m.role === 'user';
      insert.run(
        m.id,
        sessionId,
        siteId,
        isUser ? clientId : null,
        isUser ? null : ex.question.id,
        m.role,
        m.text,
        m.status,
        m.pageUrl,
        m.pageTitle,
        m.createdAt,
      );
    }
    db.prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?').run(ex.question.createdAt, sessionId);
  });
}

export function saveProgress(db: Db, message: ChatMessage): void {
  db.prepare('UPDATE messages SET text = ?, mode = ?, sources = ? WHERE id = ?').run(
    message.text,
    message.mode ?? null,
    JSON.stringify(message.sources),
    message.id,
  );
}

export function saveAnswer(
  db: Db,
  m: ChatMessage,
  cost: { tokensIn: number; tokensOut: number; totalMs: number },
  interested = false,
): void {
  db.prepare(
    `UPDATE messages SET text = ?, status = ?, mode = ?, answered = ?, offer_human = ?, offer_contact = ?,
       interest = ?, sources = ?, followups = ?, tokens_in = ?, tokens_out = ?, first_token_ms = ?, total_ms = ? WHERE id = ?`,
  ).run(
    m.text,
    m.status,
    m.mode ?? null,
    m.answered === undefined ? null : Number(m.answered),
    Number(m.offerHuman === true),
    Number(m.offerContact === true),
    Number(interested),
    JSON.stringify(m.sources),
    JSON.stringify(m.followups),
    cost.tokensIn,
    cost.tokensOut,
    m.firstTokenMs ?? null,
    cost.totalMs,
    m.id,
  );
}

/** The answer cannot be stored as it is. It must not look as if it were still being written. */
export function setBroken(db: Db, messageId: string): void {
  db.prepare("UPDATE messages SET status = 'error' WHERE id = ?").run(messageId);
}

/** Whether the visitor has been asked for a way to reach them in this conversation, and whether they left one. */
export function contactState(db: Db, sessionId: string): { asked: boolean; left: boolean } {
  const { asked, left } = db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM messages WHERE session_id = ?1 AND offer_contact = 1) AS asked,
              EXISTS (SELECT 1 FROM contacts WHERE session_id = ?1) AS left`,
    )
    .get(sessionId) as { asked: number; left: number };
  return { asked: asked === 1, left: left === 1 };
}

/** What a contact left in this conversation is about: the latest question that showed buying interest, if any did. */
export function contactReason(db: Db, sessionId: string): { question: string; interested: boolean } | null {
  const row = db
    .prepare(
      `SELECT q.text AS question, a.interest FROM messages a JOIN messages q ON q.id = a.reply_to
       WHERE a.session_id = ? AND (a.interest = 1 OR a.offer_contact = 1)
       ORDER BY a.interest DESC, a.created_at DESC, a.rowid DESC LIMIT 1`,
    )
    .get(sessionId) as { question: string; interest: number } | undefined;
  return row ? { question: row.question, interested: row.interest === 1 } : null;
}

/** They have left a way to reach them: nothing asks again after a reload. */
export function contactLeft(db: Db, sessionId: string): void {
  db.prepare('UPDATE messages SET offer_contact = 0 WHERE session_id = ? AND offer_contact = 1').run(
    sessionId,
  );
}

const ROWS_PER_TURN = 10;

/**
 * What was said before, for the prompt, oldest first: finished answers of the assistant, and the visitor's exchanges
 * with a person, which pass through `clean`. What nobody replied to is left out.
 */
export function recentTurns(
  db: Db,
  sessionId: string,
  limit: number,
  clean: (text: string) => string,
): Turn[] {
  const rows = db
    .prepare(
      `SELECT id, reply_to, role, mode, text FROM messages
       WHERE session_id = ? AND status IN ('done', 'stopped') AND mode IS NOT 'notice' AND text <> ''
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(sessionId, limit * ROWS_PER_TURN) as unknown as (Pick<
    MessageRow,
    'id' | 'role' | 'mode' | 'text'
  > & { reply_to: string | null })[];

  const turns: Turn[] = [];
  const questions = new Map<string, string>();
  let asked: string[] = [];
  let replies: string[] = [];
  const settle = () => {
    if (replies.length === 0) return;
    turns.push({ question: clean(asked.join('\n')), answer: clean(replies.join('\n')), byStaff: true });
    asked = [];
    replies = [];
  };
  for (const { id, reply_to, role, mode, text } of rows.reverse()) {
    if (role === 'user' && mode === 'human') {
      settle();
      asked.push(text);
    } else if (role === 'user') questions.set(id, text);
    else if (mode === 'human') replies.push(text);
    else {
      settle();
      const question = questions.get(reply_to ?? '');
      // "Is there a person?" and our answer to it say nothing about the matter.
      const isWish = mode === 'none' && wantsPerson(question ?? '');
      if (question !== undefined && !isWish) turns.push({ question, answer: text });
    }
  }
  settle();
  return turns.slice(-limit);
}

export interface OpenQuestion {
  text: string;
  pageUrl: string | null;
  pageTitle: string | null;
  lang: Lang;
}

/** What the visitor wrote since the last reply, or else their latest question. Null when they only said hello. */
export function openQuestion(db: Db, sessionId: string): OpenQuestion | null {
  const rows = db
    .prepare(
      `SELECT m.role, m.text, m.page_url, m.page_title, s.lang FROM messages m JOIN sessions s ON s.id = m.session_id
       WHERE m.session_id = ? AND m.status <> 'streaming' AND m.mode IS NOT 'notice' AND m.text <> ''
       ORDER BY m.rowid DESC LIMIT 50`,
    )
    .all(sessionId) as unknown as (Pick<MessageRow, 'role' | 'text' | 'page_url' | 'page_title'> & {
    lang: Lang;
  })[];
  const isQuestion = ({ role, text }: { role: string; text: string }) =>
    role === 'user' && !smallTalk(text) && !wantsPerson(text);
  const first = rows.findIndex(isQuestion);
  if (first < 0) return null;
  const { page_url: pageUrl, page_title: pageTitle, lang } = rows[first]!;
  const reply = rows.findIndex(({ role }, i) => i > first && role === 'assistant');
  const texts = rows.slice(first, reply < 0 ? undefined : reply).filter(isQuestion);
  const text = texts
    .map((row) => row.text)
    .reverse()
    .join('\n');
  return { text, pageUrl, pageTitle, lang };
}

/** What the visitor asked so far in the conversation of this answer. */
export function askedQuestions(db: Db, answerId: string): string[] {
  const rows = db
    .prepare(
      `SELECT text FROM messages WHERE role = 'user' AND session_id = (SELECT session_id FROM messages WHERE id = ?)
       ORDER BY created_at DESC LIMIT 30`,
    )
    .all(answerId) as { text: string }[];
  return rows.map((row) => row.text);
}

/** Groups questions the site could not answer. Ignored ones stay ignored; resolved ones open again. */
export function recordGap(
  db: Db,
  gap: {
    id: string;
    siteId: string;
    norm: string;
    question: string;
    pageUrl: string | null;
    conversationId: string;
  },
): void {
  const before = db
    .prepare('SELECT status FROM gaps WHERE site_id = ? AND norm = ?')
    .get(gap.siteId, gap.norm) as { status: string } | undefined;
  const { id } = db
    .prepare(
      `INSERT INTO gaps (id, site_id, norm, question, page_url, last_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (site_id, norm) DO UPDATE SET count = count + 1, last_at = excluded.last_at,
       status = CASE status WHEN 'resolved' THEN 'open' ELSE status END RETURNING id`,
    )
    .get(gap.id, gap.siteId, gap.norm, gap.question, gap.pageUrl, Date.now()) as { id: string };
  // The same question again is no news while it is on the list.
  if (!before || before.status === 'resolved') {
    noteEvent(db, 'question.unanswered', { siteId: gap.siteId, conversationId: gap.conversationId, ref: id });
  }
}
