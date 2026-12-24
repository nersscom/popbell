import { computed, signal } from '@preact/signals';
import { type AdminMe, type AdminSite, DUTIES, type Duty, type Lang } from '../../shared/api.ts';
import { api, setCsrf } from './api.ts';
import { type Route, route } from './router.ts';

export function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode: the choice lasts until the page is closed.
  }
}

// ---------------------------------------------------------------- language and theme

function initialLang(): Lang {
  // The website links to the trial console in the language of its reader.
  const saved = new URLSearchParams(location.search ?? '').get('lang') ?? stored('popbell-admin-lang');
  if (saved === 'zh' || saved === 'en') return saved;
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export const lang = signal<Lang>(initialLang());

export function setLang(value: Lang): void {
  lang.value = value;
  store('popbell-admin-lang', value);
  document.documentElement.lang = value === 'zh' ? 'zh-CN' : 'en';
}

export type ThemeChoice = 'auto' | 'light' | 'dark';
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const savedTheme = stored('popbell-admin-theme');
export const theme = signal<ThemeChoice>(
  savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : 'auto',
);

function applyTheme(): void {
  const dark = theme.value === 'dark' || (theme.value === 'auto' && systemDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function setTheme(value: ThemeChoice): void {
  theme.value = value;
  store('popbell-admin-theme', value);
  applyTheme();
}

export function initPreferences(): void {
  setLang(lang.value);
  applyTheme();
  systemDark.addEventListener('change', applyTheme);
}

// ---------------------------------------------------------------- session and sites

export const me = signal<AdminMe | null>(null);
export const sites = signal<AdminSite[]>([]);

export function setMe(value: AdminMe): void {
  setCsrf(value.csrf);
  me.value = value;
}

export type { Duty };

/** What the signed-in person may do. The server checks again; this only decides what is shown. */
export const can = (duty: Duty): boolean => {
  const user = me.value?.user;
  return user !== undefined && DUTIES[user.role].includes(duty);
};

/** The duty that each page takes. Pages for everybody are not listed. */
const PAGE_DUTIES: Partial<Record<Route['page'], Duty>> = {
  overview: 'inbox',
  live: 'inbox',
  conversations: 'inbox',
  leads: 'inbox',
  messages: 'inbox',
  prep: 'knowledge',
  knowledge: 'knowledge',
  gaps: 'knowledge',
  appearance: 'manage',
  channels: 'manage',
  settings: 'manage',
  setup: 'manage',
  'new-site': 'manage',
  model: 'manage',
  team: 'manage',
  keys: 'manage',
};

export const mayOpen = (page: Route['page']): boolean => {
  const duty = PAGE_DUTIES[page];
  return duty === undefined || can(duty);
};

export async function refreshSites(): Promise<void> {
  sites.value = await api.sites();
}

export function putSite(site: AdminSite): void {
  const known = sites.value.some((s) => s.id === site.id);
  sites.value = known ? sites.value.map((s) => (s.id === site.id ? site : s)) : [...sites.value, site];
}

export function dropSite(id: string): void {
  sites.value = sites.value.filter((s) => s.id !== id);
}

/** Keeps the counters in the navigation in step with an action taken on a page. */
export function bumpStat(siteId: string, key: keyof AdminSite['stats'], by: number): void {
  sites.value = sites.value.map((s) =>
    s.id === siteId ? { ...s, stats: { ...s.stats, [key]: Math.max(0, s.stats[key] + by) } } : s,
  );
}

export const currentSite = computed<AdminSite | null>(() => {
  const r = route.value;
  if ('siteId' in r) return sites.value.find((s) => s.id === r.siteId) ?? null;
  const last = stored('popbell-admin-site');
  return sites.value.find((s) => s.id === last) ?? sites.value[0] ?? null;
});

export function rememberSite(id: string): void {
  store('popbell-admin-site', id);
}

// ---------------------------------------------------------------- unsaved changes

/** Each may bring its own question for whoever is about to leave. */
const dirtyForms = new Map<symbol, (() => Question) | undefined>();

export function markDirty(key: symbol, dirty: boolean, question?: () => Question): void {
  if (dirty) dirtyForms.set(key, question);
  else dirtyForms.delete(key);
}

/** For leaving a page on purpose, right after saving or deleting what it showed. */
export function forgetChanges(): void {
  dirtyForms.clear();
}

/** The question of what was opened last and has one. */
export const leaveQuestion = (): Question | undefined =>
  [...dirtyForms.values()].filter((question) => question !== undefined).at(-1)?.();

export const hasUnsavedChanges = (): boolean => dirtyForms.size > 0;

// ---------------------------------------------------------------- toasts and questions

export interface Toast {
  id: number;
  text: string;
  /** "call": a visitor asks for attention. */
  tone: 'ok' | 'error' | 'call';
  action?: { label: string; run: () => void };
}

export const toasts = signal<Toast[]>([]);
let toastId = 0;

export function toast(text: string, tone: Toast['tone'] = 'ok', action?: Toast['action']): void {
  toastId += 1;
  const id = toastId;
  toasts.value = [
    ...toasts.value.filter((other) => other.text !== text).slice(-2),
    { id, text, tone, action },
  ];
  setTimeout(() => dismissToast(id), tone === 'error' || action ? 8000 : 3500);
}

export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

export interface Question {
  title: string;
  body: string;
  confirm: string;
  danger?: boolean;
  /** The confirm button stays disabled until this exact text is typed. */
  typed?: string;
}

export const question = signal<(Question & { answer: (ok: boolean) => void }) | null>(null);

export function ask(q: Question): Promise<boolean> {
  question.value?.answer(false);
  return new Promise((resolve) => {
    question.value = {
      ...q,
      answer: (ok) => {
        question.value = null;
        resolve(ok);
      },
    };
  });
}

/** Set while the session has expired; `done` is called after a new login. */
export const loginPrompt = signal<{ needsLogin: boolean; done: () => void } | null>(null);
let pendingLogin: Promise<void> | null = null;

export function promptLogin({ needsLogin = false }: AdminMe): Promise<void> {
  pendingLogin ??= new Promise<void>((resolve) => {
    const done = () => {
      loginPrompt.value = null;
      pendingLogin = null;
      resolve();
    };
    loginPrompt.value = { needsLogin, done };
  });
  return pendingLogin;
}

export const tryOpen = signal(false);
/** What to ask as soon as the trial opens. */
export const tryQuestion = signal('');
export function tryOut(question = ''): void {
  tryQuestion.value = question;
  tryOpen.value = true;
}

export const findOpen = signal(false);

/** Takes the place of the page title in the browser tab while somebody waits. */
export const callout = signal('');
