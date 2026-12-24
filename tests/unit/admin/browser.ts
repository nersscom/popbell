import { vi } from 'vitest';

/** The few browser globals that the console's modules read while they load. Import this file first. */
/** The history of the tab, with the entry that is on screen. */
const entries: { hash: string; state: unknown }[] = [{ hash: '', state: null }];
let shown = 0;
const listeners: (() => void)[] = [];
const tell = () => {
  for (const listener of listeners) listener();
};
const open = (hash: string) => {
  entries.splice(shown + 1, Infinity, { hash, state: null });
  shown += 1;
};

vi.stubGlobal('navigator', { language: 'zh-CN' });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }));
vi.stubGlobal('scrollTo', () => {});
vi.stubGlobal('addEventListener', (type: string, listener: () => void) => {
  if (type === 'hashchange') listeners.push(listener);
});
vi.stubGlobal('history', {
  get state() {
    return entries[shown]!.state;
  },
  replaceState: (state: unknown, _title: string, url = entries[shown]!.hash) => {
    entries[shown] = { hash: url, state };
  },
  go: (steps: number) => {
    shown += steps;
    tell();
  },
});
vi.stubGlobal('location', {
  get hash() {
    return entries[shown]!.hash;
  },
  set hash(value: string) {
    open(value);
  },
});

/** What the browser does when a link with a hash is clicked. */
export function followLink(hash: string): void {
  open(hash);
  tell();
}
