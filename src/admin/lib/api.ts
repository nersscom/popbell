import type {
  AdminContact,
  AdminConversation,
  AdminConversationDetail,
  AdminDocument,
  AdminDocumentDetail,
  AdminFaq,
  AdminGap,
  AdminLive,
  AdminLlm,
  AdminMe,
  AdminOverview,
  AdminSite,
  AdminSystem,
  AdminUser,
  ApiError,
  ApiKey,
  ApiKeyInput,
  ApiKeyList,
  ApiKeyPatch,
  AuditEntry,
  ChannelStatus,
  CrawlJob,
  ErrorCode,
  IdentitySecret,
  InstallCheck,
  Invitation,
  InvitedUser,
  Lang,
  LiveDraft,
  LlmInput,
  LlmTestInput,
  LlmTestResult,
  NewApiKey,
  NotifyTestResult,
  OkResponse,
  Page,
  PrepDecision,
  PrepItem,
  PrepItemStatus,
  PrepMap,
  PrepSourceDecision,
  PrepStatus,
  ReplyCheck,
  SayResponse,
  SiteInput,
  UserInput,
  UserPatch,
  VerifyFile,
  VerifyFiles,
} from '../../shared/api.ts';
import type { FileProblem } from '../../shared/files.ts';
import { API } from './base.ts';

export class RequestError extends Error {
  constructor(
    readonly code: ErrorCode | 'network',
    message: string,
    readonly status = 0,
    readonly retryAfter?: number,
    /** Why a file was refused. */
    readonly problem?: FileProblem,
    /** A message of staff was not sent: somebody has to decide about its translation first. */
    readonly reply?: ReplyCheck,
  ) {
    super(message);
  }
}

let csrf = '';
let relogin: ((now: AdminMe) => Promise<void>) | null = null;
let recheck: ((now: AdminMe) => boolean) | null = null;

export function setCsrf(token: string | undefined): void {
  csrf = token ?? '';
}

/** Called when the session has expired. The request waits for the new login and is then sent again. */
export function onSessionExpired(handler: (now: AdminMe) => Promise<void>): void {
  relogin = handler;
}

/**
 * Called when a request was refused although someone is signed in, for example because the role has changed. Returns
 * whether it is still the same person.
 */
export function onRefused(handler: (now: AdminMe) => boolean): void {
  recheck = handler;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function send(method: Method, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['X-Popbell-CSRF'] = csrf;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  try {
    return await fetch(API + path, { method, headers, body: payload, signal, credentials: 'same-origin' });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new RequestError('network', 'network');
  }
}

async function toError(res: Response): Promise<RequestError> {
  const body = (await res.json().catch(() => null)) as Partial<ApiError> | null;
  const e = body?.error;
  return new RequestError(
    e?.code ?? 'internal',
    e?.message ?? `HTTP ${res.status}`,
    res.status,
    e?.retryAfter,
    e?.problem,
    e?.reply,
  );
}

/** These work without a session, so their 401 means a wrong password or token. */
const PUBLIC = new Set(['setup', 'login', 'invitation', 'join']);

/** Returns whether sending the request again makes sense. */
async function recover(status: number): Promise<boolean> {
  const res = await send('GET', 'me', undefined);
  const me = (await res.json()) as AdminMe;
  if (me.state !== 'ready') {
    await relogin?.(me);
    return true;
  }
  // 403 with a new token: another tab signed in again, and this one still held the old one.
  // 403 otherwise: the role does not allow it. 401 with a valid session: the own password was wrong.
  const outdated = me.csrf !== csrf;
  setCsrf(me.csrf);
  const samePerson = recheck?.(me) ?? true;
  return status === 403 && outdated && samePerson;
}

export async function request<T>(
  method: Method,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  let res = await send(method, path, body, signal);
  // In the trial console this is no question of who is signed in.
  const mayRecover = !PUBLIC.has(path) && !(res.status === 403 && API.startsWith('/try/'));
  if ((res.status === 401 || res.status === 403) && mayRecover && (await recover(res.status))) {
    res = await send(method, path, body, signal);
  }
  if (!res.ok) throw await toError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

type Query = Record<string, string | number | undefined>;

function withQuery(path: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

export type ConversationFilter = 'all' | 'unanswered' | 'negative' | 'interested';
export type ConversationDetail = AdminConversationDetail;

const get = <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal);
const enc = encodeURIComponent;

/** How many pages of a website are read, unless the owner says otherwise: the first time as well as later. */
export const PAGES_TO_READ = 500;

export const api = {
  me: () => get<AdminMe>('me'),
  setup: (token: string, password: string) => request<AdminMe>('POST', 'setup', { token, password }),
  login: (password: string, login?: string) => request<AdminMe>('POST', 'login', { login, password }),
  invitation: (code: string) => request<InvitedUser>('POST', 'invitation', { code }),
  join: (code: string, password: string) => request<AdminMe>('POST', 'join', { code, password }),
  logout: () => request<OkResponse>('POST', 'logout'),
  changePassword: (current: string, next: string) =>
    request<OkResponse>('POST', 'password', { current, next }),
  rename: (name: string) => request<AdminMe>('PATCH', 'me', { name }),

  users: (signal?: AbortSignal) => get<AdminUser[]>('users', signal),
  createUser: (input: UserInput) => request<Invitation>('POST', 'users', input),
  updateUser: (id: string, change: UserPatch) => request<AdminUser>('PATCH', `users/${enc(id)}`, change),
  inviteUser: (id: string, password?: string) =>
    request<Invitation>('POST', `users/${enc(id)}/invite`, { password }),
  deleteUser: (id: string, password?: string) =>
    request<OkResponse>('DELETE', `users/${enc(id)}`, { password }),
  audit: (offset: number, limit: number, signal?: AbortSignal) =>
    get<Page<AuditEntry>>(withQuery('audit', { offset, limit }), signal),

  keys: (signal?: AbortSignal) => get<ApiKeyList>('keys', signal),
  /** The only answer that holds the key. */
  createKey: (input: ApiKeyInput) => request<NewApiKey>('POST', 'keys', input),
  updateKey: (id: string, change: ApiKeyPatch) => request<ApiKey>('PATCH', `keys/${enc(id)}`, change),
  deleteKey: (id: string) => request<OkResponse>('DELETE', `keys/${enc(id)}`),

  sites: () => get<AdminSite[]>('sites'),
  createSite: (input: SiteInput) => request<AdminSite>('POST', 'sites', input),
  site: (id: string) => get<AdminSite>(`sites/${enc(id)}`),
  updateSite: (id: string, input: Partial<SiteInput>) =>
    request<AdminSite>('PATCH', `sites/${enc(id)}`, input),
  testNotify: (id: string) => request<NotifyTestResult>('POST', `sites/${enc(id)}/notify/test`),
  deleteSite: (id: string) => request<OkResponse>('DELETE', `sites/${enc(id)}`),
  overview: (id: string, days: number, signal?: AbortSignal) =>
    get<AdminOverview>(`sites/${enc(id)}/overview?days=${days}`, signal),

  documents: (id: string, query: { q?: string; offset?: number; limit?: number }, signal?: AbortSignal) =>
    get<Page<AdminDocument>>(withQuery(`sites/${enc(id)}/documents`, query), signal),
  addText: (id: string, title: string, content: string) =>
    request<AdminDocumentDetail>('POST', `sites/${enc(id)}/documents`, { title, content }),
  upload: (id: string, file: File) => {
    const form = new FormData();
    form.set('file', file);
    return request<AdminDocumentDetail>('POST', `sites/${enc(id)}/files`, form);
  },
  document: (docId: string, signal?: AbortSignal) =>
    get<AdminDocumentDetail>(`documents/${enc(docId)}`, signal),
  updateDocument: (docId: string, input: { title?: string; content?: string; suggestions?: string[] }) =>
    request<AdminDocumentDetail>('PATCH', `documents/${enc(docId)}`, input),
  deleteDocument: (docId: string) => request<OkResponse>('DELETE', `documents/${enc(docId)}`),

  crawl: (id: string, input: { startUrl?: string; maxPages?: number } = {}) =>
    request<CrawlJob>('POST', `sites/${enc(id)}/crawl`, { maxPages: PAGES_TO_READ, ...input }),
  crawls: (id: string, signal?: AbortSignal) => get<CrawlJob[]>(`sites/${enc(id)}/crawls`, signal),
  cancelCrawl: (jobId: string) => request<OkResponse>('POST', `crawls/${enc(jobId)}/cancel`),

  faqs: (id: string, signal?: AbortSignal) => get<AdminFaq[]>(`sites/${enc(id)}/faqs`, signal),
  createFaq: (id: string, input: Pick<AdminFaq, 'question' | 'answer'> & Partial<AdminFaq>) =>
    request<AdminFaq>('POST', `sites/${enc(id)}/faqs`, input),
  updateFaq: (faqId: string, input: Partial<AdminFaq>) =>
    request<AdminFaq>('PATCH', `faqs/${enc(faqId)}`, input),
  deleteFaq: (faqId: string) => request<OkResponse>('DELETE', `faqs/${enc(faqId)}`),
  importFaqs: (id: string, csv: string) =>
    request<{ imported: number; skipped?: number }>('POST', `sites/${enc(id)}/faqs/import`, { csv }),

  prep: (id: string, signal?: AbortSignal) => get<PrepStatus>(`sites/${enc(id)}/prep`, signal),
  /** `lang` is what the owner reads: reasons are written in it. */
  startPrep: (id: string, lang: Lang, everything = false) =>
    request<PrepStatus>('POST', `sites/${enc(id)}/prep`, { everything, lang }),
  stopPrep: (id: string) => request<PrepStatus>('POST', `sites/${enc(id)}/prep/stop`),
  prepItems: (
    id: string,
    query: { status: PrepItemStatus | 'open'; offset?: number; limit?: number },
    signal?: AbortSignal,
  ) => get<Page<PrepItem>>(withQuery(`sites/${enc(id)}/prep/items`, query), signal),
  prepMap: (id: string, signal?: AbortSignal) => get<PrepMap>(`sites/${enc(id)}/prep/map`, signal),
  settlePrep: (itemId: string, decision: PrepDecision) =>
    request<PrepItem>('POST', `prep/items/${enc(itemId)}/settle`, decision),
  ignorePrep: (itemId: string, ignored: boolean) =>
    request<PrepItem>('POST', `prep/items/${enc(itemId)}/ignore`, { ignored }),
  decidePrepSource: (id: string, decision: PrepSourceDecision) =>
    request<PrepStatus>('POST', `sites/${enc(id)}/prep/sources`, decision),

  conversations: (
    id: string,
    query: { q?: string; filter?: ConversationFilter; offset?: number; limit?: number },
    signal?: AbortSignal,
  ) => get<Page<AdminConversation>>(withQuery(`sites/${enc(id)}/conversations`, query), signal),
  conversation: (id: string, signal?: AbortSignal) =>
    get<ConversationDetail>(`conversations/${enc(id)}`, signal),
  blockConversation: (id: string, blocked: boolean) =>
    request<unknown>('PATCH', `conversations/${enc(id)}`, { blocked }),
  deleteConversation: (id: string) => request<OkResponse>('DELETE', `conversations/${enc(id)}`),

  live: () => get<AdminLive>('live'),
  setAvailable: (on: boolean) => request<AdminLive>('PUT', 'live/available', { on }),
  claim: (id: string) => request<unknown>('POST', `conversations/${enc(id)}/claim`),
  reply: (id: string, input: { text: string; clientId: string; confirmed?: string }, signal: AbortSignal) =>
    request<SayResponse>('POST', `conversations/${enc(id)}/messages`, input, signal),
  staffTyping: (id: string) => request<unknown>('POST', `conversations/${enc(id)}/typing`),
  release: (id: string) => request<unknown>('POST', `conversations/${enc(id)}/release`),
  draft: (id: string) => request<LiveDraft>('POST', `conversations/${enc(id)}/draft`),

  gaps: (id: string, status: AdminGap['status'], signal?: AbortSignal) =>
    get<AdminGap[]>(withQuery(`sites/${enc(id)}/gaps`, { status }), signal),
  setGapStatus: (gapId: string, status: AdminGap['status']) =>
    request<unknown>('PATCH', `gaps/${enc(gapId)}`, { status }),
  answerGap: (gapId: string, answer: string) =>
    request<unknown>('POST', `gaps/${enc(gapId)}/answer`, { answer }),

  contacts: (id: string, kind: 'leads' | 'messages', signal?: AbortSignal) =>
    get<AdminContact[]>(withQuery(`sites/${enc(id)}/contacts`, { kind }), signal),
  markContact: (contactId: string, read: boolean) =>
    request<unknown>('PATCH', `contacts/${enc(contactId)}`, { read }),
  deleteContact: (contactId: string) => request<OkResponse>('DELETE', `contacts/${enc(contactId)}`),

  channels: (id: string, signal?: AbortSignal) => get<ChannelStatus>(`sites/${enc(id)}/channels`, signal),
  checkInstall: (id: string, url: string) =>
    request<InstallCheck>('POST', `sites/${enc(id)}/channels/check`, { url }),
  identity: (id: string) => get<IdentitySecret>(`sites/${enc(id)}/identity`),
  rotateIdentity: (id: string) => request<IdentitySecret>('POST', `sites/${enc(id)}/identity/rotate`),

  verifyFiles: (signal?: AbortSignal) => get<VerifyFiles>('system/verify-files', signal),
  saveVerifyFiles: (files: VerifyFile[]) => request<VerifyFiles>('PUT', 'system/verify-files', { files }),
  system: (signal?: AbortSignal) => get<AdminSystem>('system', signal),
  llm: () => get<AdminLlm>('llm'),
  saveLlm: (input: LlmInput) => request<AdminLlm>('PUT', 'llm', input),
  testLlm: (input: LlmTestInput) => request<LlmTestResult>('POST', 'llm/test', input),
};
