import { Hono } from 'hono';
import type { AdminLive, ChatMessage, LiveDraft, OkResponse } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { awaitPeople, within } from '../extension/people.ts';
import { SlidingWindow } from '../security/limiter.ts';
import { noteConsoleLanguage } from '../team-language.ts';
import { type AdminContext, type AdminEnv, flagField, notFound, readJson, textField } from './admin-input.ts';
import { dataFrame, eventStream } from './sse.ts';

const MAX_REPLY_CHARS = 4000;
/** A translation can be longer than what staff wrote. */
const MAX_CONFIRMED_CHARS = 6 * MAX_REPLY_CHARS;
const DRAFTS_PER_MINUTE = 10;
/** A draft in another language is better than none. */
const DRAFT_TRANSLATION_MS = 20_000;
/** Milliseconds until a browser opens a broken stream again. */
const RETRY_MS = 2000;

/** The console's side of conversations with visitors. */
export function liveRoutes(services: Services): Hono<AdminEnv> {
  const { chat, db, live, log, sites } = services;
  const app = new Hono<AdminEnv>();
  const drafts = new SlidingWindow(60_000, 1_000);
  /** People and API keys for whom a draft is being written. */
  const drafting = new Set<string>();

  /**
   * A program that asks now and then has no open stream, and its conversations would end at once. What only somebody
   * on duty does counts as being there. Reading does not: a program that collects numbers answers nobody.
   */
  const present = (c: AdminContext) => {
    if (c.get('key')) live.seen(c.get('user'));
  };

  const latestMessage = db.prepare('SELECT id FROM messages ORDER BY rowid DESC LIMIT 1');

  app.get('/live', (c) => c.json<AdminLive>(live.overview(c.get('user'))));

  app.put('/live/available', async (c) => {
    const on = flagField(await readJson(c), 'on');
    if (on) present(c);
    return c.json<AdminLive>(live.setAvailable(c.get('user'), on));
  });

  app.get('/live/stream', (c) => {
    const gone = new AbortController();
    const reads = c.req.query('lang');
    if (!c.get('key') && (reads === 'zh' || reads === 'en')) noteConsoleLanguage(db, c.get('user'), reads);
    // A browser that reconnects sends the last id by itself, and gets the messages it missed.
    const after = /^\w{1,64}$/.exec(c.req.header('last-event-id') ?? '')?.[0];
    const start = after ?? (latestMessage.get() as { id: string } | undefined)?.id;
    const events = live.watch(c.get('user'), gone.signal, after, c.get('key')?.id);
    let head = `retry: ${RETRY_MS}\n${start ? `id: ${start}\n` : ''}`;
    return eventStream(c, log, events, gone, {
      frame(event) {
        const id = event.type === 'message' ? `id: ${event.message.id}\n` : '';
        const frame = head + id + dataFrame(event);
        head = '';
        return frame;
      },
      mayStay: c.get('stillAllowed'),
    });
  });

  app.post('/conversations/:id/claim', (c) => {
    live.claim(c.get('user'), c.req.param('id'));
    present(c);
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/conversations/:id/messages', async (c) => {
    const body = await readJson(c);
    const input = {
      text: textField(body, 'text', MAX_REPLY_CHARS),
      clientId: textField(body, 'clientId', 64),
      confirmed: body.confirmed == null ? null : textField(body, 'confirmed', MAX_CONFIRMED_CHARS),
      mayStill: c.get('stillAllowed'),
    };
    const message = await live.write(c.get('user'), c.req.param('id'), input);
    present(c);
    return c.json<{ message: ChatMessage }>({ message });
  });

  app.post('/conversations/:id/typing', (c) => {
    live.staffTyping(c.get('user'), c.req.param('id'));
    present(c);
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/conversations/:id/release', (c) => {
    live.release(c.get('user'), c.req.param('id'));
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/conversations/:id/draft', async (c) => {
    const id = c.req.param('id');
    const row = db.prepare('SELECT site_id AS siteId FROM sessions WHERE id = ?').get(id) as
      | { siteId: string }
      | undefined;
    const site = row && sites.get(row.siteId);
    if (!site) throw notFound('conversation');
    // A key counts for itself, so that it does not hold up the person who made it.
    const who = c.get('key')?.id ?? c.get('user').id;
    const wait = drafting.has(who) ? 5 : drafts.retryAfter(who, DRAFTS_PER_MINUTE);
    if (wait > 0) throw new HttpError(429, 'rate_limited', 'One draft at a time', { retryAfter: wait });
    drafts.hit(who);
    drafting.add(who);
    try {
      const draft = await chat.draft(site, id);
      const translating = draft.text
        ? awaitPeople(services, (people) => people.draft?.(site, id, draft))
        : null;
      return c.json<LiveDraft>((translating && (await within(DRAFT_TRANSLATION_MS, translating))) ?? draft);
    } finally {
      drafting.delete(who);
    }
  });

  return app;
}
