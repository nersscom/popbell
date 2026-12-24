import { Hono } from 'hono';
import type {
  AdminContact,
  AdminConversation,
  AdminConversationDetail,
  AdminGap,
  OkResponse,
  Page,
} from '../../shared/api.ts';
import { listMessages } from '../chat/store.ts';
import { HttpError, type Services, type Site } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { askPeople, messagesFor, translationsOf } from '../extension/people.ts';
import { insertFaq } from './admin-faqs.ts';
import {
  type AdminEnv,
  choice,
  daysQuery,
  flagField,
  notFound,
  numberQuery,
  pageQuery,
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
  (SELECT id FROM messages WHERE session_id = s.id AND role = 'user'
   ORDER BY created_at, rowid LIMIT 1) AS firstId, s.site_id AS siteId,
  s.first_page_url AS firstPageUrl, s.channel, s.user_id AS userId, s.user_name AS userName,
  (SELECT json_group_array(DISTINCT author) FROM messages
   WHERE session_id = s.id AND mode = 'human' AND author IS NOT NULL) AS staff`;

type SessionRow = Omit<AdminConversation, 'blocked' | 'interested' | 'staff' | 'user'> & {
  firstId: string | null;
  siteId: string;
  interested: number;
  blocked: number;
  staff: string;
  userId: string | null;
  userName: string | null;
};
const toConversation = ({
  userId,
  userName,
  firstId: _first,
  siteId: _site,
  ...row
}: SessionRow): AdminConversation => ({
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

export function listGaps(
  db: Db,
  siteId: string,
  status: AdminGap['status'],
  limit: number,
  offset = 0,
): AdminGap[] {
  return db
    .prepare(
      `SELECT id, question, count, last_at AS lastAt, page_url AS pageUrl, status FROM gaps
       WHERE site_id = ? AND status = ? ORDER BY count DESC, last_at DESC, id LIMIT ? OFFSET ?`,
    )
    .all(siteId, status, limit, offset) as unknown as AdminGap[];
}

export function conversationRoutes(services: Services): Hono<AdminEnv> {
  const { db, knowledge, live } = services;
  const app = new Hono<AdminEnv>();

  // ------------------------------------------------------------- conversations

  const shown = (rows: SessionRow[]): AdminConversation[] => {
    const translated = translationsOf(
      services,
      rows.map(({ firstId }) => firstId),
    );
    return rows.map((row) => {
      const translation = translated.get(row.firstId ?? '')?.translation;
      return { ...toConversation(row), ...(translation && { translation }) };
    });
  };
  const findRow = (id: string): SessionRow => {
    const row = db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions s WHERE s.id = ?`).get(id) as
      | SessionRow
      | undefined;
    if (!row) throw notFound('conversation');
    return row;
  };
  const findConversation = (id: string): AdminConversation => shown([findRow(id)])[0]!;

  app.get('/sites/:id/conversations', (c) => {
    const { id } = siteParam(c, services);
    const filter = choice(c.req.query('filter') || 'all', 'filter', CONVERSATION_FILTERS);
    const pattern = searchPattern(c);
    const { since, until } = daysQuery(c);
    const has = (condition: string) =>
      `EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND ${condition})`;
    const where = [
      's.site_id = ?1',
      // A visitor who only asked for a person and left again has said nothing yet.
      has(`${CONVERSATIONS_WITH[filter]} AND m.created_at >= ?2 AND m.created_at < ?3`),
      ...(pattern
        ? [
            `(${has("m.mode IS NOT 'notice' AND m.text LIKE ?4 ESCAPE '\\'")}
              OR s.user_id LIKE ?4 ESCAPE '\\' OR s.user_name LIKE ?4 ESCAPE '\\')`,
          ]
        : []),
    ].join(' AND ');
    const args = [id, since, until, ...(pattern ? [pattern] : [])];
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
    return c.json<Page<AdminConversation>>({ items: shown(rows), total });
  });

  app.get('/conversations/:id', (c) => {
    const row = findRow(c.req.param('id'));
    const conversation = shown([row])[0]!;
    const site = services.sites.get(row.siteId);
    const rows = db
      .prepare(
        `SELECT id, rating_reason AS reason FROM messages
         WHERE session_id = ? AND rating IS NOT NULL AND rating_reason IS NOT NULL`,
      )
      .all(conversation.id) as { id: string; reason: string }[];
    const reasons = new Map(rows.map(({ id, reason }) => [id, reason]));
    const messages = listMessages(db, conversation.id, 1000);
    const items = (site ? messagesFor(services, site, messages, 'team') : messages).map((message) => {
      const ratingReason = reasons.get(message.id);
      return ratingReason ? { ...message, ratingReason } : message;
    });
    return c.json<AdminConversationDetail>({ ...conversation, items });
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
  const gapsFor = (site: Site | null, gaps: AdminGap[]): AdminGap[] =>
    site ? askPeople(services, (people) => people.gaps?.(site, gaps), gaps) : gaps;
  const setGapStatus = db.prepare('UPDATE gaps SET status = ? WHERE id = ?');

  app.get('/sites/:id/gaps', (c) => {
    const site = siteParam(c, services);
    const { id } = site;
    const status = choice(c.req.query('status') || 'open', 'status', GAP_STATES);
    const page = pageQuery(c);
    if (!page) return c.json<AdminGap[]>(gapsFor(site, listGaps(db, id, status, 500)));
    const { total } = db
      .prepare('SELECT count(*) AS total FROM gaps WHERE site_id = ? AND status = ?')
      .get(id, status) as { total: number };
    const items = gapsFor(site, listGaps(db, id, status, page.limit, page.offset));
    return c.json<Page<AdminGap>>({ items, total });
  });
  app.patch('/gaps/:id', async (c) => {
    const { gap, siteId } = findGap(c.req.param('id'));
    const status = choice((await readJson(c)).status, 'status', GAP_STATES);
    setGapStatus.run(status, gap.id);
    return c.json<AdminGap>(gapsFor(services.sites.get(siteId), [{ ...gap, status }])[0]!);
  });
  app.post('/gaps/:id/answer', async (c) => {
    const answer = textField(await readJson(c), 'answer', 10_000);
    const { siteId, gap } = findGap(c.req.param('id'));
    // A request that is sent again would make a second entry for the same question.
    if (gap.status === 'resolved') {
      throw new HttpError(409, 'conflict', 'This question is resolved already. Change its FAQ entry instead');
    }
    const faq = tx(db, () => {
      setGapStatus.run('resolved', gap.id);
      return insertFaq(db, siteId, { question: gap.question, answer, variants: [] });
    });
    knowledge.bumpVersion(siteId);
    return c.json(faq, 201);
  });

  // ------------------------------------------------------------- contact messages

  const contactsFor = (site: Site | null, contacts: AdminContact[]): AdminContact[] =>
    site ? askPeople(services, (people) => people.contacts?.(site, contacts), contacts) : contacts;
  const listContacts = (
    condition: string,
    values: (string | number)[],
    { limit, offset } = { limit: 1000, offset: 0 },
  ): AdminContact[] => {
    const rows = db
      .prepare(
        `SELECT id, name, contact, message, page_url AS pageUrl, session_id AS conversationId, lead, read,
                created_at AS createdAt
         FROM contacts WHERE ${condition} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`,
      )
      .all(...values, limit, offset) as unknown as (Omit<AdminContact, 'lead' | 'read'> & {
      lead: number;
      read: number;
    })[];
    return rows.map((row) => ({ ...row, lead: row.lead === 1, read: row.read === 1 }));
  };
  /** Colleagues who have the list open see it as well. */
  const contactChanged = (row: Record<string, unknown> | undefined): Site | null => {
    if (!row) throw notFound('message');
    const siteId = String(row.site_id);
    live.contactsChanged(siteId);
    return services.sites.get(siteId);
  };

  app.get('/sites/:id/contacts', (c) => {
    const site = siteParam(c, services);
    const { id } = site;
    const kind = choice(c.req.query('kind') || 'all', 'kind', CONTACT_KINDS);
    const { since, until } = daysQuery(c);
    const condition = `site_id = ? AND created_at >= ? AND created_at < ?${kind === 'all' ? '' : ' AND lead = ?'}`;
    const values = [id, since, until, ...(kind === 'all' ? [] : [Number(kind === 'leads')])];
    const page = pageQuery(c);
    if (!page) return c.json<AdminContact[]>(contactsFor(site, listContacts(condition, values)));
    const { total } = db
      .prepare(`SELECT count(*) AS total FROM contacts WHERE ${condition}`)
      .get(...values) as { total: number };
    const items = contactsFor(site, listContacts(condition, values, page));
    return c.json<Page<AdminContact>>({ items, total });
  });
  app.patch('/contacts/:id', async (c) => {
    const id = c.req.param('id');
    const read = flagField(await readJson(c), 'read');
    const site = contactChanged(
      db.prepare('UPDATE contacts SET read = ? WHERE id = ? RETURNING site_id').get(Number(read), id),
    );
    return c.json(contactsFor(site, listContacts('id = ?', [id]))[0]!);
  });
  app.delete('/contacts/:id', (c) => {
    contactChanged(db.prepare('DELETE FROM contacts WHERE id = ? RETURNING site_id').get(c.req.param('id')));
    return c.json<OkResponse>({ ok: true });
  });
  return app;
}
