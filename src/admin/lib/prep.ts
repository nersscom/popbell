import { useEffect } from 'preact/hooks';
import type { PrepRun, PrepStatus } from '../../shared/api.ts';
import { api } from './api.ts';
import { type Loaded, useLoad } from './hooks.ts';

const WHILE_RUNNING = 1500;
const OTHERWISE = 20_000;

/** The state of preparing, kept fresh while the page is visible. */
export function usePrep(siteId: string): Loaded<PrepStatus> {
  const status = useLoad((signal) => api.prep(siteId, signal), [siteId]);
  const running = status.data?.run?.status === 'running';
  // Every answer or error schedules the next request. A hidden page asks again once it is shown.
  useEffect(() => {
    if (status.loading) return;
    const next = () => {
      if (!document.hidden) status.reload();
    };
    const timer = setTimeout(next, running && !status.error ? WHILE_RUNNING : OTHERWISE);
    document.addEventListener('visibilitychange', next);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', next);
    };
  }, [running, status.loading, status.data, status.error]);
  return status;
}

export const underWay = (run: PrepRun | null): boolean =>
  run?.status === 'running' || run?.status === 'paused';

/** How far reading, sorting and answering are, each 0..1. Null: under way, but there is nothing to count. */
export function progress(run: PrepRun): (number | null)[] {
  const share = ({ done, total }: { done: number; total: number }) => (total ? Math.min(1, done / total) : 0);
  switch (run.stage) {
    case 'collecting':
      return [null, 0, 0];
    case 'reading':
      return [share(run.documents), 0, 0];
    case 'sorting':
      return [1, null, 0];
    case 'answering':
      return [1, 1, share(run.questions)];
    case 'finished':
      return [1, 1, 1];
  }
}

/** The one being worked on: "12 of 38" while 11 are done. */
export const current = ({ done, total }: { done: number; total: number }): number =>
  Math.min(done + 1, total);
