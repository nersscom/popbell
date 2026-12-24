import { randomUUID } from 'node:crypto';
import type { Evidence, PrepRun, Source } from '../../shared/api.ts';
import type { Services } from '../contracts.ts';
import { type Db, tx } from '../db/index.ts';
import { DEMOS } from '../demo.ts';
import { newId } from '../security/crypto.ts';
import { hashPasswordSync } from '../security/password.ts';
import { seedSite } from '../seed.ts';
import { utcDay } from '../usage.ts';
import en from './en.json' with { type: 'json' };
import type { Examples, ExampleTurn, Passage } from './examples.ts';
import zh from './zh.json' with { type: 'json' };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PREPARED_DAYS_AGO = 12;
const DAYS = 30;

const EXAMPLES = { 'demo-en': en as Examples, demo: zh as Examples };

const ADD_USER =
  'INSERT OR IGNORE INTO users (id, login, name, role, password, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)';

/** Before the services start: they look up who takes conversations. */
export function addGuest(
  db: Db,
  { id, login, password }: { id: string; login: string; password: string },
): void {
  const now = Date.now();
  db.prepare(ADD_USER).run(id, login, 'Guest', 'owner', hashPasswordSync(password), now - 40 * DAY, now);
  db.prepare("INSERT INTO kv (key, value) VALUES ('live.available', ?)").run(JSON.stringify([id]));
}

/** Fills an empty database with two demo websites and a month of made-up activity. */
export async function seedExamples(services: Services): Promise<void> {
  const { db } = services;
  const now = Date.now();
  const addUser = db.prepare(ADD_USER);
  // Nobody knows it, so nobody signs in as one of the team.
  const unknown = hashPasswordSync(randomUUID());
  for (const site of DEMOS) {
    const examples = EXAMPLES[site.id as keyof typeof EXAMPLES];
    // Its prepared answers are among the examples.
    await seedSite(services, { ...site, faqs: [] });
    tx(db, () => fill(db, site.id, examples, now));
  }

  function fill(db: Db, siteId: string, examples: Examples, now: number): void {
    const random = dice(siteId.length);
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
    const pages = new Map(
      (
        db
          .prepare("SELECT id, url, title FROM documents WHERE site_id = ? AND kind = 'page'")
          .all(siteId) as {
          id: string;
          url: string;
          title: string;
        }[]
      ).map((row) => [new URL(row.url).pathname.split('/').pop() || 'index.html', row]),
    );
    const pageOf = (file: string) => {
      const page = pages.get(file);
      if (!page) throw new Error(`${siteId} has no page ${file}`);
      return page;
    };

    // ------------------------------------------------------------- people

    const team = examples.team.map(({ login, name, role }, i) => {
      const id = `usr_${siteId}_${i}`;
      addUser.run(id, login, name, role, unknown, now - (30 - i) * DAY, now - (i + 1) * 3 * HOUR);
      return { id, login, name };
    });

    // ------------------------------------------------------------- prepared answers

    const evidenceOf = ({ page, heading, quote }: Passage): Evidence => {
      const { id, url, title } = pageOf(page);
      return { docId: id, title, url, heading, quote };
    };
    const prepared = now - PREPARED_DAYS_AGO * DAY;
    const addFaq = db.prepare(
      `INSERT INTO faqs (id, site_id, question, variants, answer, hits, updated_at, origin, evidence)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ai', ?)`,
    );
    const addItem = db.prepare(
      `INSERT INTO prep_items (id, site_id, norm, question, topic, status, importance, asked, reason, options, faq_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const { question, variants, answer, topic, importance, evidence } of examples.faqs) {
      const id = newId('faq');
      const asked = importance === 3 ? 6 + Math.floor(random() * 40) : Math.floor(random() * 5);
      const proof = JSON.stringify(evidence.map(evidenceOf));
      addFaq.run(id, siteId, question, JSON.stringify(variants), answer, asked, prepared, proof);
      const item = [newId('prp'), siteId, id, question, topic, 'answered', importance, asked, '', '[]', id];
      addItem.run(...(item as string[]), prepared);
    }
    for (const { question, topic, status, asked, reason, options } of examples.open) {
      const id = newId('prp');
      const shown = JSON.stringify(
        options.map(({ answer, evidence }) => ({ answer, evidence: evidence.map(evidenceOf) })),
      );
      addItem.run(id, siteId, id, question, topic, status, 3, asked, reason, shown, null, prepared);
    }
    db.prepare(
      'INSERT INTO prep_documents (doc_id, content_hash, read_at) SELECT id, content_hash, max(updated_at, ?) FROM documents WHERE site_id = ?',
    ).run(prepared, siteId);
    const questions = examples.faqs.length + examples.open.length;
    const run: PrepRun = {
      id: newId('run'),
      status: 'done',
      trigger: 'owner',
      stage: 'finished',
      documents: { done: pages.size, total: pages.size },
      questions: { done: questions, total: questions },
      published: examples.faqs.length,
      needsYou: examples.open.length,
      withdrawn: 0,
      // As measured with the model that SHOWN_MODEL names for prep.
      tokens: 3430 * questions,
      error: null,
      startedAt: prepared,
      finishedAt: prepared + 10 * MINUTE,
    };
    db.prepare('INSERT INTO prep_runs (id, site_id, data, started_at) VALUES (?, ?, ?, ?)').run(
      run.id,
      siteId,
      JSON.stringify(run),
      run.startedAt,
    );

    // ------------------------------------------------------------- conversations

    const lang = siteId === 'demo' ? 'zh' : 'en';
    const addSession = db.prepare(
      `INSERT INTO sessions (id, site_id, ip_hash, lang, first_page_url, created_at, last_active_at, human, human_user, human_since)
       VALUES (?, ?, 'example', ?, ?, ?, ?, ?, ?, ?)`,
    );
    const addQuestion = db.prepare(
      `INSERT INTO messages (id, session_id, site_id, client_id, role, text, status, mode, page_url, page_title, created_at)
       VALUES (?, ?, ?, ?, 'user', ?, 'done', ?, ?, ?, ?)`,
    );
    const addAnswer = db.prepare(
      `INSERT INTO messages (id, session_id, site_id, reply_to, role, text, status, mode, answered, sources, rating,
         author, interest, offer_contact, tokens_in, tokens_out, first_token_ms, total_ms, created_at)
       VALUES (?, ?, ?, ?, 'assistant', ?, 'done', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    function open(
      page: string,
      from: number,
      to: number,
      stage: string | null = null,
      by: string | null = null,
    ) {
      const id = newId('ses');
      addSession.run(id, siteId, lang, pageOf(page).url, from, to, stage, by, stage ? to - 2 * MINUTE : null);
      return id;
    }

    function say(session: string, turn: ExampleTurn, at: number, interest = 0, offer = 0): void {
      const { url, title } = pageOf(turn.page);
      const asked = newId('msg');
      addQuestion.run(asked, session, siteId, randomUUID(), turn.question, null, url, title, at);
      const sources: Source[] = turn.sources.map(({ page, heading, quote }, i) => {
        const source = pageOf(page);
        return { n: i + 1, title: source.title, url: source.url, heading, snippet: quote };
      });
      const slow = turn.mode === 'llm';
      const rating = random() < 0.2 ? (turn.answered ? 1 : -1) : null;
      const values = [newId('msg'), session, siteId, asked, turn.answer, turn.mode, turn.answered ? 1 : 0];
      const first = 380 + Math.floor(random() * 500);
      const cost = slow ? [1800, 140, first, first + 1300] : [0, 0, null, 8];
      addAnswer.run(...values, JSON.stringify(sources), rating, null, interest, offer, ...cost, at + 2500);
    }

    for (let day = DAYS - 1; day >= 0; day--) {
      const date = now - day * DAY;
      const weekend = [0, 6].includes(new Date(date).getUTCDay());
      const visitors = Math.round((weekend ? 12 : 24) * (1.35 - day / 50) + random() * 8);
      // Today has only had some hours, and the last visitor left a while ago.
      const length = day ? DAY : Math.max(HOUR, (now % DAY) - 25 * MINUTE);
      const from = day ? date - (date % DAY) : now - 25 * MINUTE - length;
      const count = day ? visitors : Math.max(2, Math.round((visitors * length) / DAY));
      const times = Array.from({ length: count }, () => from + Math.floor(random() * (length - 10 * MINUTE)));
      const today = new Set<ExampleTurn>();
      for (const start of times.sort((x, y) => x - y)) {
        const turns = [pick(examples.talks)];
        while (random() < 0.45 && turns.length < 6) turns.push(pick(examples.talks));
        const session = open(turns[0]!.page, start, start + turns.length * MINUTE);
        for (const [k, turn] of turns.entries()) {
          // Who asks what somebody else has asked that day gets the stored answer.
          const mode = turn.mode !== 'faq' && today.has(turn) && turn.answered ? 'cache' : turn.mode;
          today.add(turn);
          say(session, { ...turn, mode }, start + k * 70_000);
        }
      }
    }

    // ------------------------------------------------------------- leads, messages, open questions

    const addContact = db.prepare(
      `INSERT INTO contacts (id, site_id, session_id, name, contact, message, page_url, read, lead, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [i, lead] of examples.leads.entries()) {
      const at = now - 40 * MINUTE - Math.round(i ** 1.7 * 5 * HOUR);
      const session = open(lead.page, at, at + MINUTE);
      say(session, lead, at, 1, lead.contact ? 0 : 1);
      if (!lead.contact) continue;
      const row = [
        newId('ct'),
        siteId,
        session,
        lead.name,
        lead.contact,
        lead.question,
        pageOf(lead.page).url,
      ];
      addContact.run(...row, lead.read ? 1 : 0, 1, at + MINUTE);
    }
    for (const [i, { name, contact, message, page, read }] of examples.messages.entries()) {
      const row = [newId('ct'), siteId, null, name, contact, message, pageOf(page).url];
      addContact.run(...row, read ? 1 : 0, 0, now - (6 + i * 22) * HOUR);
    }
    const addGap = db.prepare(
      'INSERT INTO gaps (id, site_id, norm, question, count, page_url, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const [i, { question, page, count }] of examples.gaps.entries()) {
      const id = newId('gap');
      addGap.run(id, siteId, id, question, count, pageOf(page).url, now - (2 + i * 9) * HOUR);
    }

    db.prepare(
      "INSERT INTO channels_seen (site_id, channel, source, first_at, last_at) VALUES (?, 'web', ?, ?, ?)",
    ).run(siteId, new URL(pageOf('index.html').url).origin, now - DAYS * DAY, now - MINUTE);

    // ------------------------------------------------------------- live support

    for (const { stage, page, lines } of examples.live) {
      const start = now - (lines.length + 1) * MINUTE;
      const session = open(page, start, now - MINUTE, stage, stage === 'active' ? team[0]!.id : null);
      const { url, title } = pageOf(page);
      for (const [k, { by, text }] of lines.entries()) {
        const at = start + k * MINUTE;
        if (by === 'visitor') {
          const mode = k > 1 ? 'human' : null;
          addQuestion.run(newId('msg'), session, siteId, randomUUID(), text, mode, url, title, at);
        } else {
          const mode = by === 'staff' ? 'human' : 'llm';
          const author = by === 'staff' ? team[0]!.name : null;
          const values = [newId('msg'), session, siteId, null, text, mode, null, '[]', null, author];
          addAnswer.run(...values, 0, 0, 0, 0, null, null, at);
        }
      }
    }

    // ------------------------------------------------------------- the month in numbers

    // Counted from the conversations above, so that all pages say the same.
    db.prepare(
      `INSERT INTO usage_daily (site_id, day, questions, answered, faq, cache, llm, tokens)
       SELECT site_id, date(created_at / 1000, 'unixepoch') AS day, count(*), sum(answered), sum(mode = 'faq'),
         sum(mode = 'cache'), sum(mode = 'llm'), sum(tokens_in + tokens_out)
       FROM messages WHERE site_id = ? AND reply_to IS NOT NULL GROUP BY day`,
    ).run(siteId);
    db.prepare(
      'UPDATE usage_daily SET human = abs(random()) % 3, blocked = abs(random()) % 2 WHERE site_id = ?',
    ).run(siteId);
    db.prepare('UPDATE usage_daily SET prep_tokens = ? WHERE site_id = ? AND day = ?').run(
      run.tokens,
      siteId,
      utcDay(prepared),
    );

    const note = db.prepare(
      'INSERT INTO audit (id, at, user_name, user_login, action, target) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const [owner] = team;
    note.run(
      newId('adt'),
      prepared - HOUR,
      owner!.name,
      owner!.login,
      'crawl.start',
      pageOf('index.html').url,
    );
  }
}

/** The same numbers every time, so that the examples look alike in both languages and after each renewal. */
function dice(seed: number): () => number {
  let state = seed + 7;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}
