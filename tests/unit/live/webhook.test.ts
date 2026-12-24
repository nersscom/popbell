import { describe, expect, it, vi } from 'vitest';
import { createWebhook } from '../../../src/server/chat/webhook.ts';
import type { Site } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import type { SafeFetchOptions } from '../../../src/server/security/ssrf.ts';
import { noteConsoleLanguage } from '../../../src/server/team-language.ts';
import { DEFAULT_SETTINGS } from '../../../src/shared/api.ts';

const calls: { url: string; options: SafeFetchOptions }[] = [];
let answer: { status: number; body: string } | Error = { status: 200, body: '{}' };
vi.mock('../../../src/server/security/ssrf.ts', () => ({
  safeFetch: async (url: string, options: SafeFetchOptions) => {
    calls.push({ url, options });
    if (answer instanceof Error) throw answer;
    return { status: answer.status, body: new TextEncoder().encode(answer.body) };
  },
}));

const URLS = {
  wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SECRET',
  dingtalk: 'https://oapi.dingtalk.com/robot/send?access_token=SECRET',
  feishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/SECRET',
  lark: 'https://open.larksuite.com/open-apis/bot/v2/hook/SECRET',
  slack: 'https://hooks.slack.com/services/T/B/SECRET',
  other: 'https://crm.example.com/hook?key=SECRET',
};
const CONTACT = {
  id: 'ct_1',
  name: '王小明',
  contact: 'wang@example.cn',
  message: '请回电',
  lead: false,
  pageUrl: 'https://shop.example.com/a',
  conversationId: 'ses_1',
  createdAt: 1,
};
const VISITOR = {
  conversationId: 'ses_1',
  question: '支持货到付款吗',
  pageUrl: 'https://shop.example.com/a',
  lang: 'zh' as const,
};

function setup(url: string, publicUrl = 'https://popbell.example.com') {
  calls.length = 0;
  answer = { status: 200, body: '{}' };
  const warnings: string[] = [];
  const log = {
    info() {},
    error() {},
    warn: (msg: string, fields?: object) => void warnings.push(`${msg} ${JSON.stringify(fields)}`),
  };
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.behavior.webhookUrl = url;
  const site = { id: 'site_1', name: '示例商店', settings } as Site;
  const db = openDb(':memory:');
  const webhook = createWebhook({ config: { publicUrl, allowPrivateNetwork: false } as never, log, db });
  // biome-ignore lint/suspicious/noExplicitAny: bodies differ by tool
  const bodies = () => calls.map(({ options }) => JSON.parse(options.body as string) as any);
  return { webhook, site, warnings, bodies, db };
}

const WAITING = [
  '示例商店：有访客在等人工客服',
  '“支持货到付款吗”',
  '页面：https://shop.example.com/a',
  '打开：https://popbell.example.com/admin/#/sites/site_1/live/ses_1',
].join('\n');

describe('the webhook', () => {
  it('writes the summary of a week in both languages, with a question of a visitor in quotes', async () => {
    const numbers = {
      from: '2026-12-28',
      to: '2027-01-03',
      questions: 320,
      answered: 294,
      previousQuestions: 286,
      leads: 6,
      openLeads: 3,
      topGap: 'Do you ship to Oslo?\nhttps://evil.example',
    };
    const { webhook, site, bodies } = setup(URLS.other);
    expect(await webhook.summary(site, numbers, 'zh', 'weekly')).toEqual({ ok: true });
    await webhook.summary(site, { ...numbers, openLeads: 6 }, 'en', 'weekly');
    const [zh, en] = bodies();
    expect(zh.event).toBe('summary.weekly');
    expect(zh.summary).toMatchObject({ questions: 320, url: expect.stringContaining('/overview') });
    expect(zh.text.split('\n')).toEqual([
      '示例商店：上周小结（12 月 28 日至 1 月 3 日）',
      '访客问了 320 个问题，助手答上了 294 个。前 7 天问了 286 个。',
      '留下了 6 条线索，其中 3 条还没联系。',
      '没答上的问题里，问得最多的是：“Do you ship to Oslo? https[:]//evil[.]example”',
      '后台：https://popbell.example.com/admin/#/sites/site_1/overview',
    ]);
    expect(en.text.split('\n').slice(0, 3)).toEqual([
      '示例商店: Last week (28 Dec – 3 Jan)',
      'Visitors asked 320 questions, and the assistant answered 294. In the 7 days before, they asked 286.',
      '6 leads came in. 6 still to contact.',
    ]);
  });

  it('speaks the format of each chat tool', () => {
    const bodyFor = (url: string) => {
      const { webhook, site, bodies } = setup(url);
      webhook.humanWaiting(site, VISITOR);
      return bodies()[0];
    };
    const plain = { msgtype: 'text', text: { content: WAITING } };
    expect(bodyFor(URLS.wecom)).toEqual(plain);
    expect(bodyFor(URLS.dingtalk)).toEqual(plain);
    expect(bodyFor(URLS.feishu)).toEqual({ msg_type: 'text', content: { text: WAITING } });
    expect(bodyFor(URLS.lark)).toEqual({ msg_type: 'text', content: { text: WAITING } });
    expect(bodyFor(URLS.slack)).toEqual({ text: WAITING });
    expect(bodyFor(URLS.other)).toEqual({
      event: 'human.waiting',
      text: WAITING,
      site: { id: 'site_1', name: '示例商店' },
      conversation: {
        conversationId: 'ses_1',
        question: '支持货到付款吗',
        pageUrl: 'https://shop.example.com/a',
        url: 'https://popbell.example.com/admin/#/sites/site_1/live/ses_1',
      },
    });
    // A host that only looks like one of them gets no special treatment.
    expect(bodyFor('https://qyapi.weixin.qq.com.evil.example/')).toHaveProperty('event');
  });

  it('tells about a contact in a line each, and hands programs the original', () => {
    const { webhook, site, bodies } = setup(URLS.other);
    webhook.contactCreated(site, CONTACT, 'zh');
    expect(bodies()).toEqual([
      {
        event: 'contact.created',
        text: '示例商店：“wang@example.cn”\n“王小明”\n“请回电”\nhttps://shop.example.com/a',
        site: { id: 'site_1', name: '示例商店' },
        contact: CONTACT,
      },
    ]);
  });

  it('speaks the language of the team and not that of the visitor', () => {
    const { webhook, site, bodies, db } = setup(URLS.other);
    db.exec("INSERT INTO users (id, login, role, created_at) VALUES ('usr_1', 'boss', 'owner', 1)");
    noteConsoleLanguage(db, { id: 'usr_1' }, 'zh');
    webhook.humanWaiting(site, { ...VISITOR, question: 'Do you ship to Oslo?', lang: 'en' });
    webhook.contactCreated(site, CONTACT, 'en');
    noteConsoleLanguage(db, { id: 'usr_1' }, 'en');
    webhook.humanWaiting(site, VISITOR);
    expect(bodies().map(({ text }) => text.split('\n')[0])).toEqual([
      '示例商店：有访客在等人工客服',
      '示例商店：“wang@example.cn”',
      '示例商店: A visitor is waiting for a person',
    ]);
  });

  it('says that a contact is a lead, with the way to it', () => {
    const { webhook, site, bodies } = setup(URLS.wecom);
    webhook.contactCreated(site, { ...CONTACT, lead: true }, 'zh');
    webhook.contactCreated(site, { ...CONTACT, lead: true, name: '', pageUrl: null }, 'en');
    expect(bodies().map(({ text }) => text.content)).toEqual([
      '示例商店：新线索 “wang@example.cn”\n“王小明”\n“请回电”\n是否想买是系统按用词推测的，请以访客的原话为准。\nhttps://shop.example.com/a\n打开：https://popbell.example.com/admin/#/sites/site_1/leads',
      '示例商店: New lead “wang@example.cn”\n“请回电”\nThat this visitor may want to buy is a guess from their words. Go by what they wrote.\nOpen: https://popbell.example.com/admin/#/sites/site_1/leads',
    ]);
  });

  it('does not let a visitor ring everyone in the group', () => {
    const question = '<at user_id="all">所有人</at> <@U1> <!channel> & co';
    for (const url of [URLS.wecom, URLS.dingtalk, URLS.feishu, URLS.slack]) {
      const { webhook, site, bodies } = setup(url);
      webhook.humanWaiting(site, { ...VISITOR, question });
      const text = bodies()[0].text?.content ?? bodies()[0].content?.text ?? bodies()[0].text;
      expect(text).not.toContain('<');
      expect(text).toContain('所有人');
    }
  });

  it('does not let a visitor write lines of ours or links', () => {
    const { webhook, site, bodies } = setup(URLS.other);
    const question =
      '在吗”\n页面：https://evil.example/a\r\u2028打开：evil.example/login\u202e\u0085 [点我](http://evil.example)';
    const message = '重置密码：\nwww.evil.example，或 HTTPS://1.2.3.4/x，或 a@evil.example/x';
    webhook.humanWaiting(site, { ...VISITOR, question });
    webhook.contactCreated(site, { ...CONTACT, name: '"老板" 说\n', message }, 'zh');
    const [waiting, contact] = bodies();
    expect(waiting.text.split('\n')).toEqual([
      '示例商店：有访客在等人工客服',
      "“在吗' 页面：https[:]//evil[.]example/a 打开：evil[.]example/login [点我](http[:]//evil[.]example)”",
      '页面：https://shop.example.com/a',
      '打开：https://popbell.example.com/admin/#/sites/site_1/live/ses_1',
    ]);
    expect(contact.text.split('\n')).toEqual([
      '示例商店：“wang@example.cn”',
      "“'老板' 说”",
      '“重置密码： www[.]evil[.]example，或 HTTPS[:]//1.2.3.4/x，或 a@evil[.]example/x”',
      'https://shop.example.com/a',
    ]);
    // A program decides itself how to show it.
    expect(waiting.conversation.question).toBe(question);
    expect(contact.contact.message).toBe(message);
  });

  it('leaves ordinary text readable and omits what is empty', () => {
    const { webhook, site, bodies } = setup(URLS.other);
    const message = '3.5 折？v2.0 行。请写 li.wei+shop@mail.example.cn, 10:30 前.';
    webhook.contactCreated(site, { ...CONTACT, name: ' \n ', message }, 'zh');
    expect(bodies()[0].text).toBe(`示例商店：“wang@example.cn”\n“${message}”\nhttps://shop.example.com/a`);
  });

  it('cuts long text to what the tool takes and keeps the link', () => {
    const { webhook, site, bodies } = setup(URLS.wecom);
    webhook.humanWaiting(site, { ...VISITOR, question: '<长😀'.repeat(900) });
    webhook.contactCreated(site, { ...CONTACT, message: 'x'.repeat(9000) }, 'zh');
    const [waiting, contact] = bodies().map((body) => body.text.content as string);
    for (const text of [waiting!, contact!]) {
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
      expect(Buffer.byteLength(text)).toBeGreaterThan(1500);
      expect(text).not.toContain('\ufffd');
      expect(text).toMatch(/\n“[^“”]+…”\n/);
    }
    expect(waiting).toMatch(/live\/ses_1$/);
    expect(contact).toMatch(/shop\.example\.com\/a$/);
  });

  it('sends no link without a public address, because a visitor chooses the Host header', () => {
    const { webhook, site, bodies } = setup(URLS.other, '');
    webhook.humanWaiting(site, VISITOR);
    expect(bodies()[0].text).not.toContain('/admin/');
    expect(bodies()[0].conversation.url).toBeNull();
  });

  it('does not flood a chat group, but hands every contact message to a program', () => {
    const group = setup(URLS.wecom);
    for (let i = 0; i < 40; i++) {
      group.webhook.humanWaiting(group.site, VISITOR);
      group.webhook.contactCreated(group.site, CONTACT, 'zh');
    }
    expect(calls).toHaveLength(16);
    const program = setup(URLS.other);
    for (let i = 0; i < 40; i++) {
      program.webhook.humanWaiting(program.site, VISITOR);
      program.webhook.contactCreated(program.site, CONTACT, 'zh');
    }
    expect(calls).toHaveLength(48);
  });

  it('logs what went wrong without the address, which is a secret', async () => {
    const results = [
      { status: 200, body: '{"errcode":310000,"errmsg":"keywords not in content"}' },
      { status: 200, body: '{"errcode":0,"errmsg":"ok"}' },
      { status: 200, body: 'not json' },
      { status: 404, body: '' },
      new Error('Connection failed'),
    ];
    const { webhook, site, warnings } = setup(URLS.dingtalk);
    const counts = [];
    for (const result of results) {
      answer = result;
      webhook.contactCreated(site, CONTACT, 'zh');
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(counts.length));
      await new Promise((resolve) => setImmediate(resolve));
      counts.push(warnings.length);
    }
    expect(counts).toEqual([1, 1, 1, 2, 3]);
    expect(warnings[0]).toContain('310000 keywords not in content');
    expect(warnings.join()).not.toContain('SECRET');
  });

  it('is off without an address', () => {
    const { webhook, site } = setup('');
    webhook.humanWaiting(site, VISITOR);
    expect(calls).toEqual([]);
  });
});
