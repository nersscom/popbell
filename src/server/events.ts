/** What needs somebody's attention, written down when it happens, for programs that look in every few minutes. */
import type { AdminContact, AdminEvent, AdminEvents, ChatMessage, Duty, EventType } from '../shared/api.ts';
import type { Translation } from '../shared/languages.ts';
import { redactPii } from '../shared/redact.ts';
import type { Db } from './db/index.ts';
import { utcDay } from './usage.ts';

/** Who may see it. Everybody but owners sees only what they may also look up elsewhere. */
const DUTY_OF: Record<EventType, Duty> = {
  'lead.created': 'inbox',
  'message.created': 'inbox',
  'human.waiting': 'inbox',
  'human.missed': 'inbox',
  'rating.negative': 'inbox',
  'question.unanswered': 'inbox',
  'limit.reached': 'inbox',
  'model.failing': 'inbox',
  'model.recovered': 'inbox',
  'prep.finished': 'knowledge',
  'prep.paused': 'knowledge',
  'prep.failed': 'knowledge',
  'crawl.failed': 'knowledge',
  'document.failed': 'knowledge',
};
export const EVENT_TYPES = Object.keys(DUTY_OF) as EventType[];

const VISITOR_CHARS = 200;

/** Kept with the event, because nothing else keeps it. Never the words of a visitor. */
type Details = Pick<AdminEvent, 'published' | 'needsYou' | 'error' | 'limit' | 'backup'>;

interface Happened extends Details {
  /** Null for what concerns the whole server. */
  siteId: string | null;
  /** The contact, message, unanswered question, run, crawl or document. */
  ref?: string;
  conversationId?: string;
}

/** Call it in the transaction that makes the change, so that there is never one without the other. */
export function noteEvent(
  db: Db,
  type: EventType,
  { siteId, ref, conversationId, ...details }: Happened,
): void {
  // Selecting from sites makes this a no-op for a site that was deleted meanwhile.
  db.prepare(
    `INSERT INTO events (type, at, site_id, session_id, ref, data)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE ?3 IS NULL OR EXISTS (SELECT 1 FROM sites WHERE id = ?3)`,
  ).run(type, Date.now(), siteId, conversationId ?? null, ref ?? null, JSON.stringify(details));
}

/**
 * The reason often comes a moment after the rating. A program that has read of the rating by then is told once more,
 * with the reason; all others are told once.
 */
export function noteRating(
  db: Db,
  rating: { siteId: string; conversationId: string; messageId: string; isReasonNew: boolean },
): void {
  const { messageId: ref, isReasonNew, ...where } = rating;
  const isNoted = db.prepare('SELECT 1 FROM events WHERE ref = ?').get(ref) !== undefined;
  if (isNoted && !isReasonNew) return;
  db.prepare('DELETE FROM events WHERE ref = ?').run(ref);
  noteEvent(db, 'rating.negative', { ...where, ref });
}

/** Many questions a minute can meet a limit that is reached. Once a day is enough. */
export function noteLimit(db: Db, siteId: string, limit: NonNullable<AdminEvent['limit']>): void {
  const today = Date.parse(utcDay());
  const isNoted = db
    .prepare("SELECT 1 FROM events WHERE site_id = ? AND type = 'limit.reached' AND at >= ? AND ref = ?")
    .get(siteId, today, limit);
  if (!isNoted) noteEvent(db, 'limit.reached', { siteId, ref: limit, limit });
}

interface EventRow {
  seq: number;
  type: EventType;
  at: number;
  siteId: string | null;
  siteName: string | null;
  ref: string | null;
  data: string;
  conversationId: string | null;
  contactId: string | null;
  isRead: number | null;
  message: string | null;
  contact: string | null;
  stage: 'waiting' | 'active' | null;
  asked: string | null;
  askedId: string | null;
  contactName: string | null;
  messageId: string | null;
  reason: string | null;
  gapId: string | null;
  question: string | null;
  status: AdminEvent['status'] | null;
}

/**
 * What happened after `after`, the oldest first. Rows are numbered in the order in which they are written, by the one
 * process that writes them, so none can turn up later below a number that was read already.
 */
export function readEvents(
  db: Db,
  query: {
    after: number | null;
    limit: number;
    siteId: string | null;
    types: EventType[];
    duties: readonly Duty[];
    /** Where the console is, for links. Empty when that is not known. */
    console: string;
    /** What an add-on has for the team. Asked only about events that this role gets to see. */
    translated?: {
      messages(ids: string[]): Map<string, Pick<ChatMessage, 'translation'>>;
      contact(siteId: string, contact: AdminContact): Translation | undefined;
    };
  },
): AdminEvents | null {
  const { after, limit, siteId, duties } = query;
  // The number that was given last, also when that event has been deleted since.
  const { last } = db
    .prepare("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name = 'events'), 0) AS last")
    .get() as { last: number };
  const hidden = EVENT_TYPES.filter((type) => !duties.includes(DUTY_OF[type]));
  if (after === null) return { items: [], cursor: cursorOf(last), more: false, hidden };
  if (after > last) return null;
  const rows = db
    .prepare(
      `SELECT e.seq, e.type, e.at, e.site_id AS siteId, t.name AS siteName, e.ref, e.data,
         s.id AS conversationId, c.id AS contactId, c.read AS isRead, c.message, c.contact, s.human AS stage,
         CASE e.type WHEN 'human.waiting' THEN (SELECT text FROM messages WHERE session_id = s.id AND role = 'user'
           ORDER BY created_at, rowid LIMIT 1) END AS asked,
         CASE e.type WHEN 'human.waiting' THEN (SELECT id FROM messages WHERE session_id = s.id AND role = 'user'
           ORDER BY created_at, rowid LIMIT 1) END AS askedId, c.name AS contactName,
         m.id AS messageId, CASE m.rating WHEN -1 THEN m.rating_reason END AS reason, g.id AS gapId, g.question, g.status
       FROM events e
       LEFT JOIN sites t ON t.id = e.site_id
       LEFT JOIN contacts c ON e.type IN ('lead.created', 'message.created') AND c.id = e.ref
       LEFT JOIN messages m ON e.type = 'rating.negative' AND m.id = e.ref
       LEFT JOIN gaps g ON e.type = 'question.unanswered' AND g.id = e.ref
       LEFT JOIN sessions s ON s.id = coalesce(e.session_id, c.session_id)
       WHERE e.seq > ?1 AND e.seq <= ?5 AND (?2 IS NULL OR e.site_id = ?2) AND e.type IN (SELECT value FROM json_each(?3))
       ORDER BY e.seq LIMIT ?4`,
    )
    .all(
      after,
      siteId,
      JSON.stringify(query.types.filter((type) => !hidden.includes(type))),
      limit + 1,
      last,
    ) as unknown as EventRow[];
  const more = rows.length > limit;
  const items = rows.slice(0, limit);
  const asked = query.translated?.messages(items.flatMap(({ askedId }) => askedId ?? []));
  const translationOf = (row: EventRow): Translation | undefined => {
    if (row.askedId) return asked?.get(row.askedId)?.translation;
    if (!row.contactId || !row.siteId) return undefined;
    return query.translated?.contact(row.siteId, {
      id: row.contactId,
      name: row.contactName ?? '',
      contact: row.contact ?? '',
      message: row.message ?? '',
      pageUrl: null,
      conversationId: row.conversationId,
      lead: row.type === 'lead.created',
      read: row.isRead === 1,
      createdAt: row.at,
    });
  };
  return {
    items: items.map((row) => toEvent(row, query.console, translationOf(row))),
    // Without more to read, everything up to the last number was looked at, also what the filters left out.
    cursor: cursorOf(more ? items.at(-1)!.seq : last),
    more,
    hidden,
  };
}

const cursorOf = (seq: number) => `c1_${seq.toString(36)}`;

/** Null for anything that did not come from here. */
export function seqOf(cursor: string): number | null {
  const seq = Number.parseInt(/^c1_([0-9a-z]{1,10})$/.exec(cursor)?.[1] ?? '', 36);
  return Number.isNaN(seq) ? null : seq;
}

/** For people. Programs go by the type. */
const SUMMARIES: Record<EventType, (event: Details) => string> = {
  'lead.created': () => 'A visitor who may want to buy left contact details',
  'message.created': () => 'A visitor left a message',
  'human.waiting': () => 'A visitor asked for a person',
  'human.missed': () => 'Nobody came to a visitor who had asked for a person',
  'rating.negative': () => 'A visitor marked an answer as not helpful',
  'question.unanswered': () => 'The content does not answer a question',
  'limit.reached': ({ limit }) => `No more answers by the AI model today: ${limit} is reached`,
  'model.failing': ({ backup }) =>
    backup === null ? 'The AI model gave no answer' : `Backup model ${backup! + 1} gave no answer`,
  'model.recovered': ({ backup }) =>
    backup === null ? 'The AI model works again' : `Backup model ${backup! + 1} works again`,
  'prep.finished': ({ published, needsYou }) =>
    `Prep has finished: ${published} answers published, ${needsYou} questions need a person`,
  'prep.paused': () => "Prep has paused until tomorrow: today's tokens for it are used up",
  'prep.failed': () => 'Prep has stopped because of an error',
  'crawl.failed': () => 'The website could not be read',
  'document.failed': () => 'A file could not be read',
};

function toEvent(row: EventRow, console: string, translation: Translation | undefined): AdminEvent {
  const { type, siteId, ref, conversationId } = row;
  const details = JSON.parse(row.data) as Details;
  const page = {
    'lead.created': 'leads',
    'message.created': 'messages',
    'human.waiting': conversationId ? `live/${conversationId}` : 'live',
    'human.missed': conversationId ? `conversations/${conversationId}` : 'conversations',
    'rating.negative': conversationId ? `conversations/${conversationId}` : 'conversations',
    'question.unanswered': 'gaps',
    'limit.reached': 'overview',
    'model.failing': '',
    'model.recovered': '',
    'prep.finished': 'prep',
    'prep.paused': 'prep',
    'prep.failed': 'prep',
    'crawl.failed': 'knowledge',
    'document.failed': 'knowledge',
  }[type];
  const words = {
    'human.waiting': row.asked,
    'rating.negative': row.reason,
    'question.unanswered': row.question,
  };
  const forProgram = (text: string) => shorten(withoutContact(redactPii(text), row.contact));
  const said = type in words ? words[type as keyof typeof words] : row.message;
  return {
    id: `evt_${row.seq}`,
    type,
    at: row.at,
    siteId,
    siteName: row.siteName,
    summary: SUMMARIES[type](details),
    visitorText: said ? forProgram(said) : null,
    ...(said &&
      translation?.text && {
        visitorTranslation: { lang: translation.lang, text: forProgram(translation.text) },
      }),
    conversationId,
    url: console && siteId ? `${console}/admin/#/sites/${siteId}/${page}` : null,
    ...((type === 'lead.created' || type === 'message.created') && {
      contactId: row.contactId,
      read: row.isRead === 1,
    }),
    ...(type === 'human.waiting' && { stage: row.stage }),
    ...(type === 'rating.negative' && { messageId: row.messageId }),
    ...(type === 'question.unanswered' && { gapId: row.gapId, status: row.status ?? undefined }),
    ...(type.startsWith('prep.') && { runId: ref! }),
    ...(type === 'crawl.failed' && { crawlId: ref! }),
    ...(type === 'document.failed' && { documentId: ref! }),
    ...details,
  };
}

/** What was left as contact is masked too: it can be a messenger ID, which no pattern finds. */
const withoutContact = (text: string, contact: string | null) =>
  contact && contact.length >= 5 ? text.replaceAll(contact, '[contact]') : text;

const shorten = (text: string) => {
  const chars = [...text];
  return chars.length > VISITOR_CHARS ? `${chars.slice(0, VISITOR_CHARS - 1).join('')}…` : text;
};
