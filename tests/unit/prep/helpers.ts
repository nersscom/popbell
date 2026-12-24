import { expect, onTestFinished, vi } from 'vitest';
import { mockJson } from '../../../scripts/mock-json.mjs';
import type { Llm, LlmEvent, LlmRequest, Logger, Site } from '../../../src/server/contracts.ts';
import { openDb } from '../../../src/server/db/index.ts';
import { createPrep } from '../../../src/server/prep/index.ts';
import { createGuard } from '../../../src/server/security/guard.ts';
import { createUsage } from '../../../src/server/usage.ts';
import type { AdminLlm, PrepItemStatus, PrepStatus } from '../../../src/shared/api.ts';
import { testConfig } from '../core/helpers.ts';
import { fakeLlm, setup } from '../knowledge/helpers.ts';

export type Asked =
  'questions' | 'topics' | 'sorting' | 'answers' | 'verdicts' | 'pairs' | 'phrasing' | 'origins';
/** What the model says: an object for its JSON, or a text as it is. Undefined leaves it to the stand-in model. */
export type Reply = (asked: Asked, prompt: string, request: LlmRequest, signal: AbortSignal) => unknown;

export const SHIPPING = `# 运费

满 299 元包邮，不满 299 元收取 12 元运费。

# 退货

签收 7 天内可以无理由退货，退回的运费由买家承担。

# 保修

G1 整机保修 1 年，G2 整机保修 2 年。`;

/** Preparing with the real knowledge base, database and budget, and a model that is played by a function. */
export function prepSetup(options: { reply?: Reply; db?: ReturnType<typeof openDb>; options?: object } = {}) {
  const db = options.db ?? openDb(':memory:');
  const requests: { asked: Asked; prompt: string }[] = [];
  const control = {
    reply: options.reply ?? (() => undefined),
    running: 0,
    most: 0,
    model: { provider: 'openai', model: 'big' } as Partial<AdminLlm['prep']>,
  };
  const plain = fakeLlm().describe();
  const llm: Llm = fakeLlm({
    describe: () => ({ ...plain, prep: { ...plain.prep, ...control.model } }),
    async *stream(request: LlmRequest, signal: AbortSignal): AsyncGenerator<LlmEvent> {
      const asked = request.json!.name as Asked;
      const prompt = request.messages[0]!.content as string;
      requests.push({ asked, prompt });
      control.most = Math.max(control.most, ++control.running);
      try {
        const { schema } = request.json!;
        const said = (await control.reply(asked, prompt, request, signal)) ?? mockJson({ schema, prompt });
        yield { type: 'text', text: typeof said === 'string' ? said : JSON.stringify(said) };
        yield { type: 'end', tokensIn: 100, tokensOut: 20, stopReason: 'end' };
      } finally {
        control.running--;
      }
    },
  });
  const { sites, site, knowledge } = setup({ db, llm });
  const usage = createUsage(db);
  const guard = createGuard({ config: testConfig(), usage });
  const logged: string[] = [];
  const log: Logger = { info() {}, warn() {}, error: (msg, more) => logged.push(`${msg} ${more?.error}`) };
  // The timer is off unless a test asks for it.
  const all = { tickMs: 1_000_000, pauses: [], ...options.options };
  const open = () => createPrep({ db, log, sites, guard, usage, knowledge, llm }, all);
  const prep = open();
  onTestFinished(async () => {
    await prep.close();
    await knowledge.close();
  });

  const now = (): Site => sites.get(site.id)!;
  const status = (): PrepStatus => prep.status(now());
  return {
    db,
    sites,
    knowledge,
    usage,
    prep,
    requests,
    control,
    logged,
    /** The same server after a restart. */
    reopen: open,
    get site() {
      return now();
    },
    status,
    /** How many times a part of a document was read. */
    reads: () =>
      requests.filter(({ asked, prompt }) => asked === 'questions' && prompt.includes('<page')).length,
    add: async (title: string, content: string, url?: string) =>
      (await knowledge.upsert(site.id, { kind: url ? 'page' : 'text', title, content, url: url ?? null })).id,
    /** Waits for the end of a run and returns the status. */
    async settled(ends: string[] = ['done']): Promise<PrepStatus> {
      await vi.waitFor(() => expect(ends).toContain(status().run?.status), { timeout: 10_000, interval: 5 });
      return status();
    },
    async run(ends?: string[], everything = false): Promise<PrepStatus> {
      prep.start(now(), { trigger: 'owner', everything });
      return this.settled(ends);
    },
    items: (wanted: PrepItemStatus | 'open') =>
      prep.items(site.id, { status: wanted, offset: 0, limit: 200 }).items,
    faqs: () =>
      (
        db.prepare('SELECT * FROM faqs WHERE site_id = ? ORDER BY rowid').all(site.id) as unknown as Row[]
      ).map((row) => ({
        ...row,
        variants: JSON.parse(row.variants) as string[],
        evidence: JSON.parse(row.evidence) as { quote: string; docId: string }[],
      })),
    addFaq(question: string, answer: string, variants: string[] = []): string {
      const id = `faq_${question}`;
      db.prepare(
        'INSERT INTO faqs (id, site_id, question, answer, variants, updated_at) VALUES (?, ?, ?, ?, ?, 1)',
      ).run(id, site.id, question, answer, JSON.stringify(variants));
      knowledge.bumpVersion(site.id);
      return id;
    },
    addGap(question: string, count = 1): void {
      db.prepare(
        'INSERT INTO gaps (id, site_id, norm, question, count, last_at) VALUES (?, ?, ?, ?, ?, 1)',
      ).run(`gap_${question}`, site.id, question, question, count);
    },
  };
}

interface Row {
  id: string;
  question: string;
  variants: string;
  answer: string;
  origin: string;
  enabled: number;
  evidence: string;
}

/** A model that finds these questions, and answers each with one quote. */
export function script(
  facts: { ask: string; say: string; quote?: string; variants?: string[]; importance?: number }[],
): Reply {
  return (asked, prompt) => {
    if (asked === 'questions') {
      // The website as a whole, or one of its pages.
      const isWhole = prompt.startsWith('{');
      const found = facts.filter(({ quote }) => (isWhole ? !quote : quote && prompt.includes(quote)));
      return {
        questions: found.map(({ ask, variants = [], importance = 3 }) => ({
          question: ask,
          variants,
          topic: '售后',
          importance,
        })),
      };
    }
    if (asked !== 'answers') return undefined;
    return {
      answers: questionsIn(prompt).map((question, i) => {
        const fact = facts.find(({ ask }) => ask === question);
        const isThere = fact?.quote !== undefined && prompt.includes(fact.quote);
        return {
          q: i + 1,
          result: isThere ? 'answer' : 'missing',
          prepared: '',
          options: isThere ? [{ answer: fact.say, quotes: [{ source: 1, text: fact.quote }] }] : [],
          reason: isThere ? '' : '网站没有说明。',
        };
      }),
    };
  };
}

export const questionsIn = (prompt: string): string[] =>
  [...prompt.matchAll(/<question n="\d+">\n(.*)\n/g)].map(([, question]) => question!);
