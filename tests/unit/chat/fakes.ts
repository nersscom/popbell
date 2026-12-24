import { createChat } from '../../../src/server/chat/index.ts';
import type { TextRequest } from '../../../src/server/chat/prompt.ts';
import type {
  AskInput,
  Chat,
  FaqHit,
  Hit,
  Knowledge,
  KnownPage,
  Llm,
  LlmEvent,
  LlmRequest,
  Site,
} from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import type { Extension } from '../../../src/server/extension/index.ts';
import { tokenize } from '../../../src/server/knowledge/tokenize.ts';
import { normalizeUrl } from '../../../src/server/knowledge/url.ts';
import {
  type AskRequest,
  type ChatMessage,
  DEFAULT_SETTINGS,
  type StreamEvent,
} from '../../../src/shared/api.ts';

export const ORIGIN = 'https://shop.example.com';
export const PAGE: AskRequest['page'] = { url: `${ORIGIN}/`, title: '首页' };

export function hit(over: Partial<Hit> & { text: string }): Hit {
  return {
    chunkId: 1,
    docId: 'doc',
    title: '售后政策',
    url: `${ORIGIN}/refund`,
    heading: null,
    score: 0.8,
    onPage: false,
    ...over,
  };
}

/** Finds a passage when it shares a word with the query. */
export class FakeKnowledge implements Partial<Knowledge> {
  hits: Hit[] = [];
  pages: KnownPage[] = [];
  faqs: FaqHit[] = [];
  queries: string[] = [];
  delay: Promise<unknown> = Promise.resolve();

  async search(_siteId: string, query: { text: string }) {
    this.queries.push(query.text);
    await this.delay;
    const wanted = new Set(tokenize(query.text));
    return this.hits.filter((h) =>
      tokenize(`${h.title} ${h.heading ?? ''} ${h.text}`).some((t) => wanted.has(t)),
    );
  }
  matchFaq(_siteId: string, question: string) {
    return this.faqs.find((faq) => question.includes(faq.question)) ?? null;
  }
  getPage(_siteId: string, url: string) {
    return this.pages.find((page) => normalizeUrl(page.url) === normalizeUrl(url)) ?? null;
  }
  noteVisit() {}
}

type Script = (req: LlmRequest, signal: AbortSignal) => AsyncIterable<LlmEvent>;

export class FakeLlm {
  ready = true;
  model = 'fake';
  requests: TextRequest[] = [];
  script: Script = says('好的。');

  stream(req: LlmRequest, signal: AbortSignal) {
    this.requests.push(req as TextRequest);
    return this.script(req, signal);
  }
  describe() {
    return { model: this.model } as ReturnType<Llm['describe']>;
  }
  /** What the model was told in the latest call. */
  get prompt() {
    return this.requests.at(-1)!.messages.at(-1)!.content;
  }
}

/** A model that writes the given pieces. */
export function says(...pieces: string[]): Script {
  return async function* () {
    for (const text of pieces) yield { type: 'text', text };
    yield { type: 'end', tokensIn: 100, tokensOut: 20, stopReason: 'end' };
  };
}

/** A model the test drives by hand. */
export function manual() {
  const queue: (string | Error | null)[] = [];
  let wake = () => {};
  const put = (item: string | Error | null) => {
    queue.push(item);
    wake();
  };
  const script: Script = async function* (_req, signal) {
    signal.addEventListener('abort', () => wake());
    for (;;) {
      signal.throwIfAborted();
      const item = queue.shift();
      if (item === undefined) await new Promise<void>((resolve) => (wake = resolve));
      else if (item === null) break;
      else if (item instanceof Error) throw item;
      else yield { type: 'text', text: item };
    }
    yield { type: 'end', tokensIn: 100, tokensOut: 20, stopReason: 'end' };
  };
  return {
    script,
    write: (text: string) => put(text),
    end: () => put(null),
    fail: () => put(new Error('upstream')),
  };
}

export function createWorld() {
  const db = openDb(':memory:');
  const site: Site = {
    id: 'site_1',
    name: '示例商店',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    settings: structuredClone(DEFAULT_SETTINGS),
    kbVersion: 1,
    createdAt: 0,
  };
  db.prepare(
    'INSERT INTO sites (id, name, base_url, allowed_origins, settings, created_at) VALUES (?,?,?,?,?,0)',
  ).run(site.id, site.name, site.baseUrl, '[]', '{}');
  const knowledge = new FakeKnowledge();
  const llm = new FakeLlm();
  const usage: Record<string, number> = {};
  const log = { info() {}, warn() {}, error: (msg: string, fields?: object) => console.error(msg, fields) };
  const world = {
    db,
    site,
    knowledge,
    llm,
    usage,
    /** Tokens for the day, and those promised to running answers. */
    budget: Number.POSITIVE_INFINITY,
    reserved: 0,
    staffOnline: false,
    extension: null as Extension | null,
    chat: {} as Chat,
    newSession(id: string) {
      db.prepare(
        "INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at) VALUES (?, ?, 'ip', 'zh', 0, 0)",
      ).run(id, site.id);
      return { id, siteId: site.id };
    },
    /** Asks and returns the message id. */
    ask(text: string, over: Partial<AskInput> = {}) {
      const session = over.session ?? { id: 'ses_1', siteId: site.id };
      const input = {
        site,
        session,
        text,
        clientId: crypto.randomUUID(),
        page: PAGE,
        lang: 'zh' as const,
        ...over,
      };
      return world.chat.ask(input).messageId;
    },
    async watch(messageId: string, resume = false, signal = new AbortController().signal) {
      const events: StreamEvent[] = [];
      for await (const event of world.chat.events(messageId, { resume }, signal)) events.push(event);
      return events;
    },
    /** Asks, waits, and returns the finished message with everything that was streamed. */
    async answer(text: string, over: Partial<AskInput> = {}) {
      const events = await world.watch(world.ask(text, over));
      const last = events.at(-1)!;
      const streamed = events.map((event) => (event.type === 'delta' ? event.text : '')).join('');
      return { events, streamed, message: last.type === 'done' ? last.message : ({} as ChatMessage), last };
    },
  };
  world.chat = createChat({
    db,
    log,
    knowledge: knowledge as unknown as Knowledge,
    llm: llm as unknown as Llm,
    guard: {
      reserveTokens(_site: Site, estimate: number) {
        if ((usage.tokens ?? 0) + world.reserved + estimate > world.budget) return null;
        world.reserved += estimate;
        let open = true;
        return (used: number) => {
          if (!open) throw new Error('Settled twice');
          open = false;
          world.reserved -= estimate;
          usage.tokens = (usage.tokens ?? 0) + used;
        };
      },
    } as never,
    usage: {
      add: (_id: string, delta: Record<string, number>) => {
        for (const [key, value] of Object.entries(delta)) usage[key] = (usage[key] ?? 0) + value;
      },
    } as never,
    sites: {} as never,
    live: { online: () => world.staffOnline },
    addOn: () => world.extension,
    retryMs: 10,
  });
  world.newSession('ses_1');
  return world;
}
