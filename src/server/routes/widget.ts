import { type Context, Hono } from 'hono';
import type {
  BootResponse,
  IdentifyResponse,
  OkResponse,
  PageContext,
  SessionResponse,
  StreamEvent,
  SuggestResponse,
  WidgetConfig,
} from '../../shared/api.ts';
import { isReachable } from '../../shared/contact.ts';
import { matchPath } from '../../shared/glob.ts';
import { linkHosts } from '../../shared/hosts.ts';
import { redactPii } from '../../shared/redact.ts';
import { identify } from '../channels/identify.ts';
import { recordSeen } from '../channels/seen.ts';
import { showsInterest } from '../chat/interest.ts';
import { langOfTag } from '../chat/language.ts';
import {
  answerFor,
  contactLeft,
  contactReason,
  listMessages,
  ownMessage,
  withoutRetried,
} from '../chat/store.ts';
import { createWebhook } from '../chat/webhook.ts';
import { HttpError, type Services, type Site } from '../contracts.ts';
import { tx } from '../db/index.ts';
import { noteEvent, noteRating } from '../events.ts';
import { messagesFor } from '../extension/people.ts';
import { type OwnersTexts, ownersTexts } from '../extension/texts.ts';
import { runningAnswer } from '../live/store.ts';
import { newId } from '../security/crypto.ts';
import { identitySecret, readIdentity } from '../security/identity.ts';
import { publicOrigin, visitorOrigin } from '../security/origin.ts';
import { limitBody } from './admin-input.ts';
import { dataFrame, eventStream } from './sse.ts';
import {
  type Alias,
  badRequest,
  createVisitorInput,
  line,
  MAX_BODY,
  messageFor,
  powOf,
  readBody,
  sourcesFor,
  tagOf,
  text,
} from './widget-input.ts';
import { visitorLiveRoutes } from './widget-live.ts';

const HISTORY = 60;
const CONTACTS_PER_SESSION = 5;
const notFound = () => new HttpError(404, 'not_found', 'This message does not exist');

/** The public API of the widget. Every request is a POST without cookies; the token travels in the body. */
export function widgetRoutes(services: Services): Hono {
  const { config, db, log, sites, guard, usage, knowledge, chat, live } = services;
  const input = createVisitorInput(services);
  const { allows, ipHash, aliasOf, channelOf, siteOf, visitorOf, findVisitor, pageOf } = input;
  const webhook = createWebhook(services);
  const app = new Hono();

  // Runs first, so that errors are readable for the pages that are allowed to ask.
  app.use(async (c, next) => {
    c.header('Vary', 'Origin');
    c.header('Cache-Control', 'no-store');
    const origin = visitorOrigin(c);
    if (!sites.list().some((site) => allows(c, site, origin))) throw input.originError();
    c.header('Access-Control-Allow-Origin', origin);
    await next();
  });
  app.use(limitBody(MAX_BODY));

  const isHidden = (site: Site, page: PageContext) =>
    page.url !== '' &&
    site.settings.behavior.hideOn.some((glob) => matchPath(glob, new URL(page.url).pathname));

  function learn(site: Site, page: PageContext) {
    if (site.settings.behavior.autoLearn && page.url && !isHidden(site, page))
      knowledge.noteVisit(site, page.url);
  }

  app.post('/boot', async (c) => {
    const body = await readBody(c);
    const site = siteOf(c, body);
    const ip = ipHash(c);
    guard.admit('boot', site, ip);
    const channel = channelOf(c);
    if (channel) recordSeen(db, site.id, channel);
    const page = pageOf(c, site, body.page);
    learn(site, page);
    const tag = tagOf(body);
    const added = services.extension?.boot?.(site, tag);
    const response: BootResponse = {
      config: {
        ...widgetConfig(
          site,
          isHidden(site, page),
          [publicOrigin(c, config), aliasOf(c, site)?.visited],
          ownersTexts(services.extension, site, tag),
        ),
        staffOnline: live.online(site),
      },
      suggestions: chat.suggest(site, page, langOfTag(tag), tag),
      ...(added?.words && { words: added.words }),
      ...(added?.languages && { languages: added.languages }),
    };
    const token = text(body.token, 300);
    const visitor = findVisitor(token, site.id);
    if (visitor) {
      const messages = withoutRetried(listMessages(db, visitor.session.id, HISTORY));
      const active = messages.find((message) => message.status === 'streaming');
      const alias = aliasOf(c, site);
      response.session = {
        token,
        messages: messagesFor(services, site, messages, 'visitor').map((message) =>
          messageFor(alias, message),
        ),
        activeMessageId: active?.id ?? null,
        human: live.state(visitor.session.id),
      };
    } else response.challenge = guard.challenge(site, ip);
    return c.json(response);
  });

  app.post('/session', async (c) => {
    const body = await readBody(c);
    const site = siteOf(c, body);
    const ip = ipHash(c);
    guard.admit('session', site, ip);
    guard.requirePow(site, ip, powOf(body));
    const session = { id: newId('ses'), siteId: site.id };
    const now = Date.now();
    db.prepare(
      `INSERT INTO sessions (id, site_id, ip_hash, lang, first_page_url, channel, created_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      session.id,
      site.id,
      ip,
      langOfTag(tagOf(body)),
      input.storedPage(c, site, body.page).url || null,
      channelOf(c)?.channel ?? 'web',
      now,
      now,
    );
    return c.json<SessionResponse>({ token: guard.issueToken(session) });
  });

  app.post('/identify', async (c) => {
    const body = await readBody(c);
    const { site, session } = visitorOf(c, body);
    guard.admit('action', site, ipHash(c));
    const user = readIdentity(body.identity, identitySecret(db, config, site.id));
    const own = identify(db, session, user, { fromLink: body.fromLink === true });
    return c.json<IdentifyResponse>({ token: guard.issueToken({ ...own, user: guard.userMark(user.id) }) });
  });

  app.post('/suggest', async (c) => {
    const body = await readBody(c);
    const site = siteOf(c, body);
    guard.admit('action', site, ipHash(c));
    const page = pageOf(c, site, body.page);
    learn(site, page);
    return c.json<SuggestResponse>({
      suggestions: chat.suggest(site, page, langOfTag(tagOf(body)), tagOf(body)),
      hidden: isHidden(site, page),
      staffOnline: live.online(site),
    });
  });

  app.post('/ask', async (c) => {
    const body = await readBody(c);
    const { site, session, blocked } = visitorOf(c, body);
    const ip = ipHash(c);
    const clientId = input.clientIdOf(body);
    const question = text(body.text, MAX_BODY);
    if (!question) throw badRequest('The question is empty');
    const { maxQuestionChars } = site.settings.limits;
    if ([...question].length > maxQuestionChars) {
      throw new HttpError(413, 'too_long', `A question can have at most ${maxQuestionChars} characters`);
    }
    // A retry of the same question continues the first attempt and must not count twice.
    if (answerFor(db, session.id, clientId)) guard.admit('action', site, ip);
    else {
      if (blocked) usage.add(site.id, { blocked: 1 });
      input.refuseBlocked(blocked);
      if (live.state(session.id)) {
        throw new HttpError(409, 'with_human', 'This conversation is with a person now');
      }
      guard.admitQuestion(site, session, ip, powOf(body));
    }
    const page = pageOf(c, site, body.page);
    const asked = { site, session, text: question, clientId, page };
    const { messageId } = chat.ask({ ...asked, lang: tagOf(body), chosen: body.chosen === true });
    return stream(c, site, messageId, false);
  });

  app.post('/resume', async (c) => {
    const body = await readBody(c);
    const { site, session } = visitorOf(c, body);
    guard.admit('action', site, ipHash(c));
    const messageId = text(body.messageId, 64);
    if (ownMessage(db, session.id, messageId)?.role !== 'assistant') throw notFound();
    return stream(c, site, messageId, true);
  });

  app.post('/stop', async (c) => {
    const body = await readBody(c);
    const { site, session } = visitorOf(c, body);
    guard.admit('action', site, ipHash(c));
    chat.stop(session, text(body.messageId, 64));
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/feedback', async (c) => {
    const body = await readBody(c);
    const { site, session } = visitorOf(c, body);
    guard.admit('action', site, ipHash(c));
    const rating = body.rating;
    if (rating !== 1 && rating !== -1 && rating !== null) throw badRequest('rating must be 1, -1 or null');
    const reason = text(body.reason, 500);
    const kept = (site.settings.privacy.redactPii ? redactPii(reason) : reason) || null;
    const messageId = text(body.messageId, 64);
    const before = db
      // What a person wrote is not rated: ratings show how well the assistant answers.
      .prepare(
        'SELECT rating_reason AS reason FROM messages WHERE id = ? AND session_id = ? AND reply_to IS NOT NULL',
      )
      .get(messageId, session.id);
    if (!before) throw notFound();
    tx(db, () => {
      db.prepare('UPDATE messages SET rating = ?, rating_reason = ? WHERE id = ?').run(
        rating,
        kept,
        messageId,
      );
      if (rating === -1) {
        const isReasonNew = kept !== null && kept !== before.reason;
        noteRating(db, { siteId: site.id, conversationId: session.id, messageId, isReasonNew });
      }
    });
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/contact', async (c) => {
    const body = await readBody(c);
    const { site, session, blocked } = visitorOf(c, body);
    guard.admit('action', site, ipHash(c));
    const visitor = db.prepare('SELECT lang, user_name AS name FROM sessions WHERE id = ?').get(session.id);
    const written = text(body.message, 2000);
    const reason = contactReason(db, session.id);
    const contact = {
      id: newId('ct'),
      name: line(body.name, 80) || String(visitor?.name ?? ''),
      contact: line(body.contact, 200),
      // The field below an answer only asks for the contact: what it is about was said before.
      message: written || (reason?.question ?? ''),
      lead: reason?.interested === true || showsInterest(written),
      pageUrl: input.storedPage(c, site, body.page).url || null,
      conversationId: session.id,
      createdAt: Date.now(),
    };
    if (!contact.contact) throw badRequest('contact is required');
    if (!written && !isReachable(contact.contact)) throw badRequest('contact is too short');
    const sent = db.prepare('SELECT count(*) AS n FROM contacts WHERE session_id = ?').get(session.id)!;
    if (blocked || Number(sent.n) >= CONTACTS_PER_SESSION) {
      throw new HttpError(429, 'rate_limited', 'We already have your messages', { retryAfter: 3600 });
    }
    tx(db, () => {
      db.prepare(
        `INSERT INTO contacts (id, site_id, session_id, name, contact, message, page_url, lead, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        contact.id,
        site.id,
        session.id,
        contact.name,
        contact.contact,
        contact.message,
        contact.pageUrl,
        Number(contact.lead),
        contact.createdAt,
      );
      contactLeft(db, session.id);
      const { id: ref, lead, conversationId } = contact;
      noteEvent(db, lead ? 'lead.created' : 'message.created', { siteId: site.id, ref, conversationId });
    });
    live.contactsChanged(site.id, contact.lead ? 'lead' : 'message');
    webhook.contactCreated(site, contact, visitor?.lang === 'zh' ? 'zh' : 'en');
    return c.json<OkResponse>({ ok: true });
  });

  app.post('/reset', async (c) => {
    const body = await readBody(c);
    const { site, session, blocked, signedIn } = visitorOf(c, body);
    guard.admit('action', site, ipHash(c));
    // The block of a signed-in user is kept with their conversations: without them it would be gone.
    input.refuseBlocked(blocked && signedIn);
    const answer = runningAnswer(db, session.id);
    if (answer) chat.stop(session, answer);
    db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
    // Other tabs and the console may still show it.
    live.leave(session.id);
    return c.json<OkResponse>({ ok: true });
  });

  /** When the visitor leaves, only this reader stops; the answer is still written. */
  function stream(c: Context, site: Site, messageId: string, resume: boolean): Response {
    const alias = aliasOf(c, site);
    const gone = new AbortController();
    const events = chat.events(messageId, { resume }, gone.signal);
    const frame = (event: StreamEvent) => dataFrame(eventFor(alias, withLanguages(site, event)));
    return eventStream(c, log, events, gone, { frame });
  }

  /** An answer that is still being written brings its languages along. One from the database does not. */
  function withLanguages(site: Site, event: StreamEvent): StreamEvent {
    if ((event.type !== 'done' && event.type !== 'snapshot') || event.message.lang) return event;
    const [message = event.message] = messagesFor(services, site, [event.message], 'visitor');
    return { ...event, message };
  }

  app.route('/', visitorLiveRoutes(services, input));
  return app;
}

function widgetConfig(
  site: Site,
  hidden: boolean,
  own: (string | undefined)[],
  owners: OwnersTexts,
): Omit<WidgetConfig, 'staffOnline'> {
  const { appearance, behavior, limits } = site.settings;
  const { subtitle, welcome, launcherLabel } = appearance;
  // Not the title, which is a name, and not the disclosure, whose wording may be prescribed.
  const { person, lead, ...lines } = owners.lines({
    ...{ subtitle, welcome, launcherLabel },
    ...{ person: behavior.handoff.text, lead: behavior.leads.text },
  });
  return {
    siteId: site.id,
    siteName: site.name,
    appearance: { ...appearance, ...lines },
    selectionAsk: behavior.selectionAsk,
    proactive: behavior.proactive,
    hidden,
    handoff: { ...behavior.handoff, text: person },
    leadText: lead,
    maxQuestionChars: limits.maxQuestionChars,
    linkHosts: linkHosts(site, own),
  };
}

function eventFor(alias: Alias | null, event: StreamEvent): StreamEvent {
  if (!alias) return event;
  if (event.type === 'sources') return { ...event, sources: sourcesFor(alias, event.sources) };
  if (event.type === 'meta') return { ...event, userMessage: messageFor(alias, event.userMessage) };
  if (event.type === 'snapshot' || event.type === 'done') {
    return { ...event, message: messageFor(alias, event.message) };
  }
  return event;
}
