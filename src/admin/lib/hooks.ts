import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { markDirty, type Question } from './store.ts';

export interface Loaded<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
  set: (update: T | ((current: T) => T)) => void;
}

/** Keeps the previous data on screen while a new request runs, and drops answers that arrive too late. */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: unknown; loading: boolean }>({ loading: true });
  const [round, setRound] = useState(0);
  // The caller lists what `load` depends on
  useEffect(() => {
    const control = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    load(control.signal).then(
      (data) => !control.signal.aborted && setState({ data, loading: false }),
      (error) => !control.signal.aborted && setState((s) => ({ data: s.data, error, loading: false })),
    );
    return () => control.abort();
  }, [...deps, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const set = useCallback((update: T | ((current: T) => T)) => {
    setState((s) => {
      if (typeof update !== 'function') return { ...s, data: update };
      return s.data === undefined ? s : { ...s, data: (update as (current: T) => T)(s.data) };
    });
  }, []);
  return { data: state.data, error: state.error, loading: state.loading, reload, set };
}

/** Registers unsaved work, so that leaving the page asks first: `question`, or whether to discard what was typed. */
export function useDirty(dirty: boolean, question?: () => Question): void {
  const key = useRef<symbol>(Symbol());
  // Before the page is painted: nobody may leave between seeing something and its being guarded.
  useLayoutEffect(() => {
    markDirty(key.current, dirty, question);
    return () => markDirty(key.current, false);
  }, [dirty]);
}

export interface Form<T> {
  value: T;
  patch: (change: Partial<T>) => void;
  dirty: boolean;
  reset: () => void;
  /** Makes the given value the saved state. */
  commit: (saved: T) => void;
}

export function useForm<T extends object>(initial: T): Form<T> {
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const dirty = value !== saved && JSON.stringify(value) !== JSON.stringify(saved);
  useDirty(dirty);
  return {
    value,
    patch: (change) => setValue((v) => ({ ...v, ...change })),
    dirty,
    reset: () => setValue(saved),
    commit: (next) => {
      setSaved(next);
      // What was typed while the request was under way stays, as an unsaved change.
      setValue((now) => (now === value ? next : now));
    },
  };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The time, again and again: for "waiting for 2 minutes". */
export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** Whether this window is the one the person works in. */
export function useFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const update = () => setFocused(document.hasFocus());
    addEventListener('focus', update);
    addEventListener('blur', update);
    return () => {
      removeEventListener('focus', update);
      removeEventListener('blur', update);
    };
  }, []);
  return focused;
}

/** Runs one action at a time and exposes its progress and error. */
export function useAction(): {
  busy: boolean;
  error: unknown;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  clear: () => void;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const running = useRef(false);
  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  const clear = useCallback(() => setError(null), []);
  return { busy, error, run, clear };
}
