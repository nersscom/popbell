import type { AdminLlm, AdminOverview, AdminSite, CrawlJob, Duty, PrepStatus } from '../../shared/api.ts';

export type Attention =
  | { kind: 'crawlFailed' | 'noKnowledge' | 'notSeen' | 'noModel' | 'modelFailed' | 'modelReplaced' }
  | { kind: 'waiting' | 'leads' | 'unread' | 'decide' | 'gaps' | 'crawlPartial' | 'budget'; count: number };

/** Who can do something about it. */
export const TASK_DUTIES: Record<Attention['kind'], Duty> = {
  crawlFailed: 'knowledge',
  crawlPartial: 'knowledge',
  noKnowledge: 'knowledge',
  decide: 'knowledge',
  gaps: 'knowledge',
  waiting: 'inbox',
  leads: 'inbox',
  unread: 'inbox',
  budget: 'manage',
  notSeen: 'manage',
  noModel: 'manage',
  modelFailed: 'manage',
  modelReplaced: 'manage',
};

/** What the owner should look at first, most urgent on top. */
export function attention(input: {
  site: AdminSite;
  overview: AdminOverview;
  crawl: CrawlJob | null;
  /** Null for people who may not see it. */
  llm: AdminLlm | null;
  /** Conversations ever, not only in the chosen period. */
  conversations: number;
  /** Null for people who do not look after the knowledge base. */
  prep: PrepStatus | null;
  /** Visitors who asked for a person and have none yet. */
  waiting?: number;
}): Attention[] {
  const { site, overview, crawl, llm, conversations, prep } = input;
  const out: Attention[] = [];
  // A person who waits comes before everything that can wait.
  if (input.waiting) out.push({ kind: 'waiting', count: input.waiting });
  const running = crawl?.status === 'running';
  if (crawl?.status === 'failed') out.push({ kind: 'crawlFailed' });
  else if (!site.stats.documents && !site.stats.faqs && !running) out.push({ kind: 'noKnowledge' });
  const usesModel = llm !== null && llm.provider !== 'none';
  if (usesModel && llm.failure) {
    const isReplaced = llm.backups.some(({ failure }) => !failure);
    out.push({ kind: isReplaced ? 'modelReplaced' : 'modelFailed' });
  }
  const budget = site.settings.limits.dailyTokenBudget;
  const percent = budget ? Math.floor((overview.tokensToday / budget) * 100) : 0;
  if (usesModel && percent >= 80) out.push({ kind: 'budget', count: Math.min(100, percent) });
  if (site.stats.openLeads) out.push({ kind: 'leads', count: site.stats.openLeads });
  if (site.stats.unreadContacts) out.push({ kind: 'unread', count: site.stats.unreadContacts });
  if (prep?.needsYou) out.push({ kind: 'decide', count: prep.needsYou });
  if (site.stats.openGaps) out.push({ kind: 'gaps', count: site.stats.openGaps });
  if (!conversations) out.push({ kind: 'notSeen' });
  if (!usesModel) out.push({ kind: 'noModel' });
  if (crawl?.status === 'done' && crawl.failed) out.push({ kind: 'crawlPartial', count: crawl.failed });
  return out;
}

/** Preparing was never tried, and could start right now. */
export const invites = (prep: PrepStatus | null): boolean => prep !== null && !prep.run && !prep.blocked;
