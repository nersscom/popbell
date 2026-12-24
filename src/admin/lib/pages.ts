import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Page } from '../../shared/api.ts';

const SIZE = 30;
/** The server sends no more at once. */
const MOST = 200;

type Load<T> = (offset: number, limit: number, signal: AbortSignal) => Promise<Page<T>>;

export interface Paged<T> {
  items: T[] | undefined;
  total: number;
  error: unknown;
  loading: boolean;
  more: (() => void) | null;
  reload: () => void;
  drop: (matches: (item: T) => boolean) => void;
  update: (matches: (item: T) => boolean, change: Partial<T>) => void;
}

async function inSteps<T>(
  load: Load<T>,
  offset: number,
  limit: number,
  signal: AbortSignal,
): Promise<Page<T>> {
  const items: T[] = [];
  for (;;) {
    const page = await load(offset + items.length, Math.min(MOST, limit - items.length), signal);
    items.push(...page.items);
    if (!page.items.length || items.length >= limit || offset + items.length >= page.total) {
      return { items, total: page.total };
    }
  }
}

/** A list that grows on request. A new query starts over but keeps the old rows until the answer is in. */
export function usePages<T extends { id: string }>(load: Load<T>, deps: unknown[]): Paged<T> {
  const [state, setState] = useState<{ items?: T[]; total: number; error?: unknown; loading: boolean }>({
    total: 0,
    loading: true,
  });
  const control = useRef<AbortController | null>(null);
  const latest = useRef(load);
  latest.current = load;

  const fetchFrom = useCallback((offset: number, limit = SIZE) => {
    control.current?.abort();
    const current = new AbortController();
    control.current = current;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    inSteps(latest.current, offset, limit, current.signal).then(
      (page) => {
        if (current.signal.aborted) return;
        setState((s) => {
          // Rows may shift between two requests; the same one must not show twice.
          const rows = new Map((offset ? (s.items ?? []) : []).map((item) => [item.id, item]));
          for (const item of page.items) if (!rows.has(item.id)) rows.set(item.id, item);
          return { items: [...rows.values()], total: page.total, loading: false };
        });
      },
      (error) => !current.signal.aborted && setState((s) => ({ ...s, error, loading: false })),
    );
  }, []);

  // The caller lists what `load` depends on
  useEffect(() => {
    fetchFrom(0);
    return () => control.current?.abort();
  }, deps);

  const count = state.items?.length ?? 0;
  return {
    items: state.items,
    total: state.total,
    error: state.error,
    loading: state.loading,
    more: count < state.total ? () => fetchFrom(count) : null,
    reload: () => fetchFrom(0, Math.max(SIZE, count)),
    drop: (matches) =>
      setState((s) => {
        const items = (s.items ?? []).filter((item) => !matches(item));
        return { ...s, items, total: s.total - ((s.items?.length ?? 0) - items.length) };
      }),
    update: (matches, change) =>
      setState((s) => ({
        ...s,
        items: s.items?.map((item) => (matches(item) ? { ...item, ...change } : item)),
      })),
  };
}
