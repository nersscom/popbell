import { describe, expect, it } from 'vitest';
import { attention, invites } from '../../../src/admin/lib/attention.ts';
import { labelled, ticks } from '../../../src/admin/lib/chart.ts';
import {
  type AdminLlm,
  type AdminOverview,
  type AdminSite,
  type CrawlJob,
  DEFAULT_SETTINGS,
  type LlmBackup,
  type PrepStatus,
} from '../../../src/shared/api.ts';

const site = (stats: Partial<AdminSite['stats']> = {}, dailyTokenBudget = 1000): AdminSite => ({
  id: 's1',
  name: 'Shop',
  baseUrl: 'https://example.com',
  allowedOrigins: [],
  createdAt: 0,
  stats: { documents: 5, chunks: 9, faqs: 0, openGaps: 0, unreadContacts: 0, openLeads: 0, ...stats },
  settings: { ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits, dailyTokenBudget } },
});
const overview = (tokensToday = 0) => ({ tokensToday }) as AdminOverview;
const crawl = (status: CrawlJob['status'], failed = 0) => ({ status, failed }) as CrawlJob;
const llm = (provider: AdminLlm['provider']) => ({ provider }) as AdminLlm;
const kinds = (input: Partial<Parameters<typeof attention>[0]>) =>
  attention({
    site: site(),
    overview: overview(),
    crawl: null,
    llm: llm('anthropic'),
    conversations: 3,
    prep: null,
    ...input,
  }).map((item) => item.kind);

describe('what needs attention', () => {
  it('is quiet when everything works', () => {
    expect(kinds({ crawl: crawl('done') })).toEqual([]);
  });

  it('puts what stops answers before what can wait', () => {
    expect(
      kinds({
        site: site({ unreadContacts: 2, openLeads: 1, openGaps: 4 }),
        crawl: crawl('failed'),
        overview: overview(900),
        conversations: 0,
      }),
    ).toEqual(['crawlFailed', 'budget', 'leads', 'unread', 'gaps', 'notSeen']);
  });

  it('puts a visitor who waits for a person before everything else', () => {
    expect(kinds({ waiting: 2, crawl: crawl('failed'), site: site({ openLeads: 1 }) })).toEqual([
      'waiting',
      'crawlFailed',
      'leads',
    ]);
    expect(kinds({ waiting: 0 })).toEqual([]);
  });

  it('does not call the knowledge base empty while the first crawl runs', () => {
    const empty = site({ documents: 0 });
    expect(kinds({ site: empty, crawl: crawl('running') })).toEqual([]);
    expect(kinds({ site: empty })).toEqual(['noKnowledge']);
  });

  it('says that the model failed, and whether somebody stands in for it', () => {
    const failure = { at: '2026-12-01T00:00:00Z', error: 'x' };
    const failed = (backups: Partial<LlmBackup>[]) => ({ ...llm('openai'), failure, backups }) as AdminLlm;
    expect(kinds({ llm: failed([]) })).toEqual(['modelFailed']);
    expect(kinds({ llm: failed([{ failure }]) })).toEqual(['modelFailed']);
    expect(kinds({ llm: failed([{ failure }, { failure: null }]) })).toEqual(['modelReplaced']);
  });

  it('warns about tokens only when a model spends them', () => {
    expect(kinds({ overview: overview(5000), llm: llm('none') })).toEqual(['noModel']);
    expect(kinds({ overview: overview(5000), site: site({}, 0) })).toEqual([]);
    expect(kinds({ overview: overview(5000), llm: null })).not.toContain('budget');
  });
});

describe('preparing, as the overview sees it', () => {
  const prep = (over: Partial<PrepStatus> = {}) =>
    ({ blocked: null, run: null, needsYou: 0, ...over }) as PrepStatus;
  const run = { status: 'done' } as PrepStatus['run'];

  it('invites only someone who could start right now and never did', () => {
    expect(invites(prep())).toBe(true);
    expect(invites(prep({ blocked: 'no_model' }))).toBe(false);
    expect(invites(prep({ run }))).toBe(false);
    expect(invites(null)).toBe(false);
  });

  it('mentions open decisions and is silent otherwise', () => {
    expect(kinds({ prep: prep({ run }) })).toEqual([]);
    expect(kinds({ prep: prep({ run, needsYou: 3 }), site: site({ openGaps: 1 }) })).toEqual([
      'decide',
      'gaps',
    ]);
  });
});

describe('chart axis', () => {
  it('covers the largest value with a few whole steps', () => {
    for (const max of [0, 1, 3, 7, 10, 99, 268, 1001, 48_213]) {
      const values = ticks(max);
      expect(values[0]).toBe(0);
      expect(values.at(-1)!).toBeGreaterThanOrEqual(max);
      expect(values.length).toBeLessThanOrEqual(6);
      expect(values.every(Number.isInteger)).toBe(true);
    }
  });

  it('always labels the newest day, however narrow the chart', () => {
    for (const room of [0, 1, 4, 30, 500]) expect(labelled(30, room).has(29)).toBe(true);
    expect(labelled(90, 4).size).toBeLessThanOrEqual(4);
  });
});
