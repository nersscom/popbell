import type {
  BootResponse,
  ChatMessage,
  HumanState,
  Source,
  Suggestion,
  WidgetConfig,
} from '../shared/api.ts';
import type { Bridge } from './bridge.ts';
import type { Conversation, Turn } from './conversation.ts';
import type { Human } from './human.ts';
import { cleanUrl } from './page.ts';
import type { Store } from './storage.ts';
import type { Theme } from './theme.ts';

/** Per-tab state that survives page loads. */
export interface UiState {
  open?: boolean;
  /** How the visitor wants the panel. Without it, the way the owner has set. */
  view?: WidgetConfig['appearance']['view'];
  draft?: string;
  quote?: string;
  scroll?: number;
  /** Proactive questions were dismissed for this session. */
  quiet?: boolean;
  /** Brand colour found on an earlier page of this visit. */
  accent?: string;
  /** That page was dark. */
  dark?: boolean;
  /** Passage to mark after navigating to a source. */
  target?: { url: string; snippet: string };
  /** Quotes by question id: the server does not keep them. */
  quotes?: Record<string, string>;
  /** Id of the newest message the visitor has seen here. */
  seen?: string;
  /** Messages to staff that the server does not have yet. */
  unsent?: Turn[];
  /** Who has signed in on the chat page: the hash and the name. */
  user?: [string, string];
}

/** Last known content, so an open panel is there on the next page before the network answers. */
export interface Snapshot extends Pick<BootResponse, 'words' | 'languages'> {
  config: WidgetConfig;
  /** The language that `words` were asked for. */
  tag: string;
  messages: ChatMessage[];
  human: HumanState | null;
}

/** What the views need from the application. */
export interface App {
  config: WidgetConfig;
  readonly chat: Conversation;
  readonly human: Human;
  /** A person can be offered now. */
  readonly canTalk: boolean;
  readonly theme: Theme;
  /** What is around the chat page. Null on a website. */
  readonly host: Bridge | null;
  readonly ui: UiState;
  save(): void;
  suggestions: Suggestion[];
  /** What the visitor can choose from. Empty when there is no choice. */
  readonly languages: { code: string; name: string }[];
  /** Shows the window in this language, and has answers written in it. */
  choose(code: string): Promise<void>;
  page: { url: string; label: string };
  /** The name of whoever is signed in on the chat page, empty when it is not known. Null for nobody. */
  readonly user: string | null;
  ask(text: string): void;
  /** Asks for a person, or opens the contact form when nobody is available. */
  talk(): void;
  /** Asks the question behind a failed answer again. */
  retry(answer: Turn): void;
  /** Sends a message again that staff did not get. */
  resend(turn: Turn): void;
  prepare(): void;
  open(): void;
  close(): void;
  /** The visitor is looking at the page this source comes from. */
  isHere(source: Source): boolean;
  /** False when this page no longer has the passage. */
  openSource(source: Source): boolean;
  link(url: string, sources: Source[]): string | null;
  /** False when it could not be saved. The visitor has been told. */
  feedback(turn: Turn, rating: 1 | -1 | null, reason?: string): Promise<boolean>;
  contact(input: { name: string; contact: string; message: string }): Promise<void>;
  startOver(): Promise<void>;
  announce(text: string): void;
}

export function readJson<T>(store: Store, key: string): T | null {
  try {
    return JSON.parse(store.get(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** "Pricing | Gulu Roast" on the site "Gulu Roast (demo)" is "Pricing". */
export function pageLabel(title: string, siteName: string): string {
  const parts = title.split(/\s+[|·•–—-]\s+|\s*[|｜_]\s*/).filter(Boolean);
  const rest = parts.filter((part) => !siteName.toLowerCase().includes(part.toLowerCase()));
  return (rest.length ? rest : parts).join(' · ').slice(0, 120);
}

/** The parts of an address that do not change the page, as the server's normalizeUrl sees them. */
const NOISE = [
  /^https?:\/\/(www\.)?/,
  /\b(utm_\w+|[a-z]*clid|_g[al]|spm|scm|ref)=[^&#]*&?/g,
  /[?&]$/,
  /\/(index\.\w+)?(?=$|[?#])/,
];

export function samePage(a: string | null, b: string | null): boolean {
  const key = (url: string | null) =>
    NOISE.reduce((text, noise) => text.replace(noise, ''), url ? cleanUrl(url) : '');
  return key(a) === key(b);
}

export const isPhone = () => matchMedia('(max-width: 520px), (max-height: 460px)').matches;
