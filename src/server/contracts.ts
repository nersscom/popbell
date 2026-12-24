/**
 * Internal seams. Each area implements its interface behind a factory and depends only on these types,
 * so every area can be tested with small fakes.
 */

import type {
  AdminLive,
  AdminLiveEvent,
  AdminLlm,
  AdminSite,
  AdminSystem,
  ChatMessage,
  CrawlJob,
  DocKind,
  DocReader,
  ErrorCode,
  Evidence,
  HumanState,
  Lang,
  LiveDraft,
  LiveEvent,
  LlmInput,
  LlmProviderKind,
  LlmTestInput,
  LlmTestResult,
  Page,
  PageContext,
  PowChallenge,
  PrepDecision,
  PrepItem,
  PrepItemStatus,
  PrepRun,
  PrepSourceDecision,
  PrepStatus,
  ReplyCheck,
  Role,
  SiteInput,
  SiteSettings,
  StreamEvent,
  Suggestion,
  TryAnswer,
} from '../shared/api.ts';
import type { FileProblem } from '../shared/files.ts';
import type { Db } from './db/index.ts';
import type { Extension } from './extension/index.ts';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** Origin visitors use to reach this server, without a trailing slash. Empty: derive from the request. */
  publicUrl: string;
  adminPassword: string | null;
  /** 32+ random bytes; generated into dataDir/secret (0600) when POPBELL_SECRET is unset. */
  secret: Uint8Array;
  /** Number of reverse proxies in front. 0: use the socket address and ignore X-Forwarded-For. */
  trustProxy: number;
  /** Lets the crawler reach private addresses. Development only. */
  allowPrivateNetwork: boolean;
  demo: boolean;
  /** Serves the website of this project at "/", with a trial console at /try/. Only popbell.dev needs it. */
  website: boolean;
  /** Directory with popbell.js, admin/, demo/ and website/. */
  publicDir: string;
  version: string;
  llm: { provider: LlmProviderKind; baseUrl: string; model: string; apiKey: string };
  /** They answer visitors, in this order, while `llm` does not. */
  backupLlms: Config['llm'][];
  /** A stronger model for preparing the knowledge base. An empty model means: use `llm`. */
  prepLlm: Config['llm'];
  embedding: { baseUrl: string; model: string; apiKey: string };
  /** Chrome or Chromium for pages that need JavaScript. Empty: off. */
  chromePath: string;
  /** False only when the operator has switched the browser's sandbox off. */
  chromeSandbox: boolean;
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** Thrown anywhere in request handling; app.ts turns it into an ApiError body. */
export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 502 | 503,
    readonly code: ErrorCode,
    message: string,
    readonly extra: {
      retryAfter?: number;
      challenge?: PowChallenge;
      problem?: FileProblem;
      reply?: ReplyCheck;
    } = {},
  ) {
    super(message);
  }
}

// ------------------------------------------------------------- sites (server/sites.ts)

export interface Site {
  id: string;
  name: string;
  baseUrl: string;
  allowedOrigins: string[];
  settings: SiteSettings;
  kbVersion: number;
  createdAt: number;
}

export interface SiteStore {
  get(id: string): Site | null;
  /** The only site, or the one whose allowed origins match. */
  resolve(id: string | undefined, origin: string | null): Site | null;
  list(): Site[];
  adminList(): AdminSite[];
  create(input: SiteInput): Site;
  update(id: string, input: Partial<SiteInput>): Site;
  delete(id: string): void;
  /**
   * Exact or "https://*.example.com" match. The server's own origin is always allowed (admin preview, demo), and so are
   * the site's mini programs, see miniProgramOrigin().
   */
  isOriginAllowed(site: Site, origin: string): boolean;
  /**
   * Whether pages there may be read and linked: allowed origins and `behavior.sources`. It says nothing about who may
   * ask, so never use it for a request of a visitor.
   */
  isOriginReadable(site: Site, origin: string): boolean;
}

// ------------------------------------------------------------- abuse control (server/security/guard.ts)

export interface VisitorSession {
  id: string;
  siteId: string;
  /** Stands for the signed-in user the token was issued to, see Guard.userMark. */
  user?: string;
}

export interface Guard {
  /** Keyed hash with a daily salt. */
  hashIp(ip: string): string;
  /** Stateless signed challenge. Difficulty follows settings.limits.pow and current load. */
  challenge(site: Site, ipHash: string): PowChallenge | null;
  /** Throws HttpError(challenge_required) with a fresh challenge when missing, wrong, expired or reused. */
  requirePow(site: Site, ipHash: string, solution: { c: string; n: number } | undefined): void;
  issueToken(session: VisitorSession): string;
  /** Null when the signature, expiry or site is wrong. The caller compares `user` with the conversation's. */
  verifyToken(token: string, siteId?: string): VisitorSession | null;
  /**
   * What tokens of this user's conversations carry. Once a conversation belongs to a user, tokens from before are
   * worth nothing: whoever planted or copied one cannot read along.
   */
  userMark(userId: string | null): string | undefined;
  /** New sessions per IP, boot calls per IP. "live": streams and typing. Throws HttpError(rate_limited). */
  admit(kind: 'boot' | 'session' | 'action' | 'live', site: Site, ipHash: string): void;
  /**
   * Called once per question before any work. Checks session, IP and site limits, throws HttpError(rate_limited),
   * or HttpError(challenge_required) for an IP that looks automated. Counts the question when it passes.
   */
  admitQuestion(site: Site, session: VisitorSession, ipHash: string, pow?: { c: string; n: number }): void;
  /** The same for asking for a person and for each message to one, at a pace that suits people. Not counted as questions. */
  admitMessage(site: Site, session: VisitorSession, ipHash: string, pow?: { c: string; n: number }): void;
  /**
   * Call right before each LLM request with the prompt estimate plus the answer limit. Reserving up front keeps
   * parallel questions from overshooting the daily budget together. Null means: answer without the LLM, because
   * today's tokens or perSiteDailyQuestions are used up. Otherwise call the returned function exactly once with
   * the tokens really used (0 if none); it records them in Usage.
   * "prep" draws on dailyPrepTokens, so that preparing can never use up what visitors need.
   */
  reserveTokens(site: Site, estimate: number, pot?: 'answers' | 'prep'): ((used: number) => void) | null;
}

/** Counters behind the dashboard and the daily limits (server/usage.ts). */
export interface Usage {
  add(
    siteId: string,
    delta: Partial<
      Record<
        | 'questions'
        | 'answered'
        | 'faq'
        | 'cache'
        | 'llm'
        | 'extractive'
        | 'blocked'
        | 'tokens'
        | 'human'
        | 'prep_tokens',
        number
      >
    >,
  ): void;
  today(siteId: string): { questions: number; tokens: number; prepTokens: number };
}

// ------------------------------------------------------------- knowledge (server/knowledge/index.ts)

export interface Hit {
  chunkId: number;
  docId: string;
  title: string;
  url: string | null;
  heading: string | null;
  text: string;
  /** 0..1, comparable across queries. Below ~0.25 the passage is probably unrelated. */
  score: number;
  /** The passage comes from the page the visitor is on. */
  onPage: boolean;
  /** For an FAQ entry written by the model: the passages it was written from. */
  evidence?: Evidence[];
}

export interface KnownPage {
  docId: string;
  title: string;
  url: string;
  headings: string[];
  suggestions: string[];
  content: string;
}

export interface FaqHit {
  id: string;
  question: string;
  answer: string;
  /** 0..1. 1 is an exact match after normalisation. */
  score: number;
  /** Where an answer written by the model comes from. Empty for a person's answer. */
  evidence: Evidence[];
}

export interface DocumentInput {
  kind: DocKind;
  title: string;
  url?: string | null;
  /** Markdown or plain text. */
  content: string;
  headings?: string[];
  /** Of an uploaded file. The same name again replaces the document. */
  fileName?: string;
  /** Default: "text", or for an edit what it was. */
  readBy?: DocReader;
  /** What is missing from the file. */
  problem?: FileProblem | null;
}

export interface OutsideLinks {
  origin: string;
  links: number;
  examples: { url: string; text: string }[];
}

export interface Knowledge {
  search(siteId: string, query: { text: string; pageUrl?: string; limit?: number }): Promise<Hit[]>;
  matchFaq(siteId: string, question: string, lang?: Lang): FaqHit | null;
  getPage(siteId: string, url: string): KnownPage | null;
  /** With opts.id: updates that document in place (also when only the title changed); not_found if it is not in this site. */
  upsert(
    siteId: string,
    input: DocumentInput,
    opts?: { id?: string },
  ): Promise<{ id: string; changed: boolean }>;
  /**
   * Throws HttpError(bad_request) for unknown or unreadable files. Images and scans return at once with the document in
   * the state "reading"; a model reads them in the background.
   */
  ingestFile(siteId: string, filename: string, data: Uint8Array): Promise<{ id: string; changed: boolean }>;
  remove(siteId: string, docId: string): void;
  /** Call after any FAQ change. */
  /** The page that a typed or uploaded document links to, or none. Pages keep their own address. */
  setUrl(siteId: string, docId: string, url: string | null): void;
  bumpVersion(siteId: string): void;
  startCrawl(site: Site, opts?: { startUrl?: string; maxPages?: number }): CrawlJob;
  cancelCrawl(jobId: string): void;
  jobs(siteId: string): CrawlJob[];
  /** Auto-learn: queues a fetch of a page we do not know yet. Cheap, never throws, ignores disallowed URLs. */
  noteVisit(site: Site, url: string): void;
  /** Links from known pages to origins that are not read, most linked first. */
  outsideLinks(siteId: string): OutsideLinks[];
  /** Whether pages that need JavaScript can be read. */
  browser(): AdminSystem['browser'];
  /** Embeds chunks that miss a vector, e.g. after an embedding model was configured. */
  reembed(): Promise<void>;
  /** Stops timers and crawls. */
  close(): Promise<void>;
}

// ------------------------------------------------------------- llm (server/llm/index.ts)

export type LlmPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: Uint8Array };

export interface LlmRequest {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string | LlmPart[] }[];
  /** For the visible text. Room for reasoning is added on top. */
  maxTokens: number;
  /** Which model. Default: "answers". "prep" also gets longer timeouts. */
  use?: 'answers' | 'prep';
  /** Let the model reason first. Default: off where the service allows it, because visitors wait. */
  think?: boolean;
  /** Keep to the likeliest words where the service allows it: an answer that copies figures needs no variety. */
  exact?: boolean;
  /** Ask for JSON of this shape (JSON Schema). Not every service enforces it, so callers validate what they get. */
  json?: { name: string; schema: Record<string, unknown> };
}
export type LlmEvent =
  | { type: 'text'; text: string }
  | { type: 'end'; tokensIn: number; tokensOut: number; stopReason: 'end' | 'length' | 'refusal' | 'other' };

export interface Llm {
  /** Visitors need the model that preparing uses, or it has just failed them: preparing holds back. */
  crowded?(): boolean;
  /** False with provider "none". */
  readonly ready: boolean;
  /**
   * Settings can change at runtime, so callers use this object and never keep a provider. For answers, a backup takes
   * over when a model fails before its first word.
   */
  stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent>;
  /** Null without an embedding model. Vectors are normalised. */
  embed(texts: string[]): Promise<Float32Array[] | null>;
  describe(): AdminLlm;
  configure(input: LlmInput): AdminLlm;
  test(input?: LlmTestInput): Promise<LlmTestResult>;
}

// ------------------------------------------------------------- chat (server/chat/index.ts)

export interface AskInput {
  site: Site;
  session: VisitorSession;
  text: string;
  clientId: string;
  page: PageContext;
  /** Of the window: a code from LANGUAGES, or empty when it is none of them. */
  lang: string;
  /** The visitor has picked `lang`, so the words of a question do not change it. */
  chosen?: boolean;
}

export interface Chat {
  /** Starts (or, for a known clientId, finds) the answer. Generation does not depend on the client staying connected. */
  ask(input: AskInput): { messageId: string };
  /** Live events of an answer. resume: start with a snapshot. */
  events(messageId: string, opts: { resume: boolean }, signal: AbortSignal): AsyncIterable<StreamEvent>;
  stop(session: VisitorSession, messageId: string): void;
  /** `tag` is the language of the window, for an add-on that translates what the owner has written. */
  suggest(site: Site, page: PageContext, lang: Lang, tag?: string): Suggestion[];
  /** A reply for staff to check, to the latest messages of a visitor. Counts towards the visitors' token budget. */
  draft(site: Site, sessionId: string): Promise<LiveDraft>;
  /**
   * Answers as if a visitor had asked, but keeps nothing: no message, gap, hit, cached answer or number except the
   * tokens. Never from the cache, so that the same question can be tried again. Ends when `signal` is aborted.
   */
  tryOut(
    site: Site,
    input: { question: string; lang: string; pageUrl: string },
    signal: AbortSignal,
  ): Promise<TryAnswer>;
  /** Waits for running answers, then aborts them. */
  close(): Promise<void>;
}

// ------------------------------------------------------------- staff

export interface StaffUser {
  id: string;
  login: string;
  /** Shown to visitors; falls back to a neutral word when empty. */
  name: string;
  role: Role;
}

// ------------------------------------------------------------- live support (server/live/index.ts)

export interface Live {
  /** Whether someone can take a conversation of this site now. */
  online(site: Site): boolean;
  state(sessionId: string): HumanState | null;

  // ---- the visitor's side
  /**
   * Puts the conversation into the queue. Null when nobody is available or the queue is full. `ipHash` is the address
   * that asks now, which may not be the one the conversation began at.
   */
  request(site: Site, session: VisitorSession, page: PageContext, ipHash: string): HumanState | null;
  /** Back to the assistant. Does nothing when no person is involved. */
  leave(sessionId: string): void;
  /** Throws HttpError(conflict) when no person is involved any more. */
  say(input: {
    site: Site;
    session: VisitorSession;
    text: string;
    clientId: string;
    page: PageContext;
  }): ChatMessage;
  typing(sessionId: string): void;
  /** `watch`: see LiveRequest. */
  events(
    session: VisitorSession,
    opts: { after: string | null; watch: boolean; ipHash: string },
    signal: AbortSignal,
  ): AsyncIterable<LiveEvent>;

  // ---- the console's side
  overview(user: StaffUser): AdminLive;
  /**
   * The open stream also proves that this person is there. `after`: the last message a broken stream had delivered.
   * `keyId`: of the API key that opens it. It has streams of its own and takes none from the person.
   */
  watch(user: StaffUser, signal: AbortSignal, after?: string, keyId?: string): AsyncIterable<AdminLiveEvent>;
  /** Somebody works without an open stream, as programs with an API key do. Counts like a stream that just closed. */
  seen(user: StaffUser): void;
  setAvailable(user: StaffUser, on: boolean): AdminLive;
  /** Also for a conversation that nobody asked to hand over: staff may step in. */
  claim(user: StaffUser, conversationId: string): void;
  reply(user: StaffUser, conversationId: string, input: { text: string; clientId: string }): ChatMessage;
  /**
   * The same, but an add-on may translate it first. Messages of one conversation go out in the order in which they were written.
   * Throws HttpError(conflict) with `reply` when a person has to look first; `confirmed` is their answer, see ReplyCheck.
   * `mayStill` is asked again after a translation, which takes seconds.
   */
  write(
    user: StaffUser,
    conversationId: string,
    input: { text: string; clientId: string; confirmed: string | null; mayStill?: () => boolean },
  ): Promise<ChatMessage>;
  staffTyping(user: StaffUser, conversationId: string): void;
  release(user: StaffUser, conversationId: string): void;
  /** Tells open consoles about the leads and messages of a website. */
  contactsChanged(siteId: string, added?: 'lead' | 'message'): void;
  close(): Promise<void>;
}

// ------------------------------------------------------------- preparing the knowledge base (server/prep/index.ts)

export interface Prep {
  status(site: Site): PrepStatus;
  /** Reads what is new or changed, or everything again. Throws HttpError(conflict) while one is running. */
  /** `lang` is that of the console, for the sentences meant for the owner. A run without it keeps the last one. */
  start(
    site: Site,
    opts: { trigger: PrepRun['trigger']; everything?: boolean; lang?: Lang | undefined },
  ): PrepRun;
  stop(siteId: string): void;
  /** "open" is everything that waits for a person. The most important first. */
  items(
    siteId: string,
    query: { status: PrepItemStatus | 'open'; offset: number; limit: number },
  ): Page<PrepItem>;
  /** Publishes the person's choice or words as an FAQ entry. Works without a model. */
  settle(itemId: string, decision: PrepDecision): Promise<PrepItem>;
  setIgnored(itemId: string, ignored: boolean): PrepItem;
  decideSource(site: Site, decision: PrepSourceDecision): PrepStatus;
  /** A question that a person answered in a live conversation. Becomes an item to confirm; never published by itself. */
  learn(siteId: string, input: { question: string; answer: string; pageUrl: string | null }): void;
  close(): Promise<void>;
}

// ------------------------------------------------------------- wiring

export interface Services {
  config: Config;
  log: Logger;
  db: Db;
  sites: SiteStore;
  guard: Guard;
  usage: Usage;
  knowledge: Knowledge;
  llm: Llm;
  chat: Chat;
  live: Live;
  prep: Prep;
  /** An add-on, when there is one. */
  extension: Extension | null;
  /** There is one, but it stays off: it belongs to another version, or it could not be started. */
  extensionProblem?: 'version' | 'failed';
}
