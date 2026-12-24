import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite, PrepItem, PrepStatus } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { usePages } from '../lib/pages.ts';
import { underWay } from '../lib/prep.ts';
import { toast, tryOpen } from '../lib/store.ts';
import { Button, ErrorNotice, Skeleton } from '../ui/basics.tsx';
import { Icon } from '../ui/Icon.tsx';
import { More } from '../ui/More.tsx';
import { PrepItemRow } from './PrepItem.tsx';

/** Which question is open. `focus` is set when the keyboard should follow. */
export interface Opened {
  id: string | null;
  focus: boolean;
}

/** Everything that waits for the owner, one question open at a time. */
export function PrepNeeds({
  site,
  status,
  opened,
  onOpen,
  onChange,
}: {
  site: AdminSite;
  status: PrepStatus;
  /** Null: nobody has chosen yet, so the first one is open. */
  opened: Opened | null;
  onOpen: (opened: Opened | null) => void;
  /** Something was settled, ignored or brought back. */
  onChange: () => void;
}) {
  const list = usePages(
    (offset, limit, signal) => api.prepItems(site.id, { status: 'open', offset, limit }, signal),
    [],
  );
  /** Rows on their way out. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [settled, setSettled] = useState(false);
  const [said, setSaid] = useState('');
  const p = t.value.prep;
  const items = list.items ?? [];
  const waiting = items.filter((item) => !leaving.has(item.id));
  const count = Math.max(0, list.total - leaving.size);
  /** While a run goes on, new questions come in above. The one that is open must not change under somebody's hands. */
  const first = useRef<string | null>(null);
  if (!waiting.some((item) => item.id === first.current)) first.current = waiting[0]?.id ?? null;
  const openId = opened ? opened.id : first.current;

  // New ones may come in at any time. The delay lets a row that was just settled leave first.
  const stale = list.items !== undefined && (status.needsYou !== list.total || (!items.length && count > 0));
  useEffect(() => {
    if (!stale) return;
    const timer = setTimeout(list.reload, 1000);
    return () => clearTimeout(timer);
  }, [stale, status.needsYou]);

  // The one that was chosen may be further down the list.
  const isMissing = Boolean(opened?.id) && items.every((item) => item.id !== opened!.id);
  useEffect(() => {
    if (isMissing && !list.loading && !list.error) list.more?.();
  }, [isMissing, list.items]);

  const mark = (id: string, on: boolean) =>
    setLeaving((ids) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const leave = (item: PrepItem) => {
    const at = waiting.indexOf(item);
    const next = waiting[at + 1] ?? waiting[at - 1];
    mark(item.id, true);
    onOpen(next ? { id: next.id, focus: true } : null);
  };

  const undoSkip = (item: PrepItem) =>
    api.ignorePrep(item.id, false).then(
      () => {
        onOpen({ id: item.id, focus: false });
        list.reload();
        onChange();
      },
      (error) => toast(describeError(error), 'error'),
    );

  return (
    <>
      <p class="sr" role="status">
        {said}
      </p>
      {items.length > 0 && (
        <section class="needs">
          <header class="needs-head">
            <h2>{p.needsYou}</h2>
            {count > 0 && <span class="count">{count}</span>}
            <p>{status.run?.status === 'running' ? p.needsYouRunning : p.lineHint}</p>
          </header>
          <ul class="asks">
            {items.map((item) => (
              <PrepItemRow
                key={item.id}
                item={item}
                site={site}
                active={item.id === openId}
                focus={opened?.focus ? opened : null}
                onToggle={() => onOpen({ id: item.id === openId ? null : item.id, focus: true })}
                onLeave={() => leave(item)}
                onStay={() => {
                  mark(item.id, false);
                  setSaid(p.notSaved(item.question));
                }}
                onSettled={() => {
                  setSettled(true);
                  setSaid(p.publishedItem(item.question));
                  onChange();
                }}
                onIgnored={() => {
                  toast(p.skipped, 'ok', { label: p.undo, run: () => undoSkip(item) });
                  onChange();
                }}
                onGone={() => {
                  list.drop((other) => other.id === item.id);
                  mark(item.id, false);
                }}
              />
            ))}
          </ul>
        </section>
      )}
      <More list={list} />
      <ErrorNotice error={list.error} retry={list.reload} />
      {!list.items && !list.error && status.needsYou > 0 && <Skeleton rows={3} />}
      {list.items && !items.length && !count && !underWay(status.run) && status.coverage.total > 0 && (
        <Cleared justNow={settled} />
      )}
    </>
  );
}

/** Nothing left to decide. The next thing worth doing is to see the result. */
function Cleared({ justNow }: { justNow: boolean }) {
  const box = useRef<HTMLElement>(null);
  const p = t.value.prep;
  // The question that had the focus is gone.
  useEffect(() => {
    if (justNow) box.current!.querySelector('button')!.focus({ preventScroll: true });
  }, []);
  return (
    <section ref={box} class={justNow ? 'cleared is-new' : 'cleared'}>
      <span class="cleared-mark">
        <Icon name="check" size={20} />
      </span>
      <div>
        <h2>{justNow ? p.cleared : p.nothingOpen}</h2>
        <p>{p.clearedBody}</p>
      </div>
      <Button icon="chat" onClick={() => (tryOpen.value = true)}>
        {p.tryIt}
      </Button>
    </section>
  );
}
