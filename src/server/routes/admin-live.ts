import { Hono } from 'hono';
import type { AdminLive, ChatMessage, LiveDraft, OkResponse } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { SlidingWindow } from '../security/limiter.ts';
import { type AdminEnv, flagField, notFound, readJson, textField } from './admin-input.ts';
import { dataFrame, eventStream } from './sse.ts';

const MAX_REPLY_CHARS = 4000;
const DRAFTS_PER_MINUTE = 10;
/** Milliseconds until a browser opens a broken stream again. */
const RETRY_MS = 2000;

/** The console's side of conversations with visitors. */
export function liveRoutes(services: Services): Hono<AdminEnv> {
  const { chat, db, live, log, sites } = services;
  const app = new Hono<AdminEnv>();
  const drafts = new SlidingWindow(60_000, 1_000);
  /** People for whom a draft is being written. */
  const drafting = new Set<string>();

  const latestMessage = db.prepare('SELECT id FROM messages ORDER BY rowid DESC LIMIT 1');

  app.get('/live', (c) => c.json<AdminLive>(live.overview(c.get('user'))));

  app.put('/live/available', async (c) =>
    c.json<AdminLive>(live.setAvailable(c.get('user'), flagField(await readJson(c), 'on'))),
  );

  app.get('/live/stream', (c) => {
    const gone = new AbortController();
    // A browser that reconnects sends the last id by itself, and gets the messages it missed.
    const after = /^\w{1,64}$/.exec(c.req.header('last-event-id') ?? '')?.[0];
    const start = after ?? (latestMessage.get() as { id: string } | undefined)?.id;
    const events = live.watch(c.get('user'), gone.signal, after);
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
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/conversations/:id/messages', async (c) => {
    const body = await readJson(c);
    const input = {
      text: textField(body, 'text', MAX_REPLY_CHARS),
      clientId: textField(body, 'clientId', 64),
    };
    return c.json<{ message: ChatMessage }>({
      message: live.reply(c.get('user'), c.req.param('id'), input),
    });
  });

  app.post('/conversations/:id/typing', (c) => {
    live.staffTyping(c.get('user'), c.req.param('id'));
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
    const user = c.get('user').id;
    const wait = drafting.has(user) ? 5 : drafts.retryAfter(user, DRAFTS_PER_MINUTE);
    if (wait > 0) throw new HttpError(429, 'rate_limited', 'One draft at a time', { retryAfter: wait });
    drafts.hit(user);
    drafting.add(user);
    try {
      return c.json<LiveDraft>(await chat.draft(site, id));
    } finally {
      drafting.delete(user);
    }
  });

  return app;
}
