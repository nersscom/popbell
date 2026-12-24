import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { AdminOverview, AdminSite, LiveConversation } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { type Attention, attention, invites, TASK_DUTIES } from '../lib/attention.ts';
import { extension, inBrief } from '../lib/extension.ts';
import { formatDuration, formatNumber, formatPercent } from '../lib/format.ts';
import { useLoad } from '../lib/hooks.ts';
import { groups, inboxChanges, livePath } from '../lib/live.ts';
import { sitePath } from '../lib/router.ts';
import { can, lang } from '../lib/store.ts';
import { Empty, ErrorNotice, LinkButton, OutLink, PageHead, Segmented, Skeleton } from '../ui/basics.tsx';
import { CrawlStatus, useCrawl } from '../ui/Crawl.tsx';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { KnowledgeMap } from '../ui/KnowledgeMap.tsx';
import { DailyChart } from './DailyChart.tsx';

const RANGES = ['7', '30', '90'] as const;

export function Overview({ site }: { site: AdminSite }) {
  const [range, setRange] = useState<(typeof RANGES)[number]>('30');
  const o = t.value.overview;
  const overview = useLoad(
    (signal) => api.overview(site.id, Number(range), signal),
    [range, inboxChanges.value],
  );
  const crawl = useCrawl(can('knowledge') ? site.id : null, overview.reload);
  const context = useLoad(
    async (signal) => ({
      llm: can('manage') ? await api.llm() : null,
      conversations: (await api.conversations(site.id, { limit: 1 }, signal)).total,
      // Without it the rest of the page is still worth showing.
      prep: can('knowledge') ? await api.prep(site.id, signal).catch(() => null) : null,
      map: can('knowledge') ? await api.prepMap(site.id, signal).catch(() => null) : null,
    }),
    [],
  );
  const data = overview.data;
  const waiting = groups.value.waiting;
  const { overview: Added } = extension.value;
  const tasks =
    data && context.data && crawl.data !== undefined
      ? attention({
          site,
          overview: data,
          crawl: crawl.data,
          waiting: waiting.length,
          ...context.data,
        }).filter(({ kind }) => can(TASK_DUTIES[kind]))
      : null;
  const needs = tasks ? <Tasks site={site} tasks={tasks} waiting={waiting} /> : <Skeleton rows={4} />;

  return (
    <>
      <PageHead
        title={t.value.nav.overview}
        headline={data && data.totals.questions > 0 && <Statement data={data} days={range} />}
      >
        {data && (
          <Segmented
            label={o.range}
            value={range}
            options={RANGES.map((value) => ({ value, label: o.days(Number(value)) }))}
            onChange={setRange}
          />
        )}
      </PageHead>
      <ErrorNotice
        error={overview.error ?? context.error}
        retry={overview.error ? overview.reload : context.reload}
      />
      {crawl.data?.status === 'running' && <CrawlStatus job={crawl.data} />}
      {Added && <Added site={site} />}
      {context.data && invites(context.data.prep) && <PrepInvitation site={site} />}
      {context.data?.conversations === 0 && data?.totals.questions === 0 ? (
        <>
          {needs}
          <Empty icon="overview" title={o.nothingYet}>
            {o.nothingYetBody}
          </Empty>
        </>
      ) : data ? (
        <div class={overview.loading ? 'refetching' : undefined}>
          <div class="today">
            {needs}
            <Figures site={site} data={data} />
          </div>
          <DailyChart days={data.days} />
          {context.data?.map && <KnowledgeMap site={site} map={context.data.map} />}
          <div class="columns">
            <Origins data={data} />
            <TopPages data={data} />
            <TopGaps site={site} data={data} />
          </div>
        </div>
      ) : (
        overview.loading && <Skeleton rows={8} />
      )}
    </>
  );
}

/** The page starts with what happened, in a sentence, instead of a row of figures to interpret. */
function Statement({ data, days }: { data: AdminOverview; days: string }) {
  const { totals } = data;
  const o = t.value.overview;
  const facts = [
    ...(totals.answeredRate === null ? [] : [o.facts.answered(formatPercent(totals.answeredRate))]),
    ...(totals.leads ? [o.facts.leads(formatNumber(totals.leads, lang.value))] : []),
  ];
  const [first, between, end] = o.joints;
  return (
    <span class="statement">
      {o.statement(days, formatNumber(totals.questions, lang.value))}
      {facts.map((fact, i) => (
        <>
          {i ? between : first}
          <mark>{fact}</mark>
        </>
      ))}
      {end}
    </span>
  );
}

function PrepInvitation({ site }: { site: AdminSite }) {
  const p = t.value.prep;
  return (
    <section class="panel prep-invitation">
      <span class="prep-mark">
        <Icon name="prep" size={22} />
      </span>
      <div>
        <h2>{p.invite}</h2>
        <p>{p.inviteBody}</p>
      </div>
      <LinkButton tone="primary" href={sitePath(site.id, 'prep')}>
        {p.inviteAction}
      </LinkButton>
    </section>
  );
}

/** What waits for a person, most urgent first: how many, what, and the one thing to do about it. */
function Tasks({
  site,
  tasks,
  waiting,
}: {
  site: AdminSite;
  tasks: Attention[];
  waiting: LiveConversation[];
}) {
  const o = t.value.overview;
  return (
    <section class="todo" aria-labelledby="todo-title">
      <h2 id="todo-title">{o.attention}</h2>
      {tasks.length ? (
        <ol>
          {tasks.map((task, i) => {
            const view = describe(task, site, waiting);
            return (
              <li key={task.kind} class={view.urgent ? 'todo-item is-urgent' : 'todo-item'}>
                <span class="todo-count">{view.count ?? <Icon name={view.icon} size={22} />}</span>
                <div>
                  <strong>{view.title}</strong>
                  {view.body && <p>{view.body}</p>}
                </div>
                <LinkButton small tone={i === 0 ? 'primary' : 'secondary'} href={view.href}>
                  {view.action}
                </LinkButton>
              </li>
            );
          })}
        </ol>
      ) : (
        <p class="all-good">
          <Icon name="check" size={16} />
          {o.allGood}
        </p>
      )}
    </section>
  );
}

function describe(
  task: Attention,
  site: AdminSite,
  waiting: LiveConversation[],
): {
  icon: IconName;
  urgent?: boolean;
  /** Stands in front of the title in large figures. */
  count?: string;
  title: string;
  body?: string;
  action: string;
  href: string;
} {
  const o = t.value.overview;
  const n = (value: number) => formatNumber(value, lang.value);
  switch (task.kind) {
    case 'waiting': {
      // Whoever has waited longest is first in the list, and their own words say best what it is about.
      const first = waiting[0];
      return {
        icon: 'headset',
        count: n(task.count),
        title: o.waiting(task.count),
        body: first && inBrief(first.lastText, first.translation),
        action: o.waitingAction,
        href: livePath(),
      };
    }
    case 'crawlFailed':
      return {
        icon: 'alert',
        urgent: true,
        title: o.crawlFailed,
        action: o.crawlFailedAction,
        href: sitePath(site.id, 'knowledge'),
      };
    case 'crawlPartial':
      return {
        icon: 'info',
        count: n(task.count),
        title: o.crawlPartial(task.count),
        action: o.crawlFailedAction,
        href: sitePath(site.id, 'knowledge'),
      };
    case 'noKnowledge':
      return {
        icon: 'alert',
        urgent: true,
        title: o.noKnowledge,
        body: o.noKnowledgeBody,
        action: o.noKnowledgeAction,
        href: sitePath(site.id, 'knowledge'),
      };
    case 'leads':
      return {
        icon: 'tag',
        count: n(task.count),
        title: t.value.leads.task(task.count),
        body: t.value.leads.taskBody,
        action: t.value.leads.taskAction,
        href: sitePath(site.id, 'leads'),
      };
    case 'unread':
      return {
        icon: 'inbox',
        count: n(task.count),
        title: o.unread(task.count),
        body: o.unreadBody,
        action: o.unreadAction,
        href: sitePath(site.id, 'messages'),
      };
    case 'decide':
      return {
        icon: 'prep',
        count: n(task.count),
        title: t.value.prep.waiting(task.count),
        body: t.value.prep.waitingBody,
        action: t.value.prep.waitingAction,
        href: sitePath(site.id, 'prep'),
      };
    case 'gaps':
      return {
        icon: 'question',
        count: n(task.count),
        title: o.gaps(task.count),
        body: o.gapsBody,
        action: o.gapsAction,
        href: sitePath(site.id, 'gaps'),
      };
    case 'notSeen':
      return {
        icon: 'chat',
        title: o.notSeen,
        body: o.notSeenBody,
        action: o.notSeenAction,
        href: sitePath(site.id, 'channels', 'web'),
      };
    case 'noModel':
      return {
        icon: 'model',
        title: o.noModel,
        body: o.noModelBody,
        action: o.noModelAction,
        href: '#/model',
      };
    case 'modelFailed':
    case 'modelReplaced':
      return {
        icon: 'alert',
        urgent: true,
        title: o.modelFailed,
        body: task.kind === 'modelReplaced' ? t.value.model.backupAnswers : t.value.model.quotesAnswer,
        action: o.modelFailedAction,
        href: '#/model',
      };
    case 'budget':
      return {
        icon: 'alert',
        urgent: true,
        count: `${task.count}%`,
        title: o.budget,
        body: o.budgetBody,
        action: o.budgetAction,
        href: sitePath(site.id, 'settings', 'limits'),
      };
  }
}

/** A share per day, or null for a day on which there was nothing to take a share of. */
const perDay = (
  days: AdminOverview['days'],
  part: (day: AdminOverview['days'][number]) => [number, number],
) =>
  days.map((day) => {
    const [value, of] = part(day);
    return of > 0 ? Math.min(1, value / of) : null;
  });

/** The period in six figures. A small chart stands only where the server counted day by day. */
function Figures({ site, data }: { site: AdminSite; data: AdminOverview }) {
  const o = t.value.overview;
  const { totals, days } = data;
  const n = (value: number) => formatNumber(value, lang.value);
  const rated = totals.positive + totals.negative;
  const budget = site.settings.limits.dailyTokenBudget;
  const used = budget ? Math.min(1, data.tokensToday / budget) : 0;
  const handed = days.reduce((sum, day) => sum + day.human, 0);
  return (
    <dl class="figures">
      <Figure
        label={o.chartAnswered}
        value={formatPercent(totals.answeredRate)}
        note={o.answeredNote(n(totals.questions))}
      >
        <Spark values={perDay(days, (d) => [d.answered, d.questions])} />
      </Figure>
      <Figure label={o.instant} value={formatPercent(totals.instantRate)} note={o.instantNote}>
        <Spark
          values={perDay(days, (d) => [
            d.faq + d.cache + d.extractive,
            d.faq + d.cache + d.extractive + d.llm,
          ])}
        />
      </Figure>
      <Figure
        label={o.firstToken}
        value={formatDuration(totals.medianFirstTokenMs)}
        note={o.firstTokenNote}
      />
      <Figure
        label={o.feedback}
        value={formatPercent(rated ? totals.positive / rated : null)}
        note={rated ? o.feedbackNote(totals.positive, totals.negative) : o.noFeedback}
      >
        {rated > 0 && (
          <span class="parts" aria-hidden="true">
            <i style={{ flexGrow: totals.positive }} />
            <i style={{ flexGrow: totals.negative }} />
          </span>
        )}
      </Figure>
      <Figure label={o.conversations} value={n(totals.conversations)} note={o.conversationsNote(n(handed))} />
      <Figure
        label={o.tokens}
        value={n(data.tokensToday)}
        note={budget ? o.tokensNote(n(budget)) : o.tokensNoLimit}
      >
        {budget > 0 && (
          <span class={used >= 0.8 ? 'meter is-high' : 'meter'} aria-hidden="true">
            <i style={{ width: `${used * 100}%` }} />
          </span>
        )}
      </Figure>
    </dl>
  );
}

function Figure(props: { label: string; value: string; note: string; children?: ComponentChildren }) {
  return (
    <div class="figure">
      <dt>{props.label}</dt>
      <dd>{props.value}</dd>
      <div class="figure-trend">{props.children}</div>
      <p>{props.note}</p>
    </div>
  );
}

const SPARK = { width: 96, height: 28, pad: 4 };

/** How a share moved day by day. The line is quiet; only the newest day is marked. */
function Spark({ values }: { values: (number | null)[] }) {
  const known = values.filter((value): value is number => value !== null);
  if (known.length < 2) return null;
  const { width, height, pad } = SPARK;
  const top = Math.max(...known);
  // A share that hardly moves is drawn as nearly level, not as a mountain range.
  const bottom = Math.min(Math.min(...known), top - 0.2);
  const x = (i: number) => pad + (i / (values.length - 1)) * (width - 2 * pad);
  const y = (value: number) => pad + (1 - (value - bottom) / (top - bottom)) * (height - 2 * pad);
  let path = '';
  let pen = false;
  let last = { x: 0, y: 0 };
  values.forEach((value, i) => {
    if (value === null) {
      pen = false;
      return;
    }
    last = { x: x(i), y: y(value) };
    path += `${pen ? 'L' : 'M'}${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    pen = true;
  });
  return (
    <svg class="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
      <title>{t.value.overview.trend}</title>
      <path d={path} />
      <circle cx={last.x} cy={last.y} r="3" />
    </svg>
  );
}

function Origins({ data }: { data: AdminOverview }) {
  const o = t.value.overview;
  const sum = (key: 'faq' | 'cache' | 'llm' | 'extractive' | 'blocked' | 'questions') =>
    data.days.reduce((total, day) => total + day[key], 0);
  const known = [
    { label: o.sourceFaq, value: sum('faq') },
    { label: o.sourceCache, value: sum('cache') },
    { label: o.sourceLlm, value: sum('llm') },
    { label: o.sourceExtractive, value: sum('extractive') },
  ];
  const max = Math.max(1, ...known.map((row) => row.value));
  const blocked = sum('blocked');
  return (
    <section class="panel">
      <h2>{o.sources}</h2>
      <ul class="bars">
        {known.map((row) => (
          <li key={row.label}>
            <span>{row.label}</span>
            <span class="bar">
              <i style={{ width: `${(row.value / max) * 100}%` }} />
            </span>
            <b>{formatNumber(row.value, lang.value)}</b>
          </li>
        ))}
      </ul>
      {blocked > 0 && <p class="hint">{o.blocked(formatNumber(blocked, lang.value))}</p>}
    </section>
  );
}

function TopPages({ data }: { data: AdminOverview }) {
  const o = t.value.overview;
  return (
    <section class="panel">
      <h2>{o.pages}</h2>
      {data.topPages.length ? (
        <ol class="ranking">
          {data.topPages.slice(0, 5).map((page) => (
            <li key={page.url}>
              <span>
                <OutLink url={page.url}>{page.title || pageName(page.url)}</OutLink>
                {page.title && <small>{pageName(page.url)}</small>}
              </span>
              <b>{formatNumber(page.questions, lang.value)}</b>
            </li>
          ))}
        </ol>
      ) : (
        <p class="hint">{o.pagesEmpty}</p>
      )}
    </section>
  );
}

function TopGaps({ site, data }: { site: AdminSite; data: AdminOverview }) {
  const o = t.value.overview;
  const gaps = data.topGaps.filter((gap) => gap.status === 'open').slice(0, 5);
  return (
    <section class="panel">
      <h2>{o.topGaps}</h2>
      {gaps.length ? (
        <ol class="ranking">
          {gaps.map((gap) => (
            <li key={gap.id}>
              {can('knowledge') ? (
                <a href={sitePath(site.id, 'gaps', gap.id)}>{gap.question}</a>
              ) : (
                <span>{gap.question}</span>
              )}
              <b>{o.times(formatNumber(gap.count, lang.value))}</b>
            </li>
          ))}
        </ol>
      ) : (
        <p class="hint">{o.topGapsEmpty}</p>
      )}
    </section>
  );
}
