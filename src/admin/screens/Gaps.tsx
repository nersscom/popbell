import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminGap, AdminSite } from '../../shared/api.ts';
import { describeError, pageName, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { extension } from '../lib/extension.ts';
import { formatNumber, formatRelative } from '../lib/format.ts';
import { useAction, useDirty, useLoad } from '../lib/hooks.ts';
import { confirmDiscard } from '../lib/leave.ts';
import { bumpStat, hasUnsavedChanges, lang, refreshSites, toast } from '../lib/store.ts';
import { Button, Empty, ErrorNotice, OutLink, PageHead, Segmented, Skeleton } from '../ui/basics.tsx';
import { AutoArea } from '../ui/fields.tsx';

type Status = AdminGap['status'];

/** gaps · gaps/<id> opens that question for writing. */
export function Gaps({ site, rest }: { site: AdminSite; rest: string[] }) {
  const [status, setStatus] = useState<Status>('open');
  const gaps = useLoad((signal) => api.gaps(site.id, status, signal), [status]);
  const g = t.value.gaps;
  // Only open questions are linked to.
  useEffect(() => {
    if (rest[0]) setStatus('open');
  }, [rest]);

  const leave = (gap: AdminGap) => gaps.set((list) => list.filter((item) => item.id !== gap.id));

  const move = async (gap: AdminGap, to: Status) => {
    try {
      await api.setGapStatus(gap.id, to);
      leave(gap);
      bumpStat(site.id, 'openGaps', to === 'open' ? 1 : gap.status === 'open' ? -1 : 0);
      if (to === 'ignored') {
        toast(g.ignoredDone, 'ok', {
          label: g.undo,
          run: () =>
            api.setGapStatus(gap.id, 'open').then(
              () => {
                bumpStat(site.id, 'openGaps', 1);
                gaps.reload();
              },
              (error) => toast(describeError(error), 'error'),
            ),
        });
      }
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };

  return (
    <>
      <PageHead title={t.value.nav.gaps} intro={g.intro}>
        <Segmented
          label={t.value.conversations.filter}
          value={status}
          onChange={async (next) => {
            if (!hasUnsavedChanges() || (await confirmDiscard())) setStatus(next);
          }}
          options={[
            { value: 'open', label: g.open, count: site.stats.openGaps },
            { value: 'resolved', label: g.resolved },
            { value: 'ignored', label: g.ignored },
          ]}
        />
      </PageHead>
      <ErrorNotice error={gaps.error} retry={gaps.reload} />
      {!gaps.data && gaps.loading && <Skeleton />}
      {gaps.data?.length === 0 &&
        (status === 'open' ? (
          <Empty icon="check" title={g.empty}>
            {g.emptyBody}
          </Empty>
        ) : (
          <p class="no-match">{status === 'resolved' ? g.emptyResolved : g.emptyIgnored}</p>
        ))}
      {gaps.data && gaps.data.length > 0 && (
        <ul class={gaps.loading ? 'gaps refetching' : 'gaps'}>
          {gaps.data.map((gap) => (
            <GapRow
              key={gap.id}
              site={site}
              gap={gap}
              most={Math.max(...gaps.data!.map((item) => item.count))}
              wanted={rest[0] === gap.id ? rest : null}
              onMove={(to) => move(gap, to)}
              onAnswered={() => {
                leave(gap);
                toast(g.savedAs);
                refreshSites().catch(() => {});
              }}
            />
          ))}
        </ul>
      )}
    </>
  );
}

function GapRow({
  site,
  gap,
  most,
  wanted,
  onMove,
  onAnswered,
}: {
  site: AdminSite;
  gap: AdminGap;
  /** How often the question asked most was asked: the length of the longest bar. */
  most: number;
  /** The address asks for this question. Another object each time, even if it is the same address again. */
  wanted: object | null;
  onMove: (to: Status) => void;
  onAnswered: () => void;
}) {
  const [writing, setWriting] = useState(false);
  const [answer, setAnswer] = useState('');
  const { busy, error, run } = useAction();
  const row = useRef<HTMLLIElement>(null);
  const g = t.value.gaps;
  const { gap: More } = extension.value;
  useDirty(answer.trim() !== '');
  useEffect(() => {
    if (!wanted) return;
    setWriting(true);
    row.current!.scrollIntoView({ block: 'center' });
  }, [wanted]);

  const save = () =>
    run(async () => {
      await api.answerGap(gap.id, answer.trim());
      onAnswered();
    });

  return (
    <li ref={row} class="gap">
      <div class="gap-head">
        <span class="gap-count" aria-hidden="true">
          <b>{t.value.overview.times(formatNumber(gap.count, lang.value))}</b>
          <i style={{ width: `${(gap.count / most) * 100}%` }} />
        </span>
        <div>
          <strong>{gap.question}</strong>
          <p class="muted">
            <span class="sr">
              {g.asked(formatNumber(gap.count, lang.value))}
              {' · '}
            </span>
            {g.lastAsked(formatRelative(gap.lastAt, lang.value))}
            {gap.pageUrl && (
              <>
                {' · '}
                <OutLink url={gap.pageUrl}>{g.on(pageName(gap.pageUrl))}</OutLink>
              </>
            )}
          </p>
          {More && <More site={site} gap={gap} />}
        </div>
        {!writing && (
          <div class="row">
            {gap.status !== 'resolved' && (
              <Button small icon="pencil" onClick={() => setWriting(true)}>
                {g.write}
              </Button>
            )}
            {gap.status === 'open' ? (
              <Button small tone="ghost" onClick={() => onMove('ignored')}>
                {g.ignore}
              </Button>
            ) : (
              <Button small tone="ghost" onClick={() => onMove('open')}>
                {g.reopen}
              </Button>
            )}
          </div>
        )}
      </div>
      {writing && (
        <form
          class="gap-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (answer.trim()) save();
          }}
        >
          <AutoArea
            focus
            rows={3}
            aria-label={`${g.write}: ${gap.question}`}
            placeholder={g.placeholder}
            value={answer}
            onInput={setAnswer}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && answer.trim()) save();
              if (e.key === 'Escape' && !answer.trim()) setWriting(false);
            }}
          />
          <ErrorNotice error={error} />
          <div class="row">
            <Button type="submit" tone="primary" small busy={busy} disabled={!answer.trim()}>
              {g.save}
            </Button>
            <Button
              small
              tone="ghost"
              onClick={async () => {
                if (answer.trim() && !(await confirmDiscard())) return;
                setAnswer('');
                setWriting(false);
              }}
            >
              {t.value.common.cancel}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}
