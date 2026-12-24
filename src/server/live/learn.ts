import { redactPii } from '../../shared/redact.ts';
import { smallTalk, wantsPerson, weight } from '../chat/question.ts';
import type { Prep } from '../contracts.ts';
import type { Db } from '../db/index.ts';

type Lesson = Parameters<Prep['learn']>[1];

interface Row {
  role: 'user' | 'assistant';
  mode: string | null;
  text: string;
  answered: number | null;
  offer_human: number;
  page_url: string | null;
}

const MAX_ROWS = 400;
const MAX_LESSONS = 10;
const MAX_QUESTION_CHARS = 300;
const MIN_WEIGHT = 4;
const MAX_FILLER_CHARS = 60;

/** About one customer, not about the product. */
const PERSONAL =
  /我的(订单|单号|账号|帐号|账户|包裹|快递|退款|手机|电话|地址|会员|密码|发票)|(您|你)的(订单|单号|账号|帐号|账户|包裹|快递|退款|手机|电话|地址|会员|发票)|\b(my|your) (orders?|account|parcel|package|refund|invoice|phone|address|password|e-?mail)\b/i;
/** Order numbers, tracking numbers and codes. */
const HAS_NUMBER = /(?<![\d.])\d{6,}|[a-z]{1,4}[-_]?\d{5,}/i;
/** Fills the time or asks back. */
const FILLER =
  /^(好的?|嗯+|稍等|请稍等|稍等一下|我(帮您|帮你)?(看|查)一?下.*|正在.*|请问.*|one moment.*|just a (moment|second|sec).*|let me (check|see|look).*|hold on.*|sure|ok(ay)?)[\s。.!！~～]*$/i;
const ASKS = /[?？]\s*$|吗[\s。.!！]*$|呢[\s。.!！]*$/;

const isFiller = (text: string) => text.length <= MAX_FILLER_CHARS && FILLER.test(text.trim());
const isTalk = (text: string) => isFiller(text) || smallTalk(text) !== null || wantsPerson(text);
const isPrivate = (text: string) => PERSONAL.test(text) || HAS_NUMBER.test(text) || redactPii(text) !== text;

/**
 * Questions that a person answered in this conversation since the assistant gave way. Also one that the assistant
 * could not answer before. Only clear pairs count: one question, one answer to it, nothing about one customer.
 */
export function lessonsOf(db: Db, sessionId: string): Lesson[] {
  const rows = db
    .prepare(
      `SELECT role, mode, text, answered, offer_human, page_url FROM messages
       WHERE session_id = ?1 AND status = 'done' AND rowid > coalesce(
         (SELECT max(rowid) FROM messages WHERE session_id = ?1 AND mode = 'notice'
            AND text IN ('human.left', 'human.missed')), 0)
       ORDER BY rowid DESC LIMIT ?2`,
    )
    .all(sessionId, MAX_ROWS) as unknown as Row[];

  const lessons: Lesson[] = [];
  let asked: Row[] = [];
  let replies: string[] = [];
  const settle = () => {
    const lesson = replies.length > 0 && lessonFrom(asked, replies);
    if (lesson) lessons.push(lesson);
    if (replies.length > 0) asked = [];
    replies = [];
  };
  for (const row of rows.reverse()) {
    if (row.mode === 'notice') continue;
    if (row.role === 'user') {
      settle();
      if (!isTalk(row.text)) asked.push(row);
    } else if (row.mode === 'human') {
      if (!isTalk(row.text)) replies.push(row.text);
    } else if (row.answered === 1 && row.offer_human === 0) asked = [];
  }
  settle();
  return lessons.slice(-MAX_LESSONS);
}

function lessonFrom(asked: Row[], replies: string[]): Lesson | null {
  if (asked.length !== 1) return null;
  const [{ text: question, page_url: pageUrl }] = asked as [Row];
  const answer = replies.join('\n');
  const isClear = weight(question) >= MIN_WEIGHT && weight(answer) >= MIN_WEIGHT && !ASKS.test(answer);
  if (!isClear || question.length > MAX_QUESTION_CHARS || isPrivate(question) || isPrivate(answer))
    return null;
  return { question, answer, pageUrl };
}
