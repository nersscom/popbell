/**
 * A fake Popbell server plus a host site on another origin, for driving the widget in a real browser.
 * It follows src/shared/api.ts, checks the proof of work and keeps generating when the client goes away.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { targets } from '../../../scripts/build.mjs';
import type {
  ApiError,
  AskRequest,
  BootRequest,
  BootResponse,
  ChatMessage,
  ContactRequest,
  ErrorCode,
  FeedbackRequest,
  HumanRequest,
  HumanState,
  Lang,
  LiveEvent,
  LiveRequest,
  NoticeCode,
  PageContext,
  SayRequest,
  SessionRequest,
  SiteSettings,
  StreamEvent,
  Suggestion,
} from '../../../src/shared/api.ts';
import { DEFAULT_SETTINGS } from '../../../src/shared/api.ts';
import { PAGES, replyTo, SITE_NAME } from './content.ts';
import { renderHost } from './hosts.ts';

const ours = (tag: string): Lang => (tag.startsWith('zh') ? 'zh' : 'en');

const POW_BITS = 14;

/** Union of all /v1 request bodies, as far as the fake server and the tests look at them. */
type RequestBody = BootRequest &
  SessionRequest &
  AskRequest &
  FeedbackRequest &
  ContactRequest &
  HumanRequest &
  SayRequest &
  LiveRequest;

interface Conversation {
  messages: ChatMessage[];
  human: HumanState | null;
  /** Open /v1/live streams. */
  live: Set<ServerResponse>;
}

/** Plays the staff in the newest conversation. */
export interface Staff {
  online: boolean;
  /** Visitors before the next one who asks. */
  ahead: number;
  advance(ahead: number): void;
  join(name: string): void;
  say(text: string): ChatMessage;
  /** The translation of a message that is there already. */
  translate(message: ChatMessage, translation: { lang: string; text: string }): void;
  type(): void;
  leave(): void;
  /** Nobody took the conversation in time. */
  miss(): void;
  /** Open connections to /v1/live. */
  connections(): number;
  /** Breaks them, as a lost network does. */
  cut(): void;
}

interface Answer {
  message: ChatMessage;
  listeners: Set<(event: StreamEvent) => void>;
  stopped: boolean;
}

export interface Harness {
  /** Origin of the widget server. */
  api: string;
  /** Origin of the host site. */
  site: string;
  calls: { path: string; body: RequestBody }[];
  /** Milliseconds between two pieces of an answer. */
  pace: number;
  /**
   * What an answer waits for: before the server says anything, before the sources, before the first word and in the
   * middle of the text. `say` holds back messages to staff.
   */
  hold: Partial<Record<'ask' | 'sources' | 'text' | 'middle' | 'say', Promise<void>>>;
  appearance: Partial<SiteSettings['appearance']>;
  handoff: Partial<SiteSettings['behavior']['handoff']>;
  /** Messages to staff need a solved challenge, as they do when they come at an automated pace. */
  wary: boolean;
  down: boolean;
  /** Words and languages that an add-on brings, for a tag. */
  words: (tag: string) => Pick<BootResponse, 'words' | 'languages'>;
  /** What the next answers have in place of their own. */
  reply: Partial<ChatMessage>;
  /** Origin of the cited pages. Empty for the website itself. */
  elsewhere: string;
  staff: Staff;
  /** Breaks the connections of answers in the making. */
  cut(): void;
  /** Deletes all conversations, as staff can do in the console. */
  forget(): void;
  close(): Promise<void>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (server: Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );

export async function startHarness(): Promise<Harness> {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const built = await esbuild.build({
    ...targets.widget,
    absWorkingDir: root,
    write: false,
  } as esbuild.BuildOptions);
  const script = built.outputFiles![0]!.contents;

  const sessions = new Map<string, Conversation>();
  const answers = new Map<string, Answer>();
  const byClientId = new Map<string, string>();
  const streams = new Set<ServerResponse>();
  let limitedUntil = 0;

  const harness: Harness = {
    api: '',
    site: '',
    calls: [],
    pace: 24,
    hold: {},
    appearance: {},
    handoff: {},
    wary: false,
    down: false,
    words: () => ({}),
    reply: {},
    elsewhere: '',
    staff: {
      online: false,
      ahead: 0,
      advance: (ahead) => {
        const { human } = newest();
        if (human?.stage === 'waiting') setHuman(newest(), { ...human, position: ahead + 1 });
      },
      join(agent) {
        const conversation = newest();
        notice(conversation, 'human.joined', agent);
        setHuman(conversation, { stage: 'active', since: Date.now(), agent });
      },
      say(text) {
        const { human } = newest();
        const author = human?.stage === 'active' ? human.agent : 'Staff';
        return write(newest(), { role: 'assistant', text, mode: 'human', author });
      },
      translate(message, { lang, text }) {
        // As the real server does it: what the visitor reads comes first.
        message.translation = { lang: message.lang ?? 'zh', text: message.text, state: 'ok' };
        Object.assign(message, { lang, text });
        tell(newest(), { type: 'message', message });
      },
      type: () => tell(newest(), { type: 'typing' }),
      leave: () => finish(newest(), 'human.left'),
      miss: () => finish(newest(), 'human.missed'),
      connections: () => Array.from(sessions.values()).reduce((sum, { live }) => sum + live.size, 0),
      cut() {
        for (const { live } of sessions.values()) for (const res of live) res.destroy();
      },
    },
    cut() {
      for (const res of streams) res.destroy();
    },
    forget() {
      harness.staff.cut();
      sessions.clear();
    },
    close: async () => {
      for (const server of [apiServer, siteServer]) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  };

  const newest = () => Array.from(sessions.values()).pop()!;
  const tell = ({ live }: Conversation, event: LiveEvent) => {
    for (const res of live) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const setHuman = (conversation: Conversation, human: HumanState | null) => {
    conversation.human = human;
    tell(conversation, { type: 'state', human });
    if (!human) for (const res of conversation.live) res.end();
  };
  const write = (
    conversation: Conversation,
    message: Pick<ChatMessage, 'role' | 'text' | 'mode' | 'author'>,
    page?: { url: string; title: string },
  ): ChatMessage => {
    const place = { createdAt: Date.now(), pageUrl: page?.url ?? null, pageTitle: page?.title ?? null };
    const full: ChatMessage = { ...message, ...place, id: `h-${randomUUID()}`, status: 'done' };
    conversation.messages.push(full);
    tell(conversation, { type: 'message', message: full });
    return full;
  };
  const notice = (conversation: Conversation, text: NoticeCode, author?: string) =>
    write(conversation, { role: 'assistant', text, mode: 'notice', ...(author && { author }) });
  const finish = (conversation: Conversation, text: NoticeCode) => {
    notice(conversation, text);
    setHuman(conversation, null);
  };

  const suggestionsFor = ({ url, headings }: PageContext, lang: Lang): Suggestion[] => {
    const path = new URL(url).pathname.replace(/^\/[^/]+(?=\/)/, '');
    const page = PAGES[lang][path];
    const starter =
      lang === 'zh'
        ? ['怎么联系你们？', '数据存放在哪里？']
        : ['How do I contact you?', 'Where is my data stored?'];
    return [
      // Of a page that the server has not read, it knows only what the browser says.
      ...(page?.suggestions ?? headings?.slice(0, 1) ?? []).map((text) => ({ text, kind: 'page' as const })),
      ...starter.map((text) => ({ text, kind: 'starter' as const })),
    ];
  };

  const generate = async (answer: Answer, question: string, lang: Lang, base: string) => {
    const { message } = answer;
    const emit = (event: StreamEvent) => {
      for (const fn of answer.listeners) fn(structuredClone(event));
    };
    const reply = { ...replyTo(question, lang, base), ...harness.reply };
    const { hold } = harness;
    emit({ type: 'status', stage: 'searching' });
    await wait(harness.pace * 10);
    await hold.sources;
    if (/upstream/.test(question)) {
      message.status = 'error';
      emit({ type: 'error', code: 'upstream_error', message: 'provider failed' });
      return;
    }
    message.sources = reply.sources;
    emit({ type: 'sources', sources: reply.sources });
    emit({ type: 'status', stage: 'writing' });
    await wait(harness.pace * 14);
    await hold.text;
    // Uneven pieces, as providers send them.
    for (let i = 0; i < reply.text.length && !answer.stopped; ) {
      const size = 1 + ((i * 7) % (lang === 'zh' ? 5 : 11));
      const text = reply.text.slice(i, i + size);
      message.text += text;
      emit({ type: 'delta', text });
      i += size;
      if (i > reply.text.length / 2) await hold.middle;
      await wait(harness.pace * (i % 5 === 0 ? 3 : 1));
    }
    message.status = answer.stopped ? 'stopped' : 'done';
    message.mode = 'llm';
    message.answered = reply.answered ?? true;
    if (/person|人工/.test(question)) message.offerHuman = true;
    if (/price|多少钱|\d{11}/.test(question)) message.offerContact = true;
    message.followups = reply.followups ?? [];
    message.rating = null;
    Object.assign(message, harness.reply);
    const contact = question.match(/\d{11}/)?.[0];
    emit({ type: 'done', message, ...(contact && { contact }) });
  };

  const stream = (res: ServerResponse, answer: Answer, first: StreamEvent[], dropAfter = 0) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    let deltas = 0;
    const send = (event: StreamEvent) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'done' || event.type === 'error') res.end();
      if (dropAfter && event.type === 'delta' && ++deltas === dropAfter) res.destroy();
    };
    res.write(': ping\n\n');
    first.forEach(send);
    if (answer.message.status !== 'streaming') {
      send({ type: 'done', message: answer.message });
      return;
    }
    answer.listeners.add(send);
    streams.add(res);
    res.on('close', () => {
      answer.listeners.delete(send);
      streams.delete(res);
    });
  };

  const handle = (path: string, body: RequestBody, res: ServerResponse) => {
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const fail = (status: number, code: ErrorCode, extra: Partial<ApiError['error']> = {}) =>
      json({ error: { code, message: code, ...extra } } satisfies ApiError, status);
    const solved = () => {
      const { pow } = body;
      const hash = pow && createHash('sha256').update(`${pow.c}.${pow.n}`).digest();
      return !!hash && hash.readUInt32BE(0) >>> (32 - POW_BITS) === 0;
    };
    const challenge = () => ({ c: `${Date.now()}.${randomUUID()}.${'s'.repeat(43)}`, bits: POW_BITS });

    if (path === 'boot') {
      const { token, page, lang } = body;
      const known = token ? sessions.get(token) : undefined;
      const response: BootResponse = {
        config: {
          siteId: 'demo',
          siteName: SITE_NAME[ours(lang)],
          appearance: { ...DEFAULT_SETTINGS.appearance, ...harness.appearance },
          selectionAsk: true,
          proactive: true,
          hidden: page.url.includes('/checkout'),
          handoff: { ...DEFAULT_SETTINGS.behavior.handoff, ...harness.handoff },
          leadText: '',
          maxQuestionChars: 500,
          linkHosts: [new URL(harness.site).host],
          staffOnline: harness.staff.online,
        },
        suggestions: suggestionsFor(page, ours(lang)),
        ...harness.words(lang),
      };
      if (known) {
        const { messages, human } = known;
        const active = messages.find((m) => m.status === 'streaming');
        response.session = { token: token!, messages, activeMessageId: active?.id ?? null, human };
      } else response.challenge = challenge();
      return json(response);
    }
    if (path === 'suggest') {
      return json({
        suggestions: suggestionsFor(body.page, ours(body.lang)),
        hidden: body.page.url.includes('/checkout'),
        staffOnline: harness.staff.online,
      });
    }
    if (path === 'session') {
      if (!solved()) return fail(403, 'challenge_required', { challenge: challenge() });
      const token = randomUUID();
      sessions.set(token, { messages: [], human: null, live: new Set() });
      return json({ token });
    }

    const conversation = sessions.get(body.token);
    if (!conversation) return fail(401, 'invalid_token');
    const { messages } = conversation;
    if (path === 'identify') return json({ token: body.token });
    if (path === 'human') {
      if (body.action === 'leave') {
        if (conversation.human) finish(conversation, 'human.left');
      } else if (!conversation.human && harness.staff.online) {
        notice(conversation, 'human.waiting');
        const position = harness.staff.ahead + 1;
        setHuman(conversation, { stage: 'waiting', since: Date.now(), position });
      }
      return json({ human: conversation.human });
    }
    if (path === 'say') {
      if (harness.wary && !solved()) return fail(403, 'challenge_required', { challenge: challenge() });
      const known = messages.find((message) => message.id === byClientId.get(body.clientId));
      if (!known && !conversation.human) return fail(409, 'conflict');
      const message = known ?? write(conversation, { role: 'user', text: body.text }, body.page);
      byClientId.set(body.clientId, message.id);
      return json({ message });
    }
    if (path === 'live') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      const { live, human } = conversation;
      const after = messages.findIndex((message) => message.id === body.after) + 1;
      const first: LiveEvent[] = [
        { type: 'state', human },
        ...messages
          .slice(after)
          .filter(({ id }) => id.startsWith('h-'))
          .map((message) => ({ type: 'message' as const, message })),
      ];
      for (const event of first) res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (!human && !(body.watch && harness.staff.online)) return void res.end();
      live.add(res);
      res.on('close', () => live.delete(res));
      return;
    }
    if (path === 'ask') {
      const ask = body;
      if (conversation.human) return fail(409, 'with_human');
      if (/limit/.test(ask.text) && Date.now() > limitedUntil) limitedUntil = Date.now() + 4000;
      if (Date.now() < limitedUntil) {
        return fail(429, 'rate_limited', { retryAfter: Math.ceil((limitedUntil - Date.now()) / 1000) });
      }
      const known = byClientId.get(ask.clientId);
      if (known) {
        const answer = answers.get(known)!;
        return stream(res, answer, [{ type: 'snapshot', message: answer.message }]);
      }
      const place = { createdAt: Date.now(), pageUrl: ask.page.url, pageTitle: ask.page.title };
      const user: ChatMessage = {
        ...place,
        id: `u-${randomUUID()}`,
        role: 'user',
        text: ask.text,
        status: 'done',
      };
      const message: ChatMessage = {
        ...place,
        id: `a-${randomUUID()}`,
        role: 'assistant',
        text: '',
        status: 'streaming',
      };
      messages.push(user, message);
      const answer: Answer = { message, listeners: new Set(), stopped: false };
      answers.set(message.id, answer);
      byClientId.set(ask.clientId, message.id);
      stream(
        res,
        answer,
        [{ type: 'meta', userMessage: user, messageId: message.id }],
        /drop/.test(ask.text) ? 8 : 0,
      );
      const { origin, pathname } = new URL(ask.page.url);
      void generate(
        answer,
        ask.text,
        ours(ask.lang),
        `${harness.elsewhere || origin}/${pathname.split('/')[1]}`,
      );
      return;
    }
    const answer = answers.get(body.messageId);
    if (path === 'resume') {
      return answer
        ? stream(res, answer, [{ type: 'snapshot', message: answer.message }])
        : fail(404, 'not_found');
    }
    if (path === 'stop' && answer) answer.stopped = true;
    if (path === 'feedback' && answer) answer.message.rating = body.rating;
    if (path === 'reset') sessions.delete(body.token);
    if (path === 'contact')
      for (const message of sessions.get(body.token)?.messages ?? []) message.offerContact = undefined;
    json({ ok: true });
  };

  const apiServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (harness.down) return void req.socket.destroy();
    res.setHeader('access-control-allow-origin', '*');
    const path = new URL(req.url!, 'http://x').pathname;
    if (path === '/popbell.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return void res.end(script);
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', async () => {
      if (req.method !== 'POST' || !path.startsWith('/v1/')) return void res.writeHead(404).end();
      const name = path.slice(4);
      const body = JSON.parse(raw);
      harness.calls.push({ path: name, body });
      if (name === 'ask' || name === 'say') await harness.hold[name];
      handle(name, body, res);
    });
  });
  harness.api = await listen(apiServer);

  const siteServer = createServer((req, res) => {
    const page = renderHost(new URL(req.url!, harness.site), harness.api);
    res.writeHead(page.status, { 'content-type': 'text/html; charset=utf-8', ...page.headers });
    res.end(page.html);
  });
  harness.site = await listen(siteServer);
  return harness;
}
