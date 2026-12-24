import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite, PrepRun, PrepSource, PrepStatus } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { formatNumber, formatRelative, hostOf } from '../lib/format.ts';
import { useAction, useDebounced, useLoad } from '../lib/hooks.ts';
import { current, progress, underWay, usePrep } from '../lib/prep.ts';
import { modelReason } from '../lib/reasons.ts';
import { sitePath } from '../lib/router.ts';
import { ask, can, lang, putSite, refreshSites, toast } from '../lib/store.ts';
import { plainAnswer } from '../ui/Answer.tsx';
import {
  Button,
  ErrorNotice,
  LinkButton,
  Notice,
  OutLink,
  PageHead,
  Skeleton,
  useTitle,
} from '../ui/basics.tsx';
import { SwitchField } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';
import { KnowledgeMap } from '../ui/KnowledgeMap.tsx';
import { PrepFlow } from '../ui/Schema.tsx';
import { PrepAnswers } from './PrepAnswers.tsx';
import { type Opened, PrepNeeds } from './PrepNeeds.tsx';

const count = (n: number) => formatNumber(n, lang.value);

function WhyFailed({ error }: { error: string }) {
  const { text, detail } = modelReason(error);
  return (
    <>
      <p>{t.value.prep.failed(text)}</p>
      {detail && <p class="muted">{t.value.reasons.original(detail)}</p>}
    </>
  );
}

const isUnfinished = ({ status }: PrepRun) => status === 'failed' || status === 'cancelled';

export function Prep({ site, rest }: { site: AdminSite; rest: string[] }) {
  const status = usePrep(site.id);
  const { busy, error, run } = useAction();
  const [opened, setOpened] = useState<Opened | null>(null);
  // `rest` is another array each time a question is chosen, even if it is the same one again.
  useEffect(() => {
    if (rest[0]) setOpened({ id: rest[0], focus: true });
  }, [rest]);
  const needs = useRef<HTMLDivElement>(null);
  const data = status.data;
  useTitle(t.value.nav.prep);
  // Once it has run, how it stands is the title.
  const titled = data?.run && (underWay(data.run) || data.coverage.total > 0 || !isUnfinished(data.run));

  // The map fills up while answers are being written.
  const covered = useDebounced(`${data?.coverage.answered}/${data?.coverage.total}`, 1500);
  const map = useLoad((signal) => api.prepMap(site.id, signal), [site.id, covered]);

  // The number of entries in the knowledge base has changed with it.
  const answered = data?.coverage.answered;
  const before = useRef(answered);
  useEffect(() => {
    if (before.current !== undefined && before.current !== answered) refreshSites().catch(() => {});
    before.current = answered;
  }, [answered]);

  /** An answer already on its way would show the state from before. */
  const replace = (next: PrepStatus) => {
    status.set(next);
    status.reload();
  };
  const start = (everything: boolean) =>
    run(async () => replace(await api.startPrep(site.id, lang.value, everything)));
  const stop = () => run(async () => replace(await api.stopPrep(site.id)));
  const again = async () => {
    const p = t.value.prep;
    const sure = await ask({
      title: p.againTitle,
      body: p.againBody(count(data!.run!.tokens)),
      confirm: p.againConfirm,
    });
    if (sure) start(true);
  };

  return (
    <>
      {!titled && <PageHead title={t.value.nav.prep} />}
      <ErrorNotice error={error ?? status.error} retry={error ? undefined : status.reload} />
      {!data && status.loading && <Skeleton />}
      {data && (
        <div class={data.run ? 'prep' : undefined}>
          <div class="prep-main">
            {!data.run ? (
              <First site={site} status={data} busy={busy} onStart={() => start(false)} />
            ) : underWay(data.run) ? (
              <Working site={site} status={data} run={data.run} busy={busy} onStop={stop} />
            ) : (
              <Outcome site={site} status={data} run={data.run} busy={busy} onStart={() => start(false)} />
            )}
            <div class="prep-needs" ref={needs}>
              <PrepNeeds
                site={site}
                status={data}
                opened={opened}
                onOpen={setOpened}
                onChange={status.reload}
              />
            </div>
            {data.coverage.total > 0 && (
              <PrepAnswers
                site={site}
                status={data}
                onChange={status.reload}
                onDecide={(item) => {
                  setOpened({ id: item.id, focus: true });
                  needs.current!.scrollIntoView({ block: 'start' });
                }}
              />
            )}
          </div>
          {data.run && (
            <aside class="prep-side">
              {map.data && <KnowledgeMap site={site} map={map.data} aside />}
              {data.sources.length > 0 && <Sources site={site} sources={data.sources} onDecided={replace} />}
              {!underWay(data.run) && (
                <About
                  site={site}
                  status={data}
                  run={data.run}
                  busy={busy}
                  onStart={() => start(false)}
                  onAgain={again}
                />
              )}
            </aside>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- the four states of the headline

function First(props: { site: AdminSite; status: PrepStatus; busy: boolean; onStart: () => void }) {
  const { site, status, busy, onStart } = props;
  const p = t.value.prep;
  const { documents } = site.stats;
  return (
    <section class="prep-first">
      <span class="prep-mark">
        <Icon name="prep" size={30} />
      </span>
      <h2>{p.firstTitle}</h2>
      <p>{p.firstBody}</p>
      {status.blocked ? (
        <Blocked site={site} reason={status.blocked} />
      ) : (
        <>
          <Button tone="primary" busy={busy} onClick={onStart}>
            {p.start}
          </Button>
          <small>
            {documents ? p.firstNote(count(documents), status.model) : p.firstNoteEmpty(status.model)}
          </small>
        </>
      )}
    </section>
  );
}

/** What is missing, and the way there for those who may change it. */
function Blocked({
  site,
  reason,
  aside,
}: {
  site: AdminSite;
  reason: NonNullable<PrepStatus['blocked']>;
  aside?: boolean;
}) {
  const p = t.value.prep;
  const href = {
    no_model: '#/model',
    no_documents: sitePath(site.id, 'knowledge'),
    no_tokens: sitePath(site.id, 'settings', 'limits'),
  }[reason];
  const allowed = reason === 'no_documents' || can('manage');
  return (
    <div class="prep-blocked">
      <p>
        {p.blocked[reason]}
        {!allowed && ` ${p.askOwner}`}
      </p>
      {allowed && (
        <LinkButton tone={aside ? 'secondary' : 'primary'} small={aside} href={href}>
          {p.blockedAction[reason]}
        </LinkButton>
      )}
    </div>
  );
}

function Headline({ children, body }: { children: ComponentChildren; body: ComponentChildren }) {
  return (
    <div class="prep-headline">
      <h1>{children}</h1>
      <p>{body}</p>
    </div>
  );
}

function doing(run: PrepRun): string {
  const p = t.value.prep;
  const { documents, questions } = run;
  switch (run.stage) {
    case 'collecting':
      return documents.done ? p.collectingCount(count(documents.done)) : p.collecting;
    case 'reading':
      return documents.total ? p.reading(count(current(documents)), count(documents.total)) : p.collecting;
    case 'answering':
      return p.answering(count(current(questions)), count(questions.total));
    default:
      return p.sorting;
  }
}

function Working(props: {
  site: AdminSite;
  status: PrepStatus;
  run: PrepRun;
  busy: boolean;
  onStop: () => void;
}) {
  const { site, status, run, busy, onStop } = props;
  const p = t.value.prep;
  const paused = run.status === 'paused';
  const shares = progress(run);
  const written = run.published ? p.pausedBody(count(run.published)) : p.pausedBodyNone;
  return (
    <section class="prep-hero">
      <div class="prep-top">
        <Headline body={paused ? written : p.mayLeave}>{paused ? p.paused : doing(run)}</Headline>
        <div class="row">
          {paused && can('manage') && (
            <LinkButton href={sitePath(site.id, 'settings', 'limits')}>{p.raise}</LinkButton>
          )}
          <Button tone="ghost" icon="stop" busy={busy} onClick={onStop}>
            {p.stop}
          </Button>
        </div>
      </div>
      <ol class={paused ? 'prep-steps is-paused' : 'prep-steps'} aria-label={p.progress}>
        {shares.map((share, i) => (
          <li key={p.steps[i]} class={share === 0 ? undefined : 'is-on'}>
            <div
              class={share === null ? 'progress is-open' : 'progress'}
              role="progressbar"
              aria-label={p.steps[i]}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={share === null ? undefined : Math.round(share * 100)}
            >
              <span style={{ transform: `scaleX(${share ?? 1})` }} />
            </div>
            <span>
              {p.steps[i]}
              {share === 1 && <Icon name="check" size={13} />}
            </span>
          </li>
        ))}
      </ol>
      {run.published > 0 ? (
        <Written site={site} published={run.published} answered={status.coverage.answered} />
      ) : (
        !paused && <Expected />
      )}
    </section>
  );
}

/** Holds the place of the first answers. */
function Expected() {
  return (
    <div class="written is-empty">
      <h3>{t.value.prep.expected}</h3>
      <ul aria-hidden="true">
        <li />
        <li />
        <li />
      </ul>
    </div>
  );
}

/** The newest answers, so that the owner sees the work and not only a number. */
function Written({ site, published, answered }: { site: AdminSite; published: number; answered: number }) {
  const latest = useLoad(
    async (signal) => {
      // The list starts with the most important ones, which are also written first. So the new ones are near its end.
      const query = { status: 'answered', limit: 100, offset: Math.max(0, answered - 100) } as const;
      const { items } = await api.prepItems(site.id, query, signal);
      return items.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
    },
    [published],
  );
  const p = t.value.prep;
  if (!latest.data?.length) return null;
  return (
    <div class="written">
      <h3>{p.written(count(published))}</h3>
      <ul>
        {latest.data.map((item) => (
          <li key={item.id}>
            <Icon name="check" size={14} />
            <strong>{item.question}</strong>
            <span>{plainAnswer(item.options[0]?.answer ?? '')}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Outcome(props: {
  site: AdminSite;
  status: PrepStatus;
  run: PrepRun;
  busy: boolean;
  onStart: () => void;
}) {
  const { site, status, run, busy, onStart } = props;
  const p = t.value.prep;
  const { answered, total } = status.coverage;
  const unfinished = isUnfinished(run);
  return (
    <section class="prep-hero">
      {unfinished && (
        <Notice
          tone={run.status === 'failed' ? 'warn' : 'info'}
          action={
            !status.blocked && (
              <Button small busy={busy} onClick={onStart}>
                {run.status === 'failed' ? t.value.common.retry : p.resume}
              </Button>
            )
          }
        >
          {run.status === 'cancelled' ? (
            p.cancelled
          ) : run.error ? (
            <WhyFailed error={run.error} />
          ) : (
            p.failedPlain
          )}
        </Notice>
      )}
      {total > 0 ? (
        <>
          <Headline body={p.checked}>
            {p.asked(count(total))}
            <em>{answered < total ? p.answered(count(answered)) : p.allAnswered}</em>
          </Headline>
          <PrepFlow
            // The last run may have read a single page that had changed.
            documents={count(Math.max(0, site.stats.documents - status.unread))}
            total={count(total)}
            answered={count(answered)}
            needs={status.needsYou > 0 ? count(status.needsYou) : null}
          />
          <div
            class="progress"
            role="progressbar"
            aria-label={p.answered(count(answered))}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={answered}
          >
            <span style={{ transform: `scaleX(${answered / total})` }} />
          </div>
        </>
      ) : (
        !unfinished && (
          <div class="prep-top">
            <Headline body={p.nothingFoundBody}>{p.nothingFound}</Headline>
            <LinkButton href={sitePath(site.id, 'knowledge')}>{p.addContent}</LinkButton>
          </div>
        )
      )}
    </section>
  );
}

// ---------------------------------------------------------------- beside it

function Sources({
  site,
  sources,
  onDecided,
}: {
  site: AdminSite;
  sources: PrepSource[];
  onDecided: (status: PrepStatus) => void;
}) {
  const p = t.value.prep;
  return (
    <section class="prep-sources">
      <h2>{p.sources}</h2>
      <ul>
        {sources.map((source) => (
          <Source key={source.origin} site={site} source={source} onDecided={onDecided} />
        ))}
      </ul>
    </section>
  );
}

function Source({
  site,
  source,
  onDecided,
}: {
  site: AdminSite;
  source: PrepSource;
  onDecided: (status: PrepStatus) => void;
}) {
  const { busy, error, run } = useAction();
  const p = t.value.prep;
  const host = hostOf(source.origin);
  const decide = (accept: boolean) =>
    run(async () => {
      onDecided(await api.decidePrepSource(site.id, { origin: source.origin, accept }));
      toast(accept ? p.accepted(host) : p.dismissed(host));
      refreshSites().catch(() => {});
    });
  return (
    <li>
      <strong>
        <OutLink url={source.origin}>{host}</OutLink>
      </strong>
      <p>{source.reason}</p>
      <ul class="prep-examples" aria-label={p.sourceLinks(count(source.links))}>
        {source.examples.slice(0, 3).map((example) => (
          <li key={example.url}>
            <OutLink url={example.url}>{example.text || example.url}</OutLink>
          </li>
        ))}
      </ul>
      <ErrorNotice error={error} />
      <div class="row">
        <Button small busy={busy} onClick={() => decide(true)}>
          {p.accept}
        </Button>
        <Button small tone="ghost" disabled={busy} onClick={() => decide(false)}>
          {p.dismiss}
        </Button>
      </div>
    </li>
  );
}

/** When and with what it ran, and how it goes on. */
function About({
  site,
  status,
  run,
  busy,
  onStart,
  onAgain,
}: {
  site: AdminSite;
  status: PrepStatus;
  run: PrepRun;
  busy: boolean;
  onStart: () => void;
  onAgain: () => void;
}) {
  const p = t.value.prep;
  const { autoPrep } = site.settings.behavior;
  const auto = useAction();
  const setAuto = (on: boolean) => {
    const show = (value: boolean) =>
      putSite({
        ...site,
        settings: { ...site.settings, behavior: { ...site.settings.behavior, autoPrep: value } },
      });
    show(on);
    auto.run(async () => {
      try {
        putSite(await api.updateSite(site.id, { settings: { behavior: { autoPrep: on } } }));
      } catch (error) {
        show(!on);
        throw error;
      }
    });
  };
  const waiting = status.unread > 0 && !status.blocked;
  return (
    <section class="prep-about">
      <h2>{p.about}</h2>
      <p>
        {p.lastRun(formatRelative(run.finishedAt ?? run.startedAt, lang.value), count(run.documents.done))}
        {run.withdrawn > 0 && ` ${p.withdrawn(count(run.withdrawn))}`}
      </p>
      <p>{p.cost(status.model, count(run.tokens))}</p>
      <SwitchField label={p.auto} hint={p.autoHint} checked={autoPrep} onChange={setAuto} />
      <ErrorNotice error={auto.error} />
      {status.unread > 0 && (
        <p class="prep-unread">
          {autoPrep && waiting ? p.unreadSoon(count(status.unread)) : p.unread(count(status.unread))}{' '}
          {waiting && (
            <button type="button" class="link" disabled={busy} onClick={onStart}>
              {p.now}
            </button>
          )}
        </p>
      )}
      {status.blocked ? (
        <Blocked site={site} reason={status.blocked} aside />
      ) : (
        <Button small icon="refresh" busy={busy} onClick={onAgain}>
          {p.again}
        </Button>
      )}
    </section>
  );
}
