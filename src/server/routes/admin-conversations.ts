import { Hono } from 'hono';
import type { AdminContact, AdminConversation, AdminGap, OkResponse, Page } from '../../shared/api.ts';
import { listMessages } from '../chat/store.ts';
import type { Services } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { insertFaq } from './admin-faqs.ts';
import {
  type AdminEnv,
  choice,
  flagField,
  notFound,
  numberQuery,
  readJson,
  searchPattern,
  siteParam,
  textField,
} from './admin-input.ts';

const GAP_STATES = ['open', 'resolved', 'ignored'] as const;

const SESSION_COLUMNS = `s.id, s.created_at AS startedAt, s.last_active_at AS lastActiveAt, s.blocked,
  (SELECT count(*) FROM messages WHERE session_id = s.id AND mode IS NOT 'notice') AS messages,
  (SELECT count(*) FROM messages WHERE session_id = s.id AND answered = 0) AS unanswered,
  (SELECT count(*) FROM messages WHERE session_id = s.id AND rating = -1) AS negative,
  EXISTS (SELECT 1 FROM messages WHERE session_id = s.id AND interest = 1) AS interested,
  coalesce((SELECT text FROM messages WHERE session_id = s.id AND role = 'user'
            ORDER BY created_at, rowid LIMIT 1), '') AS firstQuestion,
  s.first_page_url AS firstPageUrl, s.channel, s.user_id AS userId, s.user_name AS userName,
  (SELECT json_group_array(DISTINCT author) FROM messages
   WHERE session_id = s.id AND mode = 'human' AND author IS NOT NULL) AS staff`;

type SessionRow = Omit<AdminConversation, 'blocked' | 'interested' | 'staff' | 'user'> & {
  interested: number;
  blocked: number;
  staff: string;
  userId: string | null;
  userName: string | null;
};
const toConversation = ({ userId, userName, ...row }: SessionRow): AdminConversation => ({
  ...row,
  interested: row.interested === 1,
  blocked: row.blocked === 1,
  staff: JSON.parse(row.staff),
  user: userId === null ? null : { id: userId, name: userName ?? '' },
});

export const CONVERSATION_FILTERS = ['all', 'unanswered', 'negative', 'interested'] as const;
/** What at least one message `m` of the conversation has. */
export const CONVERSATIONS_WITH: Record<(typeof CONVERSATION_FILTERS)[number], string> = {
  all: "m.mode IS NOT 'notice'",
  unanswered: 'm.answered = 0',
  negative: 'm.rating = -1',
  interested: 'm.interest = 1',
};
export const CONTACT_KINDS = ['all', 'leads', 'messages'] as const;

export function listGaps(db: Db, siteId: string, status: AdminGap['status'], limit: number): AdminGap[] {
  return db
    .prepare(
      `SELECT id, question, count, last_at AS lastAt, page_url AS pageUrl, status FROM gaps
       WHERE site_id = ? AND status = ? ORDER BY count DESC, last_at DESC LIMIT ?`,
    )
    .all(siteId, status, limit) as unknown as AdminGap[];
}

export function conversationRoutes(services: Services): Hono<AdminEnv> {
  const { db, knowledge, live } = services;
  const app = new Hono<AdminEnv>();

  // ------------------------------------------------------------- conversations

  const findConversation = (id: string): AdminConversation => {
    const row = db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions s WHERE s.id = ?`).get(id) as
      | SessionRow
      | undefined;
    if (!row) throw notFound('conversation');
    return toConversation(row);
  };

  app.get('/sites/:id/conversations', (c) => {
    const { id } = siteParam(c, services);
    const filter = choice(c.req.query('filter') || 'all', 'filter', CONVERSATION_FILTERS);
    const pattern = searchPattern(c);
    const has = (condition: string) =>
      `EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND ${condition})`;
    const where = [
      's.site_id = ?1',
      // A visitor who only asked for a person and left again has said nothing yet.
      has(CONVERSATIONS_WITH[filter]),
      ...(pattern
        ? [
            `(${has("m.mode IS NOT 'notice' AND m.text LIKE ?2 ESCAPE '\\'")}
              OR s.user_id LIKE ?2 ESCAPE '\\' OR s.user_name LIKE ?2 ESCAPE '\\')`,
          ]
        : []),
    ].join(' AND ');
    const args = pattern ? [id, pattern] : [id];
    const rows = db
      .prepare(
        `SELECT ${SESSION_COLUMNS} FROM sessions s WHERE ${where}
         ORDER BY s.last_active_at DESC, s.id LIMIT ? OFFSET ?`,
      )
      .all(
        ...args,
        numberQuery(c, 'limit', 50, 1, 200),
        numberQuery(c, 'offset', 0, 0, 1e9),
      ) as unknown as SessionRow[];
    const { total } = db.prepare(`SELECT count(*) AS total FROM sessions s WHERE ${where}`).get(...args) as {
      total: number;
    };
    return c.json<Page<AdminConversation>>({ items: rows.map(toConversation), total });
  });

  app.get('/conversations/:id', (c) => {
    const conversation = findConversation(c.req.param('id'));
    return c.json({ ...conversation, items: listMessages(db, conversation.id, 1000) });
  });

  app.patch('/conversations/:id', async (c) => {
    const { id } = findConversation(c.req.param('id'));
    const blocked = flagField(await readJson(c), 'blocked');
    // A signed-in user is blocked as a person, in every conversation.
    const changed = db
      .prepare(
        `UPDATE sessions SET blocked = ?1
         WHERE id = ?2 OR (site_id, user_id) = (SELECT site_id, user_id FROM sessions WHERE id = ?2) RETURNING id`,
      )
      .all(blocked ? 1 : 0, id) as { id: string }[];
    if (blocked) for (const conversation of changed) live.leave(conversation.id);
    return c.json(findConversation(id));
  });

  app.delete('/conversations/:id', (c) => {
    const { id } = findConversation(c.req.param('id'));
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    // The visitor and other consoles may still have it open.
    live.leave(id);
    return c.json<OkResponse>({ ok: true });
  });

  // ------------------------------------------------------------- knowledge gaps

  const findGap = (id: string) => {
    const row = db
      .prepare(
        `SELECT id, site_id AS siteId, question, count, last_at AS lastAt, page_url AS pageUrl, status
         FROM gaps WHERE id = ?`,
      )
      .get(id) as (AdminGap & { siteId: string }) | undefined;
    if (!row) throw notFound('question');
    const { siteId, ...gap } = row;
    return { siteId, gap };
  };
  const setGapStatus = db.prepare('UPDATE gaps SET status = ? WHERE id = ?');

  app.get('/sites/:id/gaps', (c) => {
    const { id } = siteParam(c, services);
    return c.json(listGaps(db, id, choice(c.req.query('status') || 'open', 'status', GAP_STATES), 500));
  });
  app.patch('/gaps/:id', async (c) => {
    const { gap } = findGap(c.req.param('id'));
    const status = choice((await readJson(c)).status, 'status', GAP_STATES);
    setGapStatus.run(status, gap.id);
    return c.json<AdminGap>({ ...gap, status });
  });
  app.post('/gaps/:id/answer', async (c) => {
    const { siteId, gap } = findGap(c.req.param('id'));
    const answer = textField(await readJson(c), 'answer', 10_000);
    const faq = tx(db, () => {
      setGapStatus.run('resolved', gap.id);
      return insertFaq(db, siteId, { question: gap.question, answer, variants: [] });
    });
    knowledge.bumpVersion(siteId);
    return c.json(faq, 201);
  });

  // ------------------------------------------------------------- contact messages

  const listContacts = (condition: string, ...values: (string | number)[]): AdminContact[] => {
    const rows = db
      .prepare(
        `SELECT id, name, contact, message, page_url AS pageUrl, session_id AS conversationId, lead, read,
                created_at AS createdAt
         FROM contacts WHERE ${condition} ORDER BY created_at DESC, id LIMIT 1000`,
      )
      .all(...values) as unknown as (Omit<AdminContact, 'lead' | 'read'> & { lead: number; read: number })[];
    return rows.map((row) => ({ ...row, lead: row.lead === 1, read: row.read === 1 }));
  };
  /** Colleagues who have the list open see it as well. */
  const contactChanged = (row: Record<string, unknown> | undefined): void => {
    if (!row) throw notFound('message');
    live.contactsChanged(String(row.site_id));
  };

  app.get('/sites/:id/contacts', (c) => {
    const { id } = siteParam(c, services);
    const kind = choice(c.req.query('kind') || 'all', 'kind', CONTACT_KINDS);
    return c.json(
      kind === 'all'
        ? listContacts('site_id = ?', id)
        : listContacts('site_id = ? AND lead = ?', id, Number(kind === 'leads')),
    );
  });
  app.patch('/contacts/:id', async (c) => {
    const id = c.req.param('id');
    const read = flagField(await readJson(c), 'read');
    contactChanged(
      db.prepare('UPDATE contacts SET read = ? WHERE id = ? RETURNING site_id').get(Number(read), id),
    );
    return c.json(listContacts('id = ?', id)[0]!);
  });
  app.delete('/contacts/:id', (c) => {
    contactChanged(db.prepare('DELETE FROM contacts WHERE id = ? RETURNING site_id').get(c.req.param('id')));
    return c.json<OkResponse>({ ok: true });
  });
  return app;
}
