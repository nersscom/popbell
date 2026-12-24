import type { AdminContact, Lang, NotifyTestResult, SummaryNumbers } from '../../shared/api.ts';
import type { Translation } from '../../shared/languages.ts';
import type { Services, Site } from '../contracts.ts';
import { awaitPeople, type PeopleHost, within } from '../extension/people.ts';
import { SlidingWindow } from '../security/limiter.ts';
import { safeFetch } from '../security/ssrf.ts';
import { teamLanguage } from '../team-language.ts';

const TIMEOUT_MS = 5_000;
/** Of each kind and site. WeCom and DingTalk take 20 messages a minute, and DingTalk then blocks for ten minutes. */
const PER_MINUTE = 8;
/** A notification goes out without a translation that takes longer. */
export const TRANSLATION_MS = 8_000;

export interface ContactMessage {
  id: string;
  name: string;
  contact: string;
  message: string;
  /** Left after a question that showed buying interest. */
  lead: boolean;
  pageUrl: string | null;
  conversationId: string | null;
  createdAt: number;
}

export interface WaitingVisitor {
  conversationId: string;
  question: string;
  /** Of the question. From an add-on. */
  translation?: Translation | undefined;
  pageUrl: string | null;
  /** Of the visitor. It decides only while nobody knows what the team reads. */
  lang: Lang;
}

/** Null without an address. */
export type Delivery = NotifyTestResult | null;

export interface Webhook {
  /** `lang`: see WaitingVisitor. */
  contactCreated(site: Site, contact: ContactMessage, lang: Lang): void;
  humanWaiting(site: Site, visitor: WaitingVisitor): void;
  summary(site: Site, numbers: SummaryNumbers, lang: Lang, kind: 'weekly' | 'trial'): Promise<Delivery>;
}

/** One of the chat tools whose group bots expect their own format. */
interface Bot {
  host: RegExp;
  /** For the whole text, in UTF-8. */
  maxBytes: number;
  body(text: string): object;
  /** These tools answer 200 and say in the body what went wrong. */
  problem?(answer: Record<string, unknown>): string | null;
}

const failure = (code: unknown, message: unknown) =>
  code === undefined || code === 0 ? null : `${code} ${String(message).slice(0, 200)}`;
/** "<" would start a mention such as "everyone", and visitors must not be able to ring a whole group. */
const withoutTags = (text: string) => text.replaceAll('<', '＜');

/** Also control characters, and the ones that turn the direction of text round. */
const BREAKS = /[\s\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu;
const QUOTES = /["“”„‟＂]/g;
/** An email address stays as it is. Otherwise a dot before letters makes a chat tool see a web address. */
const ADDRESS_PARTS =
  /[\w.+-]{1,64}@(?:[a-z\d-]{1,63}\.){1,4}[a-z]{2,}(?![\w/-]|[.:?#][\p{L}\p{N}])|:(?=\/\/)|(?<=[\p{L}\p{N}-])\.(?=\p{L}{2})/giu;

/**
 * What a visitor wrote, for a line of the announcement: on one line and in quotes, so that it cannot pass for a line
 * of ours, and with addresses taken apart, so that nobody in the group can click on them.
 */
function quoted(text: string): string {
  const flat = text.replace(BREAKS, ' ').trim().replace(QUOTES, "'");
  return flat && `“${flat.replace(ADDRESS_PARTS, (part) => (part.length > 1 ? part : `[${part}]`))}”`;
}

const BOTS: Bot[] = [
  {
    // WeCom, https://developer.work.weixin.qq.com/document/path/91770
    host: /^qyapi\.weixin\.qq\.com$/,
    maxBytes: 2048,
    body: (text) => ({ msgtype: 'text', text: { content: withoutTags(text) } }),
    problem: ({ errcode, errmsg }) => failure(errcode, errmsg),
  },
  {
    // DingTalk, https://open.dingtalk.com/document/orgapp/custom-bot-to-send-group-chat-messages
    host: /^oapi\.dingtalk\.com$/,
    maxBytes: 15_000,
    body: (text) => ({ msgtype: 'text', text: { content: withoutTags(text) } }),
    problem: ({ errcode, errmsg }) => failure(errcode, errmsg),
  },
  {
    // Feishu and Lark, https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot
    host: /^open\.(feishu\.cn|larksuite\.com)$/,
    maxBytes: 15_000,
    body: (text) => ({ msg_type: 'text', content: { text: withoutTags(text) } }),
    problem: ({ code, msg }) => failure(code, msg),
  },
  {
    // Slack, https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
    host: /^hooks\.slack(-gov)?\.com$/,
    maxBytes: 15_000,
    body: (text) => ({
      text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    }),
  },
];

const TEXTS = {
  zh: {
    colon: '：',
    lead: '新线索',
    guess: '是否想买是系统按用词推测的，请以访客的原话为准。',
    waiting: '有访客在等人工客服',
    page: '页面：',
    open: '打开：',
    original: '原文：',
    weekly: (days: string) => `上周小结（${days}）`,
    trial: (days: string) => `最近 7 天小结（${days}）`,
    quiet: '这几天没有访客提问。',
    asked: (n: number, answered: number) =>
      `访客问了 ${n} 个问题，助手${answered === n ? '都答上了' : `答上了 ${answered} 个`}。`,
    before: (n: number) => `前 7 天问了 ${n} 个。`,
    leads: (n: number, open: number) =>
      `留下了 ${n} 条线索，${open === 0 ? '都联系过了' : open < n ? `其中 ${open} 条还没联系` : `${n > 1 ? '都' : ''}还没联系`}。`,
    gap: '没答上的问题里，问得最多的是：',
    console: '后台：',
  },
  en: {
    colon: ': ',
    lead: 'New lead',
    guess: 'That this visitor may want to buy is a guess from their words. Go by what they wrote.',
    waiting: 'A visitor is waiting for a person',
    page: 'Page: ',
    open: 'Open: ',
    original: 'Original: ',
    weekly: (days: string) => `Last week (${days})`,
    trial: (days: string) => `The last 7 days (${days})`,
    quiet: 'No visitor asked a question in this period.',
    asked: (n: number, answered: number) =>
      `Visitors asked ${n === 1 ? '1 question' : `${n} questions`}, and the assistant answered ${answered === n ? (n === 1 ? 'it' : 'all of them') : answered}.`,
    before: (n: number) => `In the 7 days before, they asked ${n}.`,
    leads: (n: number, open: number) =>
      `${n === 1 ? '1 lead' : `${n} leads`} came in. ${open ? `${open} still to contact.` : 'Everyone has been contacted.'}`,
    gap: 'Asked most often and still unanswered: ',
    console: 'Console: ',
  },
} satisfies Record<Lang, unknown>;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Two days as YYYY-MM-DD, such as "12 月 14 日至 20 日" or "28 Dec – 3 Jan". */
function dayRange(from: string, to: string, lang: Lang): string {
  const parts = (day: string) => day.split('-').slice(1).map(Number) as [number, number];
  const [m1, d1] = parts(from);
  const [m2, d2] = parts(to);
  if (lang === 'zh') return `${m1} 月 ${d1} 日至 ${m1 === m2 ? '' : `${m2} 月 `}${d2} 日`;
  const end = `${d2} ${MONTHS[m2 - 1]}`;
  return m1 === m2 ? `${d1}–${end}` : `${d1} ${MONTHS[m1 - 1]} – ${end}`;
}

/** Announces events to the address in the site's settings. Failures are logged; visitors never wait for it. */
export function createWebhook(
  services: Pick<Services, 'config' | 'db'> & PeopleHost & Partial<Pick<Services, 'live'>>,
): Webhook {
  const { config, log } = services;
  const wordsFor = (site: Site, lang: Lang) => TEXTS[teamLanguage(services, site) ?? lang];
  /** What a visitor wrote: for people who read another language, the translation and then the original. */
  const linesOf = (text: string, translation: Translation | undefined, words: (typeof TEXTS)[Lang]) =>
    translation?.text ? [quoted(translation.text), text && words.original + quoted(text)] : [quoted(text)];
  const sent = new SlidingWindow(60_000, 5_000);

  async function send(
    site: Site,
    event: string,
    lines: (string | null | false)[],
    data: object,
  ): Promise<Delivery> {
    const url = site.settings.behavior.webhookUrl;
    if (!url) return null;
    const bot = BOTS.find(({ host }) => host.test(new URL(url).hostname));
    const key = `${event} ${site.id}`;
    // A program behind the address gets every contact message; a chat group must not be flooded.
    if (bot || event !== 'contact.created') {
      if (sent.retryAfter(key, PER_MINUTE) > 0) {
        log.warn('Too many webhook messages in a minute, one was left out', { siteId: site.id, event });
        return { ok: false, problem: 'busy', detail: '' };
      }
      sent.hit(key);
    }
    const text = lines.filter((line) => !!line) as string[];
    try {
      const { status, body } = await safeFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          bot
            ? bot.body(fit(text, bot.maxBytes))
            : { event, text: text.join('\n'), site: { id: site.id, name: site.name }, ...data },
        ),
        allowPrivate: config.allowPrivateNetwork,
        timeoutMs: TIMEOUT_MS,
        maxBytes: 64 * 1024,
        maxRedirects: 0,
      });
      const problem = bot?.problem?.(objectFrom(body)) ?? null;
      if (status >= 400 || problem) {
        log.warn('The webhook refused the message', { siteId: site.id, event, status, problem });
        return { ok: false, problem: 'refused', detail: problem ?? `HTTP ${status}` };
      }
      return { ok: true };
    } catch (err) {
      log.warn('The webhook could not be reached', { siteId: site.id, event, error: String(err) });
      return { ok: false, problem: 'unreachable', detail: err instanceof Error ? err.message : String(err) };
    }
  }

  return {
    contactCreated(site, contact, lang) {
      const words = wordsFor(site, lang);
      const url = contact.lead && config.publicUrl && `${config.publicUrl}/admin/#/sites/${site.id}/leads`;
      const announce = (translated: AdminContact | null) => {
        const { translation, lang: written } = translated ?? {};
        const lines = [
          `${site.name}${words.colon}${contact.lead ? `${words.lead} ` : ''}${quoted(contact.contact)}`,
          quoted(contact.name),
          ...linesOf(contact.message, translation, words),
          contact.lead && words.guess,
          contact.pageUrl,
          url && words.open + url,
        ];
        const more = translation && { lang: written, translation };
        void send(site, 'contact.created', lines, { contact: { ...contact, ...more } });
      };
      const translating = awaitPeople(services, (people) =>
        people.contactLeft?.(site, { ...contact, read: false }),
      );
      if (!translating) return announce(null);
      void within(TRANSLATION_MS, translating).then(announce);
      // The consoles have shown it already, without the translation.
      void translating.then((translated) => translated && services.live?.contactsChanged(site.id));
    },
    humanWaiting(site, { lang, ...visitor }) {
      const words = wordsFor(site, lang);
      // Never from the Host header: a visitor could make it lead to a false sign-in page.
      const url =
        config.publicUrl && `${config.publicUrl}/admin/#/sites/${site.id}/live/${visitor.conversationId}`;
      const lines = [
        `${site.name}${words.colon}${words.waiting}`,
        ...linesOf(visitor.question, visitor.translation, words),
        visitor.pageUrl && words.page + visitor.pageUrl,
        url && words.open + url,
      ];
      void send(site, 'human.waiting', lines, { conversation: { ...visitor, url: url || null } });
    },
    summary(site, numbers, lang, kind) {
      const words = TEXTS[lang];
      const { from, to, questions, answered, previousQuestions, leads, openLeads, topGap } = numbers;
      const url = config.publicUrl && `${config.publicUrl}/admin/#/sites/${site.id}/overview`;
      const space = lang === 'zh' ? '' : ' ';
      const lines = [
        `${site.name}${words.colon}${words[kind](dayRange(from, to, lang))}`,
        (questions ? words.asked(questions, answered) : words.quiet) +
          (previousQuestions ? space + words.before(previousQuestions) : ''),
        leads > 0 && words.leads(leads, openLeads),
        topGap && words.gap + quoted(topGap),
        url && words.console + url,
      ];
      return send(site, 'summary.weekly', lines, { summary: { ...numbers, url: url || null } });
    },
  };
}

/** Shortens the longest line until the text fits, so that a long message does not push out the link below it. */
function fit(lines: string[], maxBytes: number): string {
  const kept = [...lines];
  for (;;) {
    const text = kept.join('\n');
    // A replaced "<" takes two bytes more.
    const excess = Buffer.byteLength(withoutTags(text)) - maxBytes;
    if (excess <= 0) return text;
    const sizes = kept.map((line) => line.length);
    const longest = sizes.indexOf(Math.max(...sizes));
    const end = kept[longest]!.endsWith('”') ? '…”' : '…';
    const chars = [...kept[longest]!];
    // At least a quarter of the bytes that are too many, because a character has up to four.
    kept[longest] = chars.slice(0, -Math.ceil(excess / 4) - 1 - end.length).join('') + end;
  }
}

function objectFrom(body: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
