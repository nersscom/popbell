import { Hono } from 'hono';
import type { HumanResponse, LiveEvent, OkResponse, SayResponse } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { dataFrame, eventStream } from './sse.ts';
import {
  type Alias,
  badRequest,
  MAX_BODY,
  messageFor,
  powOf,
  readBody,
  text,
  type VisitorInput,
} from './widget-input.ts';

/** A person can take more than the assistant, for example the text of an error message. */
const MAX_MESSAGE_CHARS = 2000;

/** The visitor's side of a conversation with a person. The token says which conversation, never an id in the body. */
export function visitorLiveRoutes(services: Services, input: VisitorInput): Hono {
  const { guard, live, log } = services;
  const { aliasOf, ipHash, visitorOf, storedPage, refuseBlocked, clientIdOf } = input;
  const app = new Hono();

  app.post('/human', async (c) => {
    const body = await readBody(c);
    const { site, session, blocked } = visitorOf(c, body);
    if (body.action === 'leave') {
      guard.admit('action', site, ipHash(c));
      live.leave(session.id);
      return c.json<HumanResponse>({ human: null });
    }
    if (body.action !== 'request') throw badRequest('action must be "request" or "leave"');
    refuseBlocked(blocked);
    const ip = ipHash(c);
    guard.admitMessage(site, session, ip, powOf(body));
    const human = live.request(site, session, storedPage(c, site, body.page), ip);
    return c.json<HumanResponse>({ human });
  });

  app.post('/say', async (c) => {
    const body = await readBody(c);
    const { site, session, blocked } = visitorOf(c, body);
    const clientId = clientIdOf(body);
    const said = text(body.text, MAX_BODY);
    if (!said) throw badRequest('The message is empty');
    const max = Math.max(MAX_MESSAGE_CHARS, site.settings.limits.maxQuestionChars);
    if ([...said].length > max) {
      throw new HttpError(413, 'too_long', `A message can have at most ${max} characters`);
    }
    refuseBlocked(blocked);
    guard.admitMessage(site, session, ipHash(c), powOf(body));
    const page = storedPage(c, site, body.page);
    const message = live.say({ site, session, text: said, clientId, page });
    return c.json<SayResponse>({ message: messageFor(aliasOf(c, site), message) });
  });

  app.post('/typing', async (c) => {
    const { site, session, blocked } = visitorOf(c, await readBody(c));
    guard.admit('live', site, ipHash(c));
    if (!blocked) live.typing(session.id);
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/live', async (c) => {
    const body = await readBody(c);
    const { site, session, blocked } = visitorOf(c, body);
    const ip = ipHash(c);
    guard.admit('live', site, ip);
    const alias = aliasOf(c, site);
    const gone = new AbortController();
    const opts = { after: text(body.after, 64) || null, watch: body.watch === true && !blocked, ipHash: ip };
    const events = live.events(session, opts, gone.signal);
    return eventStream(c, log, events, gone, { frame: (event) => dataFrame(eventFor(alias, event)) });
  });

  return app;
}

const eventFor = (alias: Alias | null, event: LiveEvent): LiveEvent =>
  event.type === 'message' ? { ...event, message: messageFor(alias, event.message) } : event;
