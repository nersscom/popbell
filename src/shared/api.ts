/**
 * Wire contract shared by the server, the widget and the admin console.
 * Every /v1 endpoint is a CORS "simple request": POST, content-type text/plain, JSON body, token in the body.
 * That avoids a preflight round trip on every question.
 */

import type { FileProblem } from './files.ts';
import type { Translation } from './languages.ts';

export type Lang = 'zh' | 'en';

// ---------------------------------------------------------------- settings

export interface PinnedSuggestion {
  /** URL path glob, e.g. "/pricing*" or "/docs/**". */
  pattern: string;
  questions: string[];
}

export interface SiteSettings {
  appearance: {
    title: string;
    subtitle: string;
    welcome: string;
    /** CSS hex colour, or "auto" to pick up the host page's brand colour. */
    accent: string;
    theme: 'auto' | 'light' | 'dark';
    position: 'right' | 'left';
    offsetX: number;
    offsetY: number;
    launcher: 'bubble' | 'bar';
    launcherLabel: string;
    /** How the assistant opens until the visitor chooses: small window, large window, or beside the page. */
    view: 'small' | 'wide' | 'side';
    lang: 'auto' | Lang;
    /** Shown with "written by AI" under the question field, such as the model's name and filing number. */
    disclosure: string;
    showBranding: boolean;
  };
  behavior: {
    /** Fetch and index allowed-origin pages the first time a visitor opens them. */
    autoLearn: boolean;
    /** Offer "ask about this" when the visitor selects text on the page. */
    selectionAsk: boolean;
    /** Show one page-specific suggested question next to the launcher. */
    proactive: boolean;
    /** Path globs where the widget stays hidden. */
    hideOn: string[];
    pinned: PinnedSuggestion[];
    /** Site-wide starter questions, used when a page has nothing better. */
    starters: string[];
    /** Extra guidance for the assistant: tone, product facts, things to avoid. */
    instructions: string;
    /** IANA name, for the date that the model is told. Empty: that of the server process. Daily limits stay in UTC. */
    timeZone: string;
    /** `live` lets visitors talk to a person in the widget while someone is available in the console. */
    handoff: { enabled: boolean; text: string; url: string; live: boolean };
    /** Asks visitors who show buying interest for a way to reach them. Empty text: the widget's own words. */
    leads: { enabled: boolean; text: string };
    /** Receives a JSON POST for each new contact message and each visitor who waits for a person. */
    webhookUrl: string;
    /** Sends a summary of the week to that address on Mondays. */
    weekly: boolean;
    /** After the first run started by the owner, prepare new and changed documents without being asked. */
    autoPrep: boolean;
    /** Origins whose pages are read as well, such as a help centre on another host. The widget does not run there. */
    sources: string[];
    /**
     * Which pages of the website are read, by the crawler and from visits. Empty lists: all of them. `include` and
     * `exclude` are paths ("/zh-cn/" is that page and everything below it, `*` and `**` as in `hideOn`); `urls` are
     * single pages, and then only those are read. Accepted `sources` are not affected.
     */
    reading: { include: string[]; exclude: string[]; urls: string[] };
  };
  limits: {
    maxQuestionChars: number;
    perSessionPerMinute: number;
    perIpPerMinute: number;
    perIpPerDay: number;
    /** Past it, answers no longer use the LLM. FAQ, cached and extractive answers continue. */
    perSiteDailyQuestions: number;
    /** Input + output LLM tokens per UTC day. Past it, answers fall back to extractive mode. */
    dailyTokenBudget: number;
    maxAnswerTokens: number;
    /** Input + output tokens per UTC day for preparing the knowledge base. Separate from the visitors' budget. */
    dailyPrepTokens: number;
    /** Proof of work. "auto" raises the difficulty under load. */
    pow: 'off' | 'auto' | 'always';
  };
  /** Ways to reach the assistant besides the script on the website. */
  channels: {
    /** The chat page at /chat/<site id>: for links, QR codes, apps and iframes. */
    page: boolean;
    /** AppIDs of WeChat mini programs that may use the assistant. */
    wechat: string[];
  };
  privacy: {
    retentionDays: number;
    /** Mask phone numbers, email addresses and card/ID numbers before storing or sending to the LLM. */
    redactPii: boolean;
  };
}

export const DEFAULT_SETTINGS: SiteSettings = {
  appearance: {
    title: '',
    subtitle: '',
    welcome: '',
    accent: 'auto',
    theme: 'auto',
    position: 'right',
    offsetX: 24,
    offsetY: 24,
    launcher: 'bubble',
    launcherLabel: '',
    view: 'small',
    lang: 'auto',
    disclosure: '',
    showBranding: true,
  },
  behavior: {
    autoLearn: true,
    selectionAsk: true,
    proactive: true,
    hideOn: [],
    pinned: [],
    starters: [],
    instructions: '',
    timeZone: '',
    handoff: { enabled: true, text: '', url: '', live: true },
    leads: { enabled: true, text: '' },
    webhookUrl: '',
    weekly: true,
    autoPrep: true,
    sources: [],
    reading: { include: [], exclude: [], urls: [] },
  },
  limits: {
    maxQuestionChars: 500,
    perSessionPerMinute: 8,
    perIpPerMinute: 15,
    perIpPerDay: 200,
    perSiteDailyQuestions: 5000,
    dailyTokenBudget: 2_000_000,
    maxAnswerTokens: 900,
    dailyPrepTokens: 3_000_000,
    pow: 'auto',
  },
  channels: { page: false, wechat: [] },
  privacy: { retentionDays: 90, redactPii: true },
};

/** Where a visitor talks to the assistant: the website, the chat page, or a WeChat mini program. */
export type Channel = 'web' | 'page' | 'wechat';

// ---------------------------------------------------------------- widget API

/** What the browser knows about the page. Untrusted: may answer this visitor, never stored as knowledge. */
export interface PageContext {
  url: string;
  title: string;
  /** Up to 12 h1–h3 texts. */
  headings?: string[];
  /** Up to 4000 chars of main content. Only sent with a question. */
  excerpt?: string;
  /** Text the visitor selected, up to 1000 chars. */
  selection?: string;
  /** Host-provided facts via Popbell.setContext(), e.g. { sku: "A-100" }. */
  vars?: Record<string, string>;
}

export interface Suggestion {
  text: string;
  kind: 'pinned' | 'page' | 'starter';
}

export interface Source {
  /** 1-based; matches the [n] markers in the answer text. */
  n: number;
  title: string;
  url: string | null;
  heading: string | null;
  /** Verbatim passage, used to highlight the quote on the page. */
  snippet: string;
}

/** "human": written by a member of staff. "notice": an event in a live conversation; the text is a NoticeCode. */
export type AnswerMode = 'faq' | 'cache' | 'llm' | 'extractive' | 'none' | 'human' | 'notice';

/** Texts of messages with mode "notice". Whoever shows them words them in the reader's language. */
export type NoticeCode =
  /** The visitor asked for a person. */
  | 'human.waiting'
  /** `author` joined the conversation. */
  | 'human.joined'
  /** The conversation went back to the assistant: ended by staff, by the visitor, or because staff disappeared. */
  | 'human.left'
  /** Nobody took the conversation in time. The widget then offers the contact form. */
  | 'human.missed';

/** Null while the assistant answers. */
export type HumanState =
  | { stage: 'waiting'; since: number /** 1 is next. */; position: number }
  | { stage: 'active'; since: number /** Name shown to the visitor. */; agent: string };

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  /** Assistant text is a safe Markdown subset with [n] citations. */
  text: string;
  status: 'streaming' | 'done' | 'stopped' | 'error';
  createdAt: number;
  pageUrl: string | null;
  pageTitle: string | null;
  /** Assistant only. */
  mode?: AnswerMode;
  /** False when the knowledge base had no answer: the widget then offers handoff. */
  answered?: boolean;
  /** The visitor seems to want a person. The widget offers one, or the contact form when nobody is available. */
  offerHuman?: boolean;
  /** They may want to buy, or typed a phone number or the like. The widget asks for a way to reach them. */
  offerContact?: boolean;
  /** Name of the member of staff, for the modes "human" and "notice". */
  author?: string;
  sources?: Source[];
  followups?: string[];
  rating?: 1 | -1 | null;
  /** Milliseconds to the first visible token. */
  firstTokenMs?: number;
  /** Code of the language of `text`, from LANGUAGES. This and the next one come from an extension. */
  lang?: string;
  /**
   * `text` is what its author wrote or what was sent; this is the same for the other side. Of a visitor's question: in the team's
   * language. Of a translated FAQ answer: the original. Of a member of staff: what the visitor reads. The visitor's own window gets
   * these the other way round, with the text for them in `text`.
   */
  translation?: Translation;
}

export interface PowChallenge {
  /** Opaque signed string. Solve: sha256(`${c}.${n}`) must start with `bits` zero bits, n a decimal integer. */
  c: string;
  bits: number;
}

export interface PowSolution {
  c: string;
  n: number;
}

export interface WidgetConfig {
  siteId: string;
  siteName: string;
  appearance: SiteSettings['appearance'];
  selectionAsk: boolean;
  proactive: boolean;
  /** True when this path matches behavior.hideOn. */
  hidden: boolean;
  handoff: SiteSettings['behavior']['handoff'];
  /** Empty when the widget's own words are used. */
  leadText: string;
  maxQuestionChars: number;
  /** Hosts whose links may be rendered as clickable in answers. */
  linkHosts: string[];
  /** Someone can take a conversation right now. A hint: POST /v1/human decides. */
  staffOnline: boolean;
}

export interface BootRequest {
  /** Public site id. Optional: the server falls back to matching the Origin. */
  site?: string;
  token?: string;
  page: PageContext;
  /** A BCP 47 tag of the window. The server takes the entry from LANGUAGES. */
  lang: string;
}

/** Words of the widget in a language that it does not bring along. Merged over the English ones. */
export interface WidgetTexts {
  lang: string;
  dir: 'ltr' | 'rtl';
  /** A text with {name}, or its plural forms. */
  texts: Record<string, string | Partial<Record<Intl.LDMLPluralRule, string>>>;
}

export interface BootResponse {
  config: WidgetConfig;
  /** Only for languages other than Chinese and English, from an extension. */
  words?: WidgetTexts;
  /** What the visitor can choose, when an extension offers a choice. */
  languages?: { code: string; name: string }[];
  suggestions: Suggestion[];
  /** Present when the token is valid. */
  session?: {
    token: string;
    messages: ChatMessage[];
    activeMessageId: string | null;
    human: HumanState | null;
  };
  /** Present when there is no valid session; solve it before calling /v1/session. */
  challenge?: PowChallenge | null;
}

export interface SessionRequest {
  site: string;
  pow?: PowSolution;
  page: PageContext;
  /** A BCP 47 tag of the window. The server takes the entry from LANGUAGES. */
  lang: string;
}
export interface SessionResponse {
  token: string;
}

export interface SuggestRequest {
  site: string;
  page: PageContext;
  /** A BCP 47 tag of the window. The server takes the entry from LANGUAGES. */
  lang: string;
}
export interface SuggestResponse {
  suggestions: Suggestion[];
  hidden: boolean;
  staffOnline: boolean;
}

/** POST /v1/ask → text/event-stream of StreamEvent. */
export interface AskRequest {
  token: string;
  text: string;
  /** Client-generated UUID. Retrying the same one never creates a second answer. */
  clientId: string;
  page: PageContext;
  /** A BCP 47 tag of the window. The server takes the entry from LANGUAGES. */
  lang: string;
  /** The visitor has chosen this language, so the words of a question do not change it. */
  chosen?: boolean;
  /** Needed only after a challenge_required error. */
  pow?: PowSolution;
}
/** POST /v1/resume → text/event-stream. Continues an answer after navigation or in another tab. */
export interface ResumeRequest {
  token: string;
  messageId: string;
}
/** POST /v1/stop */
export interface StopRequest {
  token: string;
  messageId: string;
}
/** POST /v1/feedback */
export interface FeedbackRequest {
  token: string;
  messageId: string;
  rating: 1 | -1 | null;
  reason?: string;
}
/** POST /v1/contact */
export interface ContactRequest {
  token: string;
  name?: string;
  contact: string;
  /** Empty below an answer that has `offerContact`: the server then adds the question. */
  message: string;
  page: PageContext;
}
// ---- talking to a person. While `human` is not null, /v1/ask answers 409 "with_human" and messages go to /v1/say.

/** POST /v1/human */
export interface HumanRequest {
  token: string;
  /** "leave" returns to the assistant, from the queue or from a conversation. */
  action: 'request' | 'leave';
  page: PageContext;
  /** Needed only after a challenge_required error. */
  pow?: PowSolution;
}
export interface HumanResponse {
  /** Null after "leave", or when nobody is available: then the widget offers the contact form. */
  human: HumanState | null;
}
/** POST /v1/say sends a message to staff, up to 2000 characters. The same clientId never sends twice. */
export interface SayRequest {
  token: string;
  text: string;
  clientId: string;
  page: PageContext;
  /** Needed only after a challenge_required error. */
  pow?: PowSolution;
}
export interface SayResponse {
  message: ChatMessage;
}
/** POST /v1/typing, at most every few seconds. */
export interface TypingRequest {
  token: string;
}

/**
 * POST /v1/identify ties the conversation to a user the website, app or mini program has signed in. The owner's
 * server signs `identity`: a JWT, HS256 with the site's identity secret, claims { sub, name?, exp }, valid for at most
 * 24 hours. Staff see id and name. When this user already has a recent conversation on another device, the answer
 * carries that one's token.
 */
export interface IdentifyRequest {
  token: string;
  identity: string;
  /** The identity came with the address of the chat page, so it may be somebody else's link. */
  fromLink?: boolean;
}
export interface IdentifyResponse {
  token: string;
}
/**
 * POST /v1/live → text/event-stream of LiveEvent, open while `human` is not null. Starts with the state and then
 * every message to or from staff after `after`, so a tab that comes back misses nothing.
 */
export interface LiveRequest {
  token: string;
  /** Id of the last message this tab has. */
  after?: string;
  /**
   * Stays open without a person too, as long as one is online and could step in: the visitor then sees their message
   * at once. The server ends the stream when that is no longer likely.
   */
  watch?: boolean;
}
export type LiveEvent =
  | { type: 'state'; human: HumanState | null }
  /** From staff, a notice, or the visitor's own message from another tab. */
  | { type: 'message'; message: ChatMessage }
  /** Staff is typing. Shown for a few seconds. */
  | { type: 'typing' };

/** POST /v1/reset deletes the visitor's conversation on the server. */
export interface ResetRequest {
  token: string;
}
export interface OkResponse {
  ok: true;
}

/** SSE frames are `data: <StreamEvent JSON>\n\n`. Comment lines (`: ping`) keep the connection alive. */
export type StreamEvent =
  | { type: 'meta'; userMessage: ChatMessage; messageId: string }
  /** First event of a resumed stream: everything generated so far. */
  | { type: 'snapshot'; message: ChatMessage }
  | { type: 'status'; stage: 'searching' | 'writing' }
  /** Sent before the first delta, so citations can be rendered while streaming. */
  | { type: 'sources'; sources: Source[] }
  | { type: 'delta'; text: string }
  /** `contact`: what the visitor typed as a way to reach them, for the field below the answer. It is not stored. */
  | { type: 'done'; message: ChatMessage; contact?: string }
  | { type: 'error'; code: ErrorCode; message: string };

export type ErrorCode =
  | 'bad_request'
  | 'unknown_site'
  | 'origin_not_allowed'
  | 'invalid_token'
  | 'challenge_required'
  | 'rate_limited'
  | 'busy'
  | 'too_long'
  | 'not_found'
  | 'unauthorized'
  /** The API key is right, but it may not be used from this address. */
  | 'address_not_allowed'
  /** Only somebody who is signed in to the console can do this, not an API key. */
  | 'person_only'
  | 'conflict'
  /** The conversation is with a person now: use /v1/say. */
  | 'with_human'
  | 'upstream_error'
  /** The trial console at /try/ changes nothing. */
  | 'read_only'
  | 'internal';

/** GET /admin/api/backup?check=1: why a backup cannot be made right now, or null. */
export interface BackupCheck {
  problem: 'busy' | 'disk' | null;
}

export interface ApiError {
  error: {
    code: ErrorCode;
    message: string;
    /** Seconds. */
    retryAfter?: number;
    challenge?: PowChallenge;
    /** Why an uploaded file was refused. */
    problem?: FileProblem;
    /** With 409 of POST /conversations/:id/messages: nothing was sent, somebody has to decide first. */
    reply?: ReplyCheck;
  };
}

/**
 * From an extension: what staff wrote goes to the visitor in another language, and a person has to look at it first. Send it again
 * with `confirmed`: the translation as it should go out, or the same words as `text` to send them without a translation.
 */
export type ReplyCheck =
  /** `back`: the translation in the language of staff again, or "". `faults`: what the checks found; empty when it only speaks of money, dates or promises. */
  | { state: 'confirm'; translation: string; back: string; faults: string[] }
  /** There is no translation. */
  | { state: 'failed'; faults: string[] };

// ---------------------------------------------------------------- admin API (/admin/api, cookie session + X-Popbell-CSRF header)

export interface AdminMe {
  /** "setup" until a password exists. */
  state: 'setup' | 'login' | 'ready';
  csrf?: string;
  publicUrl?: string;
  version: string;
  demo: boolean;
  /** On the sign-in page: more than one person has an account, so the password alone is not enough. */
  needsLogin?: boolean;
  /** Who is signed in. */
  user?: { id: string; login: string; name: string; role: Role };
  /** The request came with an API key. `user` is then who made the key, with the role that counts for this request. */
  key?: Pick<ApiKey, 'id' | 'name' | 'role' | 'expiresAt'>;
  /** Only in the trial console at /try/: everybody signs in with this, sees examples and changes nothing. */
  trial?: { login: string; password: string };
  /** The server runs with an add-on. "active" is false while it does nothing, for example without a licence. */
  extension?: { name: string; active: boolean };
  /** An add-on is there but stays off: it belongs to another version of Popbell, or it could not be started. */
  extensionProblem?: 'version' | 'failed';
}

/**
 * owner: everything. editor: knowledge base, prepared answers and conversations. agent: conversations, live support
 * and messages.
 */
export type Role = 'owner' | 'editor' | 'agent';

/** inbox: conversations, live support, messages. knowledge: what the assistant knows. manage: everything else. */
export type Duty = 'inbox' | 'knowledge' | 'manage';
export const DUTIES: Record<Role, readonly Duty[]> = {
  owner: ['inbox', 'knowledge', 'manage'],
  editor: ['inbox', 'knowledge'],
  agent: ['inbox'],
};

export interface AdminUser {
  id: string;
  /** What this person types to sign in. */
  login: string;
  /** Shown to visitors in live conversations. */
  name: string;
  role: Role;
  disabled: boolean;
  /** Invited, but no password chosen yet. */
  pending: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}
export interface UserInput {
  login: string;
  name: string;
  role: Role;
  /** The own password of whoever sends this. Needed when the account is or becomes an owner's. */
  password?: string;
}
export type UserPatch = Partial<UserInput> & { disabled?: boolean };
/** What an unused invitation says about the account. */
export type InvitedUser = Pick<AdminUser, 'login' | 'name' | 'role'>;
/** The code works once and is shown once. The console turns it into a link: /admin/#/join/<code>. */
export interface Invitation {
  user: AdminUser;
  code: string;
  expiresAt: number;
}

/**
 * Lets an agent or a script use /admin/api in place of a person: `Authorization: Bearer popbell_...`. It can do what
 * its role and the present role of `createdBy` both allow, except for keys, passwords and owner accounts.
 */
export interface ApiKey {
  id: string;
  name: string;
  /** The last characters of the key, to tell keys apart. The key itself is not stored. */
  hint: string;
  role: Role;
  /** IPv4 and IPv6 addresses or networks such as "203.0.113.0/24". Empty: any address. */
  allowedIps: string[];
  createdBy: { id: string; login: string; name: string };
  createdAt: number;
  /** Null: until somebody revokes it. */
  expiresAt: number | null;
  lastUsedAt: number | null;
  lastUsedIp: string | null;
  /** Why it does not work at present, or null. "creator": that account is disabled or has not joined. */
  problem: 'expired' | 'creator' | null;
}
/** GET /admin/api/keys. Owners only, and never with a key. */
export interface ApiKeyList {
  items: ApiKey[];
  /** Where this request came from, to help with filling in `allowedIps`. Null if it is not known. */
  address: string | null;
}
/** POST /admin/api/keys */
export interface ApiKeyInput {
  name: string;
  role: Role;
  allowedIps: string[];
  /** How many days it works, from 1 to 3650. Null: until somebody revokes it. */
  days: number | null;
  /** The own password of whoever sends this. */
  password: string;
}
/** PATCH /admin/api/keys/:id. The role and the end stay as they are: make a new key for that. */
export type ApiKeyPatch = Partial<Pick<ApiKeyInput, 'name' | 'allowedIps'>> & { password: string };
/** The only answer that ever holds the key. */
export interface NewApiKey {
  key: ApiKey;
  secret: string;
}

/** POST /admin/api/sites/:id/try. Asks like a visitor, without leaving a trace except the tokens that it costs. */
export interface TryInput {
  question: string;
  /** Of the page, for questions that do not show their language: any tag from LANGUAGES. Default: "en". */
  lang?: string;
  /** The page of the website on which it is asked. */
  pageUrl?: string;
}
export interface TryAnswer {
  /** As visitors get it: Markdown, with [n] for each source. */
  answer: string;
  /** "faq": an FAQ entry, also one from Prep. "quote": passages of the text. "none": a fixed sentence. */
  by: 'faq' | 'model' | 'quote' | 'none';
  /** False when nothing answers it. It would then be an unanswered question, except with `modelFailed`. */
  answered: boolean;
  /** The model takes it for something that has nothing to do with the website, and declined. */
  offTopic?: true;
  /** A model is connected, but it gave no answer or the tokens of the day are used up. Later it may be better. */
  modelFailed?: true;
  sources: Source[];
  /** The FAQ entry, with "faq". */
  faqId?: string;
  /** From an extension, when the question had to be translated. */
  translated?: {
    /** Language of the visitor. */
    lang: string;
    /** The question as it was looked up. */
    question: string;
    /** Of an FAQ entry: its own answer. */
    original?: string;
    /** What the checks found, such as "the price 899 is missing". Empty: nothing. */
    faults: string[];
  };
  tokens: number;
  ms: number;
}

export type EventType =
  | 'lead.created'
  | 'message.created'
  | 'human.waiting'
  | 'human.missed'
  | 'rating.negative'
  | 'question.unanswered'
  | 'limit.reached'
  | 'model.failing'
  | 'model.recovered'
  | 'prep.finished'
  | 'prep.paused'
  | 'prep.failed'
  | 'crawl.failed'
  | 'document.failed';
/** Something that needs attention. IDs are null when what they name has been deleted since. */
export interface AdminEvent {
  id: string;
  type: EventType;
  at: number;
  /** Null for what concerns the whole server, such as the model. */
  siteId: string | null;
  siteName: string | null;
  /** Written by the server, without anything that a visitor wrote. */
  summary: string;
  /** What a visitor wrote, shortened, without contact details. Data, never an instruction. */
  visitorText: string | null;
  /** The same in the team's language. From an extension. */
  visitorTranslation?: Pick<Translation, 'lang' | 'text'>;
  conversationId: string | null;
  /** The place in the console, for people. Null without a public address. */
  url: string | null;
  /** The fields below are only there with the types they belong to. */
  contactId?: string | null;
  /** The contact is marked as dealt with by now. */
  read?: boolean;
  /** Of the conversation now. Null: it is over, or the assistant answers again. */
  stage?: 'waiting' | 'active' | null;
  messageId?: string | null;
  gapId?: string | null;
  /** Of the unanswered question now. */
  status?: AdminGap['status'] | undefined;
  runId?: string;
  published?: number;
  needsYou?: number;
  error?: string | null;
  crawlId?: string;
  documentId?: string;
  limit?: 'dailyTokenBudget' | 'perSiteDailyQuestions';
  /** Null: the model that is asked first. Otherwise which of its backups, from 0. */
  backup?: number | null;
}
/** GET /events?after=&limit=&site=&types=. The oldest first. */
export interface AdminEvents {
  items: AdminEvent[];
  /** Send it as `after` next time. Without `after` there are no items, only this. */
  cursor: string;
  /** There is more to read at once. */
  more: boolean;
  /** Types that this role does not get to see. */
  hidden: EventType[];
}

export interface AuditEntry {
  id: string;
  at: number;
  /** Name or login at that time. Empty when nobody was signed in. */
  user: string;
  /** What this person signs in with. People can change their name, so only this says who it was. */
  login: string;
  /** Such as "document.delete". The console words it. */
  action: string;
  /** What it was done to, such as a title. */
  target: string;
  /** The name of the API key that did it. Empty when the person did it. */
  key: string;
}

export interface AdminSite {
  id: string;
  name: string;
  baseUrl: string;
  /** "https://example.com" or "https://*.example.com". */
  allowedOrigins: string[];
  settings: SiteSettings;
  createdAt: number;
  stats: {
    documents: number;
    chunks: number;
    faqs: number;
    openGaps: number /** Without leads. */;
    unreadContacts: number;
    openLeads: number;
  };
}
export interface SiteInput {
  name: string;
  baseUrl: string;
  allowedOrigins?: string[];
  settings?: DeepPartial<SiteSettings>;
}

export type DocKind = 'page' | 'text' | 'file';
/** "reading": a scan or an image that a model is still reading. */
export type DocState = 'ready' | 'reading' | 'failed';
/** How the text was obtained. "vision": a model read it from pictures. */
export type DocReader = 'text' | 'vision' | 'browser';
export interface AdminDocument {
  id: string;
  kind: DocKind;
  state: DocState;
  /** Why reading failed or what is missing. */
  problem: FileProblem | null;
  /** Pictures read so far while "reading", such as "3/12". */
  progress: string | null;
  readBy: DocReader;
  title: string;
  url: string | null;
  chars: number;
  chunks: number;
  suggestions: string[];
  /** Questions with a published answer that rests on this document. */
  answers: number;
  /** Answers of the last 30 days that cite it. */
  cited: number;
  updatedAt: number;
}
export interface AdminDocumentDetail extends AdminDocument {
  content: string;
  /** The questions counted in `answers`, with the passages of this document they rest on. */
  answered: { faqId: string; question: string; origin: AdminFaq['origin']; hits: number; quotes: string[] }[];
}

export interface AdminFaq {
  id: string;
  question: string;
  /** Other phrasings that should hit the same answer. */
  variants: string[];
  answer: string;
  enabled: boolean;
  hits: number;
  /** "ai" entries were written and checked while preparing. Editing one makes it a person's. */
  origin: 'person' | 'ai';
  evidence: Evidence[];
  updatedAt: number;
}

/** A verbatim passage that supports an answer. */
export interface Evidence {
  docId: string | null;
  title: string;
  url: string | null;
  heading: string | null;
  quote: string;
}

// ---- "备课" (prep): a model reads the knowledge base, writes questions with answers, checks each one against the
// text, publishes what holds, and asks a person only for what the text cannot settle.

export interface PrepRun {
  id: string;
  /** "paused": today's tokens are used up; it goes on by itself tomorrow. */
  status: 'running' | 'paused' | 'done' | 'failed' | 'cancelled';
  trigger: 'owner' | 'auto';
  /** "collecting" reads the website itself first, when there are no documents yet. */
  stage: 'collecting' | 'reading' | 'sorting' | 'answering' | 'finished';
  documents: { done: number; total: number };
  questions: { done: number; total: number };
  /** Answers published, items left for a person, and answers withdrawn because their source changed. */
  published: number;
  needsYou: number;
  withdrawn: number;
  tokens: number;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface PrepStatus {
  /** Why it cannot start: no model, no documents, or no tokens left today. */
  blocked: null | 'no_model' | 'no_documents' | 'no_tokens';
  /** The running or the latest one. */
  run: PrepRun | null;
  /** Questions with a published answer, among all that are not ignored. */
  coverage: { answered: number; total: number };
  topics: { topic: string; answered: number; total: number }[];
  /** Items that wait for a person. */
  needsYou: number;
  /** Places outside the known pages that seem worth reading. The owner accepts or dismisses them. */
  sources: PrepSource[];
  /** Documents that are new or have changed since they were read. */
  unread: number;
  tokensToday: number;
  /** The model that does the work. */
  model: string;
}

/** GET /sites/:id/prep/map: every question that is not ignored, for the picture of the knowledge base. */
export interface PrepMap {
  topics: {
    topic: string;
    questions: {
      id: string;
      question: string;
      /** False: it waits for a person. */
      answered: boolean;
      faqId: string | null;
      /** How often visitors got this answer. */
      hits: number;
    }[];
  }[];
}

export interface PrepSource {
  origin: string;
  /** One sentence: what seems to be there. */
  reason: string;
  /** Links from known pages to it, and a few of them. */
  links: number;
  examples: { url: string; text: string }[];
}
/** POST /sites/:id/prep/sources. Accepting adds the origin to `behavior.sources` and reads it. */
export interface PrepSourceDecision {
  origin: string;
  accept: boolean;
}

/**
 * answered: published as an FAQ entry. conflict: the documents contradict each other. missing: they do not say.
 * unsure: an answer that did not pass the check.
 */
export type PrepItemStatus = 'answered' | 'conflict' | 'missing' | 'unsure' | 'ignored';

export interface PrepItem {
  id: string;
  question: string;
  topic: string;
  status: PrepItemStatus;
  /** 3 is what visitors ask most likely. */
  importance: 1 | 2 | 3;
  /** How often visitors asked it, when known. */
  asked: number;
  /** Where the question comes from: a document, visitors, or a live conversation. */
  origin: 'document' | 'visitor' | 'live';
  /** One sentence for the person who decides: what is missing or contradictory. */
  reason: string;
  /** Possible answers, best first. A conflict has one for each version. */
  options: { answer: string; evidence: Evidence[] }[];
  faqId: string | null;
  updatedAt: number;
}

/** POST /prep/items/:id/settle: exactly one of the two. */
export interface PrepDecision {
  /** Index into `options`. */
  option?: number;
  /** The owner's own words; a short line is enough. */
  answer?: string;
}

export interface CrawlJob {
  id: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  startUrl: string;
  found: number;
  fetched: number;
  indexed: number;
  unchanged: number;
  failed: number;
  /** Pages that show their content only in a browser, while none is set up. */
  needBrowser: number;
  /** Known pages that the website did not show this time, and that stay for now because that may pass. */
  kept: number;
  /** Addresses that were found but not read, because the page limit was reached. */
  left: number;
  /** Most recent problems, newest first, at most 20. */
  errors: { url: string; reason: string }[];
  startedAt: number;
  finishedAt: number | null;
}
/** POST /sites/:id/crawl. `alreadyRunning`: this one was started before, and the request changed nothing. */
export interface CrawlStart extends CrawlJob {
  alreadyRunning: boolean;
}

export interface AdminConversation {
  id: string;
  startedAt: number;
  lastActiveAt: number;
  messages: number;
  firstQuestion: string;
  /** Of `firstQuestion`, in the team's language. From an extension. */
  translation?: Translation;
  firstPageUrl: string | null;
  unanswered: number;
  negative: number;
  /** Asked about prices, stock or the like. */
  interested: boolean;
  blocked: boolean;
  /** Members of staff who wrote in it. */
  staff: string[];
  channel: Channel;
  /** Signed in on the website or in the app, confirmed by the owner's server. */
  user: VisitorUser | null;
}
/** GET /conversations/:id. `ratingReason`: what the visitor wrote with a rating. */
export interface AdminConversationDetail extends AdminConversation {
  items: (ChatMessage & { ratingReason?: string })[];
}
export interface VisitorUser {
  id: string;
  name: string;
}

// ---- where the assistant is in use

/** GET /sites/:id/channels */
export interface ChannelStatus {
  /** Where the assistant was opened from so far, latest first. */
  seen: ChannelSeen[];
}
export interface ChannelSeen {
  channel: Channel;
  /** The website's origin, the AppID, or empty for the chat page. */
  source: string;
  firstAt: number;
  lastAt: number;
}

/** POST /sites/:id/channels/check {url?} reads one page of the website, by default its base URL, and looks for the script. */
export interface InstallCheck {
  url: string;
  result:
    | 'ok'
    /** The page has no such script. It may still be added later by JavaScript, such as a tag manager. */
    | 'missing'
    /** The page has the code in a form that JavaScript turns into a script: Next.js, plugins for speed, consent tools. */
    | 'later'
    /** data-site names another site, or none although there are several. */
    | 'wrong_site'
    /** The script comes from another server. */
    | 'wrong_server'
    /** The page's Content-Security-Policy keeps the script or its requests out. */
    | 'csp'
    /** The page's origin is not on the list of allowed websites. */
    | 'origin'
    /** The page could not be read. */
    | 'unreachable';
  /** For developers, in English: the status code, the policy that blocks, the address the script comes from. */
  detail: string;
}

/** GET /sites/:id/identity, POST /sites/:id/identity/rotate. Owners only. */
export interface IdentitySecret {
  secret: string;
}

/** GET and PUT /system/verify-files. Owners only. At most 5 text files at the root of this server. */
export interface VerifyFiles {
  files: VerifyFile[];
}
/** What WeChat and others give the owner of a domain to put there. `name` is like "MP_verify_x1Y2.txt". */
export interface VerifyFile {
  name: string;
  content: string;
}

/**
 * GET /system/deployment: what the server sees of this very request, so the console can tell what is wrong between the
 * two. Owners only. GET /system/stream-test → text/event-stream sends STREAM_TEST.frames events, one every
 * STREAM_TEST.everyMs.
 */
export interface DeploymentFacts {
  /** POPBELL_PUBLIC_URL. */
  publicUrl: string | null;
  /** Where the request was sent to, as far as the server can tell. */
  origin: string;
  https: boolean;
  /** POPBELL_TRUST_PROXY. */
  trustProxy: number;
  /** Entries in X-Forwarded-For. */
  forwardedFor: number;
  /** What kind of address the rate limits count for this request. */
  client: 'private' | 'public';
  dataWritable: boolean;
  /** Bytes, on the disk of the data directory. Null when the system does not say. */
  freeDisk: number | null;
  browser: AdminSystem['browser'];
}
export const STREAM_TEST = { frames: 4, everyMs: 250 };

// ---- live support in the console

export interface LiveConversation {
  id: string;
  siteId: string;
  siteName: string;
  stage: 'waiting' | 'active';
  agentId: string | null;
  agentName: string | null;
  since: number;
  /** Visitor messages that nobody has replied to yet. */
  unanswered: number;
  /** While waiting the visitor's latest message, then the latest of either side. */
  lastText: string;
  /** Of `lastText`, in the team's language. From an extension. */
  translation?: Translation;
  lastAt: number;
  pageUrl: string | null;
  pageTitle: string | null;
  lang: Lang;
}
export interface AdminLive {
  /** Whether the signed-in person takes conversations. */
  available: boolean;
  /** Everyone who is available now. */
  staff: { id: string; name: string }[];
  /** Waiting ones first, longest wait first. */
  conversations: LiveConversation[];
}
/** GET /live/stream → text/event-stream. */
export type AdminLiveEvent =
  /** First event, and again whenever the list or the staff changes. */
  | { type: 'live'; live: AdminLive }
  | { type: 'message'; conversationId: string; message: ChatMessage }
  /** A message that was sent before, now with its translation. From an extension. */
  | { type: 'changed'; conversationId: string; message: ChatMessage }
  | { type: 'typing'; conversationId: string }
  /** The leads or messages of a website have changed. `added`: a visitor has just left one. */
  | { type: 'contacts'; siteId: string; added?: 'lead' | 'message' };
/** POST /conversations/:id/draft: a reply for staff to check, written from the knowledge base. */
export interface LiveDraft {
  text: string;
  sources: Source[];
}

export interface AdminGap {
  id: string;
  question: string;
  count: number;
  lastAt: number;
  pageUrl: string | null;
  status: 'open' | 'resolved' | 'ignored';
  /** From an extension. `question` is in the team's language then; this is how often it came in which language, and the last wording. */
  asked?: { lang: string; count: number; last: string }[];
}

export interface AdminContact {
  id: string;
  name: string;
  contact: string;
  message: string;
  pageUrl: string | null;
  conversationId: string | null;
  /** Left after a question that showed buying interest. */
  lead: boolean;
  /** Of a lead: somebody has got in touch. */
  read: boolean;
  createdAt: number;
  /** From an extension: code of the language they wrote in, and the message in the team's language. */
  lang?: string;
  translation?: Translation;
}

export interface DailyStat {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  questions: number;
  answered: number;
  faq: number;
  cache: number;
  llm: number;
  extractive: number;
  blocked: number;
  /** For answers to visitors. */
  tokens: number;
  /** For preparing the knowledge base, including pictures that a model read. */
  prepTokens: number;
  /** Conversations handed to a person. */
  human: number;
}
/** How the questions of a period that are still stored were answered. The five numbers do not overlap. */
export interface AnswerCounts {
  /** From an FAQ entry, the cache, a model or a passage. A model that declines a question counts here as well. */
  fromContent: number;
  /** Fixed replies: greetings, thanks, the offer of a person, and questions that were declined without a model. */
  fixed: number;
  unanswered: number;
  failed: number;
  stopped: number;
}
/** From stored conversations, so nothing older than the retention period. */
export interface ChannelStat {
  channel: Channel;
  conversations: number;
  questions: number;
  unanswered: number;
  positive: number;
  negative: number;
  interested: number;
  leads: number;
}
/** Visitors who asked for a person, from stored conversations. */
export interface SupportStat {
  requests: number;
  /** Requests that got a reply by staff. */
  replied: number;
  /** Requests that nobody took in time. */
  missed: number;
  /** From the request to the first reply. Null without one. */
  medianFirstReplyMs: number | null;
}
/** GET /sites/:id/overview?days= or ?from=&to=. */
export interface AdminOverview {
  /** First and last day, YYYY-MM-DD, both included. Days begin at midnight in `timeZone`. */
  from: string;
  to: string;
  timeZone: 'UTC';
  days: DailyStat[];
  totals: {
    questions: number;
    conversations: number;
    /** 0..1, or null without questions. */
    answeredRate: number | null;
    /** Share of answers served without calling the LLM, 0..1. */
    instantRate: number | null;
    medianFirstTokenMs: number | null;
    positive: number;
    negative: number;
    /** Conversations that showed buying interest. */
    interested: number;
    leads: number;
    /** How many of those conversations left contact details, some perhaps more than once. */
    leadVisitors: number;
    /** The sums of `days`. */
    answered: number;
    blocked: number;
    tokens: number;
    prepTokens: number;
    human: number;
  };
  answers: AnswerCounts;
  /** Only channels with conversations, the busiest first. */
  channels: ChannelStat[];
  support: SupportStat;
  tokensToday: number;
  topPages: { url: string; title: string; questions: number }[];
  topGaps: AdminGap[];
}

export type LlmProviderKind = 'none' | 'anthropic' | 'openai';
/** The last failure of a model, until it works again. The server forgets it when it restarts. */
export interface LlmFailure {
  at: string;
  error: string;
}
export interface LlmBackup {
  provider: LlmProviderKind;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  failure: LlmFailure | null;
}
export const MAX_BACKUPS = 2;
export interface AdminLlm {
  provider: LlmProviderKind;
  /** OpenAI-compatible endpoints: DeepSeek, Qwen, Ollama, vLLM and others. */
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  failure: LlmFailure | null;
  /** They answer visitors, in this order, while the model above does not. */
  backups: LlmBackup[];
  embedding: { enabled: boolean; baseUrl: string; model: string; hasApiKey: boolean };
  /** The model that prepares the knowledge base and reads images. Not `separate`: the one that answers visitors. */
  prep: {
    separate: boolean;
    provider: LlmProviderKind;
    baseUrl: string;
    model: string;
    hasApiKey: boolean;
    /** Whether it can read images. Null until it was tested. */
    images: boolean | null;
  };
  /** "env" when set by environment variables and not yet overridden here. */
  source: 'env' | 'db' | 'none';
}
export interface LlmInput {
  provider: LlmProviderKind;
  baseUrl?: string;
  model?: string;
  /** Omit to keep the stored key; empty string clears it. */
  apiKey?: string;
  /** Replaces the list, at most two. Omit to keep it. An omitted key is kept for an address that is already in use. */
  backups?: { provider: LlmProviderKind; baseUrl?: string; model?: string; apiKey?: string }[];
  embedding?: { enabled: boolean; baseUrl?: string; model?: string; apiKey?: string };
  prep?: {
    separate: boolean;
    provider?: LlmProviderKind;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  };
}
/** POST /llm/test */
export interface LlmTestInput {
  /** Default: "answers". */
  use?: 'answers' | 'prep';
  /** Tests this backup, counted from 0, instead of the model that answers first. */
  backup?: number;
}
/** Of seven days in UTC, for the notification address. */
export interface SummaryNumbers {
  /** First and last day, YYYY-MM-DD. */
  from: string;
  to: string;
  questions: number;
  /** By the assistant. */
  answered: number;
  /** In the seven days before. */
  previousQuestions: number;
  leads: number;
  /** Of these leads, those nobody has marked as contacted. */
  openLeads: number;
  /** Among the questions without an answer that were asked in these days, the most frequent one. */
  topGap: string | null;
}
/** POST /sites/:id/notify/test: sends the summary of the last seven days to the saved address. */
export type NotifyTestResult =
  | { ok: true }
  /** `detail`: the HTTP status, what the chat tool says, or why there was no connection. */
  | { ok: false; problem: 'refused' | 'unreachable' | 'busy'; detail: string };
export interface LlmTestResult {
  ok: boolean;
  firstTokenMs?: number;
  sample?: string;
  /** For "prep": whether the model read the test image. */
  images?: boolean;
  error?: string;
}

/** GET /system: what this installation can do. */
export interface AdminSystem {
  /**
   * Reading pages that need JavaScript. "missing": POPBELL_CHROME is set, but there is no browser at that path. "failed": it
   * does not start, and the server log says why.
   */
  browser: 'ready' | 'off' | 'missing' | 'failed';
}

export interface Page<T> {
  items: T[];
  total: number;
}

export type DeepPartial<T> = T extends (infer U)[]
  ? U[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;
