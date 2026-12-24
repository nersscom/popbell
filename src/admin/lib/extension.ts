import { computed, signal } from '@preact/signals';
import type { ComponentChildren, ComponentType } from 'preact';
import type {
  AdminContact,
  AdminFaq,
  AdminGap,
  AdminSite,
  ChatMessage,
  Duty,
  Lang,
  ReplyCheck,
} from '../../shared/api.ts';
import type { Translation } from '../../shared/languages.ts';
import type { IconName } from '../ui/Icon.tsx';
import { me } from './store.ts';

/**
 * Where an add-on of the server can put something into the console. Each place is optional, and without an add-on nothing
 * is shown for it. The script of the add-on exports these as its default. What it may use of ours is listed in host.ts.
 */
export interface ConsoleExtension {
  /** A part of the settings of a website, between answers and handoff. */
  settings?: SettingsPlace;
  /** Pages that belong to no website, at #/extension/<name>. */
  pages?: PagePlace[];
  /** At the top of the overview. */
  overview?: ComponentType<{ site: AdminSite }>;
  /** Above the list of FAQ entries. */
  faqs?: ComponentType<{ site: AdminSite; faqs: AdminFaq[] }>;
  /** Below an open FAQ entry. */
  faq?: ComponentType<{ site: AdminSite; faq: AdminFaq }>;
  /** The text of a message. */
  message?: ComponentType<{ site: AdminSite; message: ChatMessage; show: Show }>;
  /** What somebody said, in one line of a list or in a notification. */
  brief?: (text: string, translation: Translation | undefined) => string;
  /** Above the messages of a stored conversation. */
  conversation?: ComponentType<{ site: AdminSite; id: string; items: ChatMessage[]; reload: () => void }>;
  /** Below the text of an unanswered question. */
  gap?: ComponentType<{ site: AdminSite; gap: AdminGap }>;
  /** What somebody wrote who left contact details. `brief`: in one line of a list, without buttons. */
  contact?: ComponentType<{ site: AdminSite; contact: AdminContact; brief: boolean; show: Show }>;
  /** Above the field in which staff write to a visitor. */
  composer?: ComponentType<{ site: AdminSite; items: ChatMessage[] }>;
  /** While a message of staff is on its way. The children are what is shown without the add-on. */
  sending?: ComponentType<{ site: AdminSite; items: ChatMessage[]; children: ComponentChildren }>;
  /** In place of a message of staff that the server does not send before somebody has decided. */
  reply?: ComponentType<{
    text: string;
    check: ReplyCheck;
    /** Tries again. `confirmed`: what goes out, see ReplyCheck. */
    send: (confirmed?: string) => void;
    /** Puts the text back into the field. */
    takeBack: () => void;
  }>;
}

/** Shows a text the way it would look without the add-on. */
export type Show = (text: string) => ComponentChildren;

export interface SettingsPlace {
  /** settings/<id> leads there. */
  id: string;
  title: Record<Lang, string>;
  intro?: Record<Lang, string>;
  /** For the finder: labels on the screen, and other names that people type. */
  labels: Record<Lang, string[]>;
  also?: string;
  /** Calls `form` after each rendering, so that its changes are saved together with the others. */
  view: ComponentType<{ site: AdminSite; form: (part: FormPart) => void }>;
}

export interface FormPart {
  dirty: boolean;
  invalid: boolean;
  save: () => Promise<void>;
  reset: () => void;
}

export interface PagePlace {
  name: string;
  title: Record<Lang, string>;
  icon: IconName;
  duty: Duty;
  view: ComponentType;
}

const loaded = signal<ConsoleExtension | null>(null);
/** The add-on is there, but its script did not arrive or did not run. */
export const extensionFailed = signal(false);
let loading: Promise<void> | null = null;

/** Empty unless the server has an add-on and its script has arrived. */
export const extension = computed<ConsoleExtension>(() => (me.value?.extension && loaded.value) || {});

export const inBrief = (text: string, translation: Translation | undefined): string =>
  extension.value.brief?.(text, translation) ?? text;

const fetchScript = (): Promise<{ default: ConsoleExtension }> =>
  import(/* @vite-ignore */ new URL('./extension.js', import.meta.url).href);

/** Loads the script of the add-on, once for as long as the page is open. Never throws. */
export function loadExtension(fetch = fetchScript): Promise<void> {
  if (!me.value?.extension) return Promise.resolve();
  loading ??= fetch().then(
    (script) => {
      loaded.value = script.default;
    },
    (error) => {
      console.warn('The add-on of the console could not be loaded.', error);
      extensionFailed.value = true;
    },
  );
  return loading;
}
