import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/app.ts';
import { type Db, openDb } from '../../../src/server/db/index.ts';
import { csvLine, faqCsvLine, parseCsv, parseFaqCsv } from '../../../src/server/routes/admin-csv.ts';
import { removeBackupLeftovers } from '../../../src/server/routes/admin-export.ts';
import { createAdminAuth } from '../../../src/server/security/admin-auth.ts';
import type { AdminFaq, AdminMe, AdminSite, BackupCheck, NewApiKey } from '../../../src/shared/api.ts';
import { testServices } from '../core/helpers.ts';

const disk = vi.hoisted(() => ({ full: false }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    statfs: async (path: string) => (disk.full ? { bavail: 1, bsize: 4096 } : real.statfs(path)),
  };
});

const PASSWORD = 'correct horse battery';
const dirs: string[] = [];
afterEach(() => {
  disk.full = false;
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A signed-in console on a database in a real file. */
async function start(prepare?: (dataDir: string) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), 'popbell-export-'));
  dirs.push(dataDir);
  prepare?.(dataDir);
  const base = testServices({ dataDir, adminPassword: PASSWORD });
  const db = openDb(join(dataDir, 'knowledge.db'));
  // The stores of the helper stay on their own database; the routes under test read this one.
  const services = { ...base.services, db };
  const app = createApp(services, createAdminAuth(db, base.config));
  const login = await app.request('/admin/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const { csrf } = (await login.json()) as AdminMe;
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.request(`/admin/api/${path}`, { headers: { Cookie: cookie, ...headers } });
  const post = (path: string, body: unknown) =>
    app.request(`/admin/api/${path}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Popbell-CSRF': csrf!, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const addSite = (name: string) => {
    const site = base.sites.create({
      ...{ name, baseUrl: 'https://example.com' },
      settings: { behavior: { timeZone: 'Asia/Shanghai' } },
    });
    db.prepare(
      `INSERT INTO sites (id, name, base_url, allowed_origins, settings, created_at)
       VALUES (?, ?, ?, '[]', '{}', 0)`,
    ).run(site.id, name, site.baseUrl);
    return { id: site.id } as AdminSite;
  };
  return { db, dataDir, app, get, post, addSite, logged: base.logged };
}

function addSession(db: Db, siteId: string, id: string, at: number) {
  db.prepare(
    `INSERT INTO sessions (id, site_id, ip_hash, lang, created_at, last_active_at)
     VALUES (?, ?, 'secret-ip-hash', 'zh', ?, ?)`,
  ).run(id, siteId, at, at);
}

function addMessage(db: Db, siteId: string, session: string, over: Record<string, string | number | null>) {
  const row = {
    id: `m${Math.random()}`,
    session_id: session,
    site_id: siteId,
    role: 'user',
    text: '你好',
    status: 'done',
    created_at: Date.parse('2026-03-05T12:00:00Z'),
    ...over,
  };
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO messages (${keys.join()}) VALUES (${keys.map(() => '?').join()})`).run(
    ...Object.values(row),
  );
}

interface Talks {
  conversations: { id: string; messages: { text: string; role: string; sources: string[] }[] }[];
}

/** res.text() would swallow the byte order mark. */
const raw = async (res: Response) => Buffer.from(await res.arrayBuffer()).toString('utf8');

describe('conversation export', () => {
  const HOSTILE = '=HYPERLINK("http://evil.example","点我")\n第二行, "引号"';

  it('writes one safe CSV line per message, for this site only', async () => {
    const s = await start();
    const site = s.addSite('示例 商店/"x');
    const other = s.addSite('other');
    addSession(s.db, site.id, 'ses_1', 1);
    addSession(s.db, other.id, 'ses_2', 2);
    addMessage(s.db, site.id, 'ses_1', { text: HOSTILE, page_url: 'https://example.com/a' });
    addMessage(s.db, site.id, 'ses_1', {
      role: 'assistant',
      text: '- 一天内发货',
      mode: 'llm',
      answered: 1,
      rating: -1,
      rating_reason: '@cmd',
      sources: JSON.stringify([
        { n: 1, title: 'T', url: 'https://example.com/ship' },
        { n: 2, title: '手册', url: null },
      ]),
    });
    addMessage(s.db, site.id, 'ses_1', { role: 'assistant', mode: 'human', author: '小王', text: '+1' });
    addMessage(s.db, site.id, 'ses_1', { role: 'assistant', mode: 'notice', text: 'joined' });
    addMessage(s.db, other.id, 'ses_2', { text: 'someone else' });

    const res = await s.get(`sites/${site.id}/conversations/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    const disposition = res.headers.get('content-disposition')!;
    expect(disposition).toMatch(/^attachment; filename="conversations-site_[\w-]+-\d{8}\.csv"; /);
    expect(decodeURIComponent(disposition.split("UTF-8''")[1]!)).toMatch(
      /^conversations-示例-商店-x-\d{8}\.csv$/,
    );
    const body = await raw(res);
    expect(body.startsWith('\uFEFFconversation_id,')).toBe(true);
    expect(body).not.toContain('secret-ip-hash');
    expect(body).not.toContain('someone else');
    const [, ...rows] = parseCsv(body);
    expect(rows.map((r) => r[2])).toEqual(['visitor', 'assistant', 'staff', 'notice']);
    expect(rows[0]![4]).toBe(`'${HOSTILE}`);
    expect(rows[1]!.slice(4)).toEqual([
      "'- 一天内发货",
      '',
      '',
      'llm',
      'yes',
      '-1',
      "'@cmd",
      'https://example.com/ship\n手册',
      'web',
      '',
      '',
    ]);
    expect(rows[2]!.slice(3, 5)).toEqual(['小王', "'+1"]);
  });

  it('says how visitors came, and who has signed in', async () => {
    const s = await start();
    const site = s.addSite('shop');
    addSession(s.db, site.id, 'ses_1', 1);
    s.db
      .prepare(
        "UPDATE sessions SET channel = 'wechat', user_id = '=1+1', user_name = '林晓雨' WHERE id = 'ses_1'",
      )
      .run();
    addMessage(s.db, site.id, 'ses_1', { text: '几天发货' });
    const [head, row] = parseCsv(await raw(await s.get(`sites/${site.id}/conversations/export`)));
    expect(head!.slice(-3)).toEqual(['channel', 'user_id', 'user_name']);
    expect(row!.slice(-3)).toEqual(['wechat', "'=1+1", '林晓雨']);
    const json = await (await s.get(`sites/${site.id}/conversations/export?format=json`)).json();
    expect(json.conversations[0]).toMatchObject({ channel: 'wechat', user: { id: '=1+1', name: '林晓雨' } });
  });

  it('is valid JSON when there is nothing', async () => {
    const s = await start();
    const site = s.addSite('empty');
    const json = await (await s.get(`sites/${site.id}/conversations/export?format=json`)).json();
    expect(json).toMatchObject({ site: { id: site.id }, conversations: [] });
    const messages = await (await s.get(`sites/${site.id}/contacts/export?format=json`)).json();
    expect(messages).toMatchObject({ messages: [] });
  });

  it('reads large sites in batches without losing or doubling a row', async () => {
    const s = await start();
    const site = s.addSite('big');
    s.db.exec('BEGIN');
    addSession(s.db, site.id, 'long', 1);
    // Many messages of the same millisecond, so that only the rowid keeps the cursor moving.
    for (let i = 0; i < 450; i++) addMessage(s.db, site.id, 'long', { text: `long ${i}` });
    for (let i = 0; i < 450; i++) {
      addSession(s.db, site.id, `s${i}`, 2 + i);
      addMessage(s.db, site.id, `s${i}`, { text: `short ${i}` });
    }
    s.db.exec('COMMIT');
    const res = await s.get(`sites/${site.id}/conversations/export?format=json`);
    const { conversations } = (await res.json()) as Talks;
    expect(conversations).toHaveLength(451);
    expect(conversations[0]!.messages.map((m) => m.text)).toEqual(
      Array.from({ length: 450 }, (_, i) => `long ${i}`),
    );
    expect(new Set(conversations.map((c) => c.id)).size).toBe(451);
  });

  it('takes the conversations with a matching message in the days asked for, each in full', async () => {
    const s = await start();
    const site = s.addSite('days');
    const at = (day: string) => Date.parse(`${day}Z`);
    addSession(s.db, site.id, 'old-and-new', 1);
    addMessage(s.db, site.id, 'old-and-new', { text: 'january', created_at: at('2026-01-01T00:00:00') });
    addMessage(s.db, site.id, 'old-and-new', {
      text: 'last minute',
      created_at: at('2026-03-10T23:59:59'),
    });
    addSession(s.db, site.id, 'after', 2);
    addMessage(s.db, site.id, 'after', { created_at: at('2026-03-11T00:00:00') });
    addSession(s.db, site.id, 'bad', 3);
    addMessage(s.db, site.id, 'bad', { role: 'assistant', answered: 0, rating: -1 });

    const ids = async (query: string) => {
      const res = await s.get(`sites/${site.id}/conversations/export?format=json&${query}`);
      return ((await res.json()) as Talks).conversations.map((c) => [c.id, c.messages.length]);
    };
    expect(await ids('from=2026-03-10&to=2026-03-10')).toEqual([['old-and-new', 2]]);
    expect(await ids('from=2026-03-11')).toEqual([['after', 1]]);
    expect(await ids('to=2026-01-01')).toEqual([['old-and-new', 2]]);
    expect(await ids('filter=unanswered')).toEqual([['bad', 1]]);
    expect(await ids('filter=negative&from=2026-03-06')).toEqual([]);
    for (const query of ['from=2026-02-30', 'to=yesterday', 'format=xml', 'filter=x']) {
      expect((await s.get(`sites/${site.id}/conversations/export?${query}`)).status).toBe(400);
    }
  });

  it('refuses other websites and visitors without a session', async () => {
    const s = await start();
    const site = s.addSite('x');
    for (const path of [
      `sites/${site.id}/conversations/export`,
      `sites/${site.id}/contacts/export`,
      `sites/${site.id}/faqs/export`,
      'backup',
    ]) {
      for (const from of ['cross-site', 'same-site']) {
        expect((await s.get(path, { 'Sec-Fetch-Site': from })).status).toBe(403);
      }
      expect((await s.app.request(`/admin/api/${path}`)).status).toBe(401);
    }
  });
});

describe('an export that takes long', () => {
  const PATHS = [
    'conversations/export',
    'conversations/export?format=json',
    'contacts/export',
    'faqs/export',
  ];

  /** A website with more of everything than fits into the first pieces. */
  async function big() {
    const s = await start();
    const site = s.addSite('big');
    const text = '长'.repeat(1000);
    const add = (name: string) => {
      addSession(s.db, site.id, name, 1);
      addMessage(s.db, site.id, name, { text: `${name} ${text}` });
      s.db
        .prepare("INSERT INTO contacts (id, site_id, contact, message, created_at) VALUES (?, ?, 'x', ?, 1)")
        .run(name, site.id, `${name} ${text}`);
      s.db
        .prepare('INSERT INTO faqs (id, site_id, question, answer, updated_at) VALUES (?, ?, ?, ?, 1)')
        .run(name, site.id, name, text);
    };
    s.db.exec('BEGIN');
    for (let i = 0; i < 500; i++) add(`old${i}`);
    s.db.exec('COMMIT');
    /** Reads until the rows have begun. The rest can be read afterwards. */
    const open = async (path: string) => {
      const reader = (await s.get(`sites/${site.id}/${path}`))
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      let seen = '';
      while (!seen.includes('old0')) seen += (await reader.read()).value;
      return async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return seen;
          seen += value;
        }
      };
    };
    return { ...s, site, add, open };
  }

  it('breaks off when the person may not see it any more', async () => {
    const s = await big();
    for (const path of [...PATHS, 'backup']) {
      const isBackup = path === 'backup';
      const rest = isBackup ? null : await s.open(path);
      const backup = isBackup ? await s.get(path) : null;
      s.db.exec('UPDATE users SET disabled = 1');
      await expect(rest ? rest() : backup!.arrayBuffer(), path).rejects.toThrow('may not');
      s.db.exec('UPDATE users SET disabled = 0');
    }
  });

  it('breaks off when the API key is revoked', async () => {
    const s = await big();
    const made = await s.post('keys', {
      name: 'Bot',
      role: 'owner',
      allowedIps: [],
      days: null,
      password: PASSWORD,
    });
    const { secret } = (await made.json()) as NewApiKey;
    for (const path of [...PATHS, 'backup']) {
      const res = await s.get(path === 'backup' ? path : `sites/${s.site.id}/${path}`, {
        Cookie: '',
        Authorization: `Bearer ${secret}`,
      });
      expect(res.status, path).toBe(200);
      s.db.exec('UPDATE api_keys SET expires_at = 1');
      await expect(res.arrayBuffer(), path).rejects.toThrow('may not');
      s.db.exec('UPDATE api_keys SET expires_at = NULL');
    }
  });

  it('holds what was there when it began, however much is added meanwhile', async () => {
    const s = await big();
    for (const [i, path] of PATHS.entries()) {
      const rest = await s.open(path);
      s.add(`new${i}`);
      addMessage(s.db, s.site.id, 'old499', { text: `more${i}` });
      const all = await rest();
      expect(all, path).toContain('old499');
      expect(all, path).not.toMatch(new RegExp(`(new|more)${i}`));
    }
  });

  it('is given up when nobody reads it', async () => {
    const s = await big();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const res = await s.get(`sites/${s.site.id}/contacts/export`);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await expect(res.arrayBuffer()).rejects.toThrow('stalled');
  });
});

describe('a CSV line', () => {
  const TEXTS = [
    'a;=1+1;"x";-2\t@y\r\n+z',
    ';"=1+1',
    "\t'=1;''@x;\"'-2",
    '- 一\n- 二\n=1+1',
    "a\n'- b\n- c(1)\n'- d|e;- f",
    "'=1+1",
    'ordinary; text\twith = and -',
    '＝1+1',
    '\u200b=1+1',
  ];

  it('starts no formula where a spreadsheet splits at semicolons or tabs instead', () => {
    for (const text of TEXTS) {
      const line = csvLine(['x', text, 'y']);
      // Quotes in front mean nothing to a spreadsheet, an apostrophe makes a text.
      for (const part of line.split(/[;\t\r\n]/)) expect(part).not.toMatch(/^"*([=+@]|-(?! 二$))/);
      expect(parseCsv(line)[0]).toHaveLength(3);
    }
    expect(csvLine(['a;b', 'a\tb', 'a b'])).toBe('"a;b","a\tb",a b\r\n');
    // Lists are common in answers, and only with one of these characters can a line of one do any harm.
    expect(csvLine(['a：\n- 一\n- 二; 三'])).toBe('"a：\n- 一\n- 二; 三"\r\n');
    expect(csvLine(["a\n- cmd|' /C calc'!A0"])).toBe(`"a\n'- cmd|' /C calc'!A0"\r\n`);
  });

  it('protects a cell that begins with spaces, invisible or full-width characters', () => {
    for (const text of [' =1+1', '\u200b=1+1', '\u00a0@x', '＝1+1', ' ＋1'])
      expect(parseCsv(csvLine([text]))[0]![0]).toBe(`'${text}`);
    expect(csvLine([' plain = text'])).toBe('" plain = text"\r\n');
  });

  it('gives the import back the same text', () => {
    for (const text of TEXTS) {
      const faq = { question: `q${text}`, answer: text, variants: [], enabled: true };
      expect(parseFaqCsv(faqCsvLine(faq)).rows).toEqual([faq]);
    }
  });
});

describe('a FAQ file from a spreadsheet', () => {
  const read = (csv: string) => {
    const { rows, skipped } = parseFaqCsv(csv);
    return [...rows.map((row) => [row.question, row.answer, ...row.variants]), skipped];
  };

  it('takes commas for the separator when a semicolon fits as well', () => {
    expect(read('怎么退货,七天内寄回;我们付邮费\n怎么换货,联系客服;我们发新的')).toEqual([
      ['怎么退货', '七天内寄回;我们付邮费'],
      ['怎么换货', '联系客服;我们发新的'],
      0,
    ]);
  });

  it.each([
    ['with commas', 'How long is delivery?;Two, at most three days;\r\n', 'Two, at most three days'],
    ['with a price', 'Was kostet der Versand?;4,90 €', '4,90 €'],
    ['with half-width commas, as pasted from Excel', '能开发票吗?\t可以,免费', '可以,免费'],
    [
      'with a semicolon in quotes',
      'Combien de temps ?;"Deux jours ; trois au plus";',
      'Deux jours ; trois au plus',
    ],
    ['with a semicolon, separated by commas', 'How long?,"Two;three days"', 'Two;three days'],
    ['with a semicolon and no quotes', 'How long?,Two days; three at most', 'Two days; three at most'],
  ])('reads a single answer %s', (_, csv, answer) => {
    expect(read(csv)).toEqual([[csv.split(/[;,\t]/)[0], answer], 0]);
  });

  it('reads semicolons, a byte order mark, quotes and other phrasings', () => {
    const csv =
      '\uFEFFquestion;answer;variants;enabled\r\n' +
      'How long is delivery?;Two, at most three days;When will it ship|How many days;yes\r\n' +
      '"Do you ship to ""US""; when?";"Yes, we do.\r\nDaily; also on Sundays.";;no\r\n';
    expect(parseFaqCsv(csv)).toEqual({
      rows: [
        {
          question: 'How long is delivery?',
          answer: 'Two, at most three days',
          variants: ['When will it ship', 'How many days'],
          enabled: true,
        },
        {
          question: 'Do you ship to "US"; when?',
          answer: 'Yes, we do.\r\nDaily; also on Sundays.',
          variants: [],
          enabled: false,
        },
      ],
      skipped: 0,
    });
  });

  it('goes by the heading, and by the line in which Excel names the separator', () => {
    const lines = 'Q1;yes, a\nQ2;no, b;v\nQ3;no, c;v;no\n';
    const rows = [['Q1', 'yes, a'], ['Q2', 'no, b', 'v'], ['Q3', 'no, c', 'v'], 0];
    expect(read(`question;answer\n${lines}`)).toEqual(rows);
    expect(read(`sep=;\r\n${lines}`)).toEqual(rows);
    expect(read('问题,答案\nQ1,a;b\nQ2,c;d')).toEqual([['Q1', 'a;b'], ['Q2', 'c;d'], 0]);
  });

  it('counts the lines that hold no answer', async () => {
    const s = await start();
    const site = s.addSite('semicolons');
    const csv = 'How long is delivery?;Two, at most three days;\nOnly a question;;\nQ2;A2;';
    expect(await (await s.post(`sites/${site.id}/faqs/import`, { csv })).json()).toEqual({
      imported: 2,
      skipped: 1,
    });
  });
});

describe('contact and FAQ export', () => {
  it('exports contact messages with their page and state', async () => {
    const s = await start();
    const site = s.addSite('c');
    s.db
      .prepare(
        `INSERT INTO contacts (id, site_id, name, contact, message, page_url, read, created_at)
         VALUES ('c1', ?, '=1+1', '+86 138 0000 0000', '请回电', 'https://example.com/p', 1, 0)`,
      )
      .run(site.id);
    const csv = await raw(await s.get(`sites/${site.id}/contacts/export`));
    expect(parseCsv(csv)[1]).toEqual([
      // As a clock there shows it, and as a spreadsheet reads it.
      '1970-01-01 08:00:00',
      "'=1+1",
      "'+86 138 0000 0000",
      '请回电',
      'https://example.com/p',
      '',
      'no',
      'yes',
    ]);
    const json = await (await s.get(`sites/${site.id}/contacts/export?format=json`)).json();
    expect(json).toMatchObject({
      messages: [{ name: '=1+1', lead: false, read: true, conversationId: null }],
    });
    s.db
      .prepare(
        "INSERT INTO contacts (id, site_id, contact, message, lead, created_at) VALUES ('c2', ?, 'x', 'G2 多少钱', 1, 1)",
      )
      .run(site.id);
    const leads = await s.get(`sites/${site.id}/contacts/export?format=json&kind=leads`);
    expect(leads.headers.get('content-disposition')).toContain('leads-');
    expect((await leads.json()).messages).toMatchObject([{ message: 'G2 多少钱', lead: true, read: false }]);
  });

  it('writes FAQ that the import reads back unchanged', async () => {
    const s = await start();
    const from = s.addSite('from');
    const to = s.addSite('to');
    const faqs = [
      { question: '=SUM(A1)', answer: '- 一\n- 二, "三"', variants: ['a|b', 'c\\', 'd\\|e'], enabled: true },
      { question: "'=quoted", answer: "''-twice", variants: ['-x', '@y', '多行\n问法'], enabled: false },
      { question: '+86?', answer: "don't", variants: ['|', '\\'], enabled: true },
      { question: 'plain', answer: 'C:\\temp\\', variants: [], enabled: true },
    ];
    for (const faq of faqs) expect((await s.post(`sites/${from.id}/faqs`, faq)).status).toBe(201);

    const csv = await raw(await s.get(`sites/${from.id}/faqs/export`));
    expect(csv.startsWith('\uFEFFquestion,answer,variants,enabled\r\n')).toBe(true);
    for (const row of parseCsv(csv)) for (const cell of row) expect(cell).not.toMatch(/^[=+\-@]/);
    const res = await s.post(`sites/${to.id}/faqs/import`, { csv });
    expect(await res.json()).toEqual({ imported: faqs.length, skipped: 0 });

    const read = async (id: string) =>
      ((await (await s.get(`sites/${id}/faqs`)).json()) as AdminFaq[])
        .map(({ question, answer, variants, enabled }) => ({ question, answer, variants, enabled }))
        .sort((a, b) => a.question.localeCompare(b.question));
    expect(await read(to.id)).toEqual(await read(from.id));
    // As the console sends it: a text area ends its lines with "\n" only.
    expect(parseFaqCsv(csv.replaceAll('\r\n', '\n')).rows).toEqual(parseFaqCsv(csv).rows);
  });

  it('leaves the state of an entry alone when a file does not name it', async () => {
    const s = await start();
    const site = s.addSite('keep');
    await s.post(`sites/${site.id}/faqs`, { question: 'q1', answer: 'a', enabled: false });
    await s.post(`sites/${site.id}/faqs/import`, { csv: 'q1,new answer' });
    expect(await (await s.get(`sites/${site.id}/faqs`)).json()).toMatchObject([
      { answer: 'new answer', enabled: false },
    ]);
  });
});

describe('backup', () => {
  const leftovers = (dir: string) => readdirSync(dir).filter((name) => name.startsWith('.backup-'));
  const check = async (s: { get: (path: string) => Response | Promise<Response> }) =>
    ((await (await s.get('backup?check=1')).json()) as BackupCheck).problem;

  it('sends a complete copy and keeps nothing', async () => {
    const s = await start();
    const site = s.addSite('备份');
    const res = await s.get('backup');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/popbell-backup-\d{8}T\d{6}Z\.db/);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBe(Number(res.headers.get('content-length')));
    expect(leftovers(s.dataDir)).toEqual([]);

    const copy = join(s.dataDir, 'restored.db');
    writeFileSync(copy, bytes);
    const db = new DatabaseSync(copy);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(db.prepare('SELECT id FROM sites').get()).toEqual({ id: site.id });
    db.close();
    expect(await check(s)).toBeNull();
    // The activity record holds the copy, but not the question whether one is possible.
    expect(s.db.prepare("SELECT user_name, target FROM audit WHERE action = 'backup'").all()).toEqual([
      { user_name: 'admin', target: '' },
    ]);
  });

  it('makes one at a time, and is free again when the reader leaves', async () => {
    const s = await start();
    const first = await s.get('backup');
    expect(leftovers(s.dataDir)).toEqual([]);
    expect(await check(s)).toBe('busy');
    expect((await s.get('backup')).status).toBe(409);
    await first.body!.cancel();
    expect(await check(s)).toBeNull();
  });

  it('gives up a download that stops moving', async () => {
    const s = await start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const res = await s.get('backup');
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await expect(res.arrayBuffer()).rejects.toThrow();
    expect(await check(s)).toBeNull();
  });

  it('refuses when the disk has too little room', async () => {
    const s = await start();
    disk.full = true;
    expect(await check(s)).toBe('disk');
    expect((await s.get('backup')).status).toBe(503);
    expect(leftovers(s.dataDir)).toEqual([]);
  });

  it('removes what a stopped server left behind, and nothing else', async () => {
    const s = await start((dir) => {
      for (const name of [
        '.backup-0123456789abcdef.tmp',
        '.backup-0123456789abcdef.tmp-journal',
        'backup.db',
      ]) {
        writeFileSync(join(dir, name), 'x');
      }
    });
    // Another console on the same folder, as the trial has one, must not touch a copy that is being written.
    expect(leftovers(s.dataDir)).toHaveLength(2);
    removeBackupLeftovers(s.dataDir);
    expect(leftovers(s.dataDir)).toEqual([]);
    expect(readdirSync(s.dataDir)).toContain('backup.db');
  });
});
