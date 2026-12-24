import type { AdminContact, AdminGap, ChatMessage, LiveDraft, ReplyCheck } from '../../shared/api.ts';
import { type MessageRow, toMessage } from '../chat/store.ts';
import type { Services, Site } from '../contracts.ts';

/** Everything that people of the team read or write. */
export interface PeopleHooks {
  /** Adds `lang` and `translation` where they are stored. Used for every list of messages, for the team and for the visitor. */
  messages?(site: Site, messages: ChatMessage[], reader: 'team' | 'visitor'): ChatMessage[];
  gaps?(site: Site, gaps: AdminGap[]): AdminGap[];
  contacts?(site: Site, contacts: AdminContact[]): AdminContact[];
  /**
   * A visitor has written to a person, or a notification quotes this message. The message is stored and shown at once; the translation
   * follows as a change of the message. Null: there is none to show. Never throws.
   */
  visitorWrote?(site: Site, sessionId: string, message: ChatMessage): Promise<ChatMessage | null>;
  /**
   * A member of staff is about to send. Null: send as it is. "confirm": staff has to look at the translation first, because a check
   * failed or it speaks of money, dates or promises. `confirmed`: see ReplyCheck. A failure is "failed" and never null, or the visitor
   * would get words in a language they do not read.
   */
  staffWrites?(
    site: Site,
    sessionId: string,
    text: string,
    options: { confirmed: string | null },
  ): Promise<StaffText | null>;
  /**
   * The message with what `staffWrites` gave for it, in the transaction that stores it. Nothing is sent unless this says true: the
   * visitor would get the message without its translation.
   */
  staffWrote?(site: Site, sessionId: string, message: ChatMessage): boolean;
  /** A visitor has left contact details. Null: the message needs no translation. */
  contactLeft?(site: Site, contact: AdminContact): Promise<AdminContact | null>;
  /** A reply for staff to check, in the language they write. Null: it stays as it is. */
  draft?(site: Site, sessionId: string, draft: LiveDraft): Promise<LiveDraft | null>;
  /** Language of notifications and the weekly summary. Null: as before. */
  teamLanguage?(site: Site): 'zh' | 'en' | null;
}

export type StaffText = { state: 'send'; message: Pick<ChatMessage, 'lang' | 'translation'> } | ReplyCheck;

/** Pass the services themselves and not a copy: the add-on is loaded after the parts that ask for it. */
export type PeopleHost = Pick<Services, 'log'> & Partial<Pick<Services, 'extension'>>;

/** The hooks of an add-on that is active now, or null. */
export function peopleOf({ extension, log }: PeopleHost): PeopleHooks | null {
  try {
    return (extension?.isActive() && extension.people) || null;
  } catch (err) {
    log.error('The add-on failed', { error: String(err) });
    return null;
  }
}

/** What a hook says, or `otherwise` when there is none or it throws. */
export function askPeople<T>(
  host: PeopleHost,
  call: (people: PeopleHooks) => T | undefined,
  otherwise: T,
): T {
  const people = peopleOf(host);
  if (!people) return otherwise;
  try {
    return call(people) ?? otherwise;
  } catch (err) {
    host.log.error('The add-on failed', { error: String(err) });
    return otherwise;
  }
}

/**
 * The same for hooks that take time. Null at once without the hook, so that everything goes on in the same moment as without an
 * add-on. Otherwise a promise that never fails.
 */
export function awaitPeople<T>(
  host: PeopleHost,
  call: (people: PeopleHooks) => Promise<T | null> | undefined,
): Promise<T | null> | null {
  return (
    askPeople(host, call, null)?.catch((err) => {
      host.log.error('The add-on failed', { error: String(err) });
      return null;
    }) ?? null
  );
}

/** Null when it takes longer than this. The work goes on. */
export async function within<T>(ms: number, work: Promise<T | null>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Messages of one website as this reader gets them. */
export const messagesFor = (
  host: PeopleHost,
  site: Site,
  messages: ChatMessage[],
  reader: 'team' | 'visitor',
): ChatMessage[] => askPeople(host, (people) => people.messages?.(site, messages, reader), messages);

/** `lang` and `translation` of stored messages for the team, by id. For lists that show only a part of a message. */
export function translationsOf(
  host: PeopleHost & Pick<Services, 'db' | 'sites'>,
  ids: (string | null)[],
): Map<string, Pick<ChatMessage, 'lang' | 'translation'>> {
  const found = new Map<string, Pick<ChatMessage, 'lang' | 'translation'>>();
  if (ids.length === 0 || !peopleOf(host)?.messages) return found;
  const rows = host.db
    .prepare('SELECT m.* FROM json_each(?) one JOIN messages m ON m.id = one.value')
    .all(JSON.stringify(ids)) as unknown as (MessageRow & { site_id: string })[];
  for (const siteId of new Set(rows.map((row) => row.site_id))) {
    const site = host.sites.get(siteId);
    if (!site) continue;
    const own = rows.filter((row) => row.site_id === siteId);
    for (const { id, lang, translation } of messagesFor(host, site, own.map(toMessage), 'team')) {
      if (lang || translation) found.set(id, { ...(lang && { lang }), ...(translation && { translation }) });
    }
  }
  return found;
}
