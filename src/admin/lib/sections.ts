import type { Lang } from '../../shared/api.ts';
import { en } from '../i18n/en.ts';
import type { Strings } from '../i18n/zh.ts';
import { zh } from '../i18n/zh.ts';
import type { SettingsPlace } from './extension.ts';

/** A part of a long page that the finder leads to. */
interface Section {
  page: 'settings' | 'channels';
  /** The rest of the address, which the page scrolls to or opens. */
  rest: string[];
  title(s: Strings): string;
  /** What stands in it, by the words on the screen. */
  labels(s: Strings): string[];
  /** Names that people type and that no label has. */
  also?: string;
}

const SECTIONS: Section[] = [
  {
    page: 'settings',
    rest: ['site'],
    title: (s) => s.settings.site,
    labels: ({ settings: s }) => [s.name, s.address, s.origins, s.autoLearn],
    also: 'CORS domain 域名',
  },
  {
    page: 'settings',
    rest: ['answers'],
    title: (s) => s.settings.assistant,
    labels: ({ settings: s }) => [s.instructions, s.timeZone],
    also: 'prompt 提示词',
  },
  {
    page: 'settings',
    rest: ['handoff'],
    title: (s) => s.settings.handoff,
    labels: ({ settings: s }) => [s.handoffEnabled, s.handoffLive, s.handoffUrl],
    also: '转人工',
  },
  {
    page: 'settings',
    rest: ['leads'],
    title: (s) => s.leads.settings,
    labels: ({ leads: s }) => [s.enabled],
  },
  {
    page: 'settings',
    rest: ['notify'],
    title: (s) => s.notify.title,
    labels: ({ settings: s, notify }) => [s.webhook, notify.weekly],
    also: 'webhook Slack WeCom Feishu DingTalk 企业微信 飞书 钉钉',
  },
  {
    page: 'settings',
    rest: ['limits'],
    title: (s) => s.settings.limits,
    labels: ({ settings: s }) => [
      ...[s.tokenBudget, s.prepBudget, s.perSiteDay, s.perIpDay, s.perIpMinute, s.perSession],
      ...[s.maxQuestion, s.maxAnswer, s.pow],
    ],
    also: 'cost 费用',
  },
  {
    page: 'settings',
    rest: ['privacy'],
    title: (s) => s.settings.privacy,
    labels: ({ settings: s }) => [s.redact, s.retention],
    also: 'GDPR',
  },
  {
    page: 'settings',
    rest: ['danger'],
    title: (s) => s.settings.danger,
    labels: () => [],
  },
  {
    page: 'channels',
    rest: ['web'],
    title: (s) => s.channels.places.web,
    labels: ({ channels: { web } }) => [web.title, web.ways.wordpress, web.ways.gtm],
    also: 'script snippet install code 代码 安装',
  },
  {
    page: 'channels',
    rest: ['web', 'check'],
    title: (s) => s.channels.check.title,
    labels: () => [],
  },
  {
    page: 'channels',
    rest: ['page'],
    title: (s) => s.channels.places.page,
    labels: ({ channels: { page } }) => [page.on, page.title, page.frame],
    also: 'iframe',
  },
  {
    page: 'channels',
    rest: ['app'],
    title: (s) => s.channels.places.app,
    labels: ({ channels: { app } }) => [app.title, ...Object.values(app.platforms)],
  },
  {
    page: 'channels',
    rest: ['wechat'],
    title: (s) => s.channels.places.wechat,
    labels: ({ channels: { wechat } }) => [wechat.ids, wechat.download, wechat.verify],
  },
  {
    page: 'channels',
    rest: ['users'],
    title: (s) => s.channels.places.users,
    labels: ({ channels: { users } }) => [users.title, users.secret],
    also: 'login 登录',
  },
  {
    page: 'channels',
    rest: ['server'],
    title: (s) => s.channels.places.server,
    labels: (s) => [s.channels.owners],
    also: 'HTTPS nginx proxy 反向代理',
  },
];

/** The part of an add-on. It brings its texts along. */
const placeOf = ({ id, title, labels, also }: SettingsPlace): Section => {
  const own = (s: Strings): Lang => (s === zh ? 'zh' : 'en');
  return {
    page: 'settings',
    rest: [id],
    title: (s) => title[own(s)],
    labels: (s) => labels[own(s)],
    also,
  };
};

export interface FoundSection {
  page: Section['page'];
  rest: string[];
  title: string;
  /** The label that was meant, when it was not the title. */
  label?: string;
}

const has = (text: string, needle: string) => text.toLowerCase().includes(needle);

/** Sections by their title or a label in either language, shown in that of the console. Titles come first. */
export function findSections(typed: string, lang: Lang, place?: SettingsPlace): FoundSection[] {
  const needle = typed.trim().toLowerCase();
  // One letter is in nearly every label. One Chinese character is a word.
  if (needle.length < 2 && !/\p{Script=Han}/u.test(needle)) return [];
  const own = lang === 'zh' ? zh : en;
  const byTitle: FoundSection[] = [];
  const byLabel: FoundSection[] = [];
  for (const { page, rest, title, labels, also = '' } of place ? [...SECTIONS, placeOf(place)] : SECTIONS) {
    const found = { page, rest, title: title(own) };
    if ([zh, en].some((s) => has(title(s), needle))) {
      byTitle.push(found);
      continue;
    }
    const at = Math.max(...[own, zh, en].map((s) => labels(s).findIndex((label) => has(label, needle))));
    if (at >= 0) byLabel.push({ ...found, label: labels(own)[at] });
    else if (has(also, needle)) byLabel.push(found);
  }
  return [...byTitle, ...byLabel];
}

/** Pages are found by their name in the other language as well. */
export const isNamed = (page: keyof Strings['nav'] & string, typed: string): boolean =>
  [zh, en].some((s) => has(String(s.nav[page]), typed.trim().toLowerCase()));
