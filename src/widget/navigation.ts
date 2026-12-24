import { listen, safe } from './dom.ts';
import { cleanUrl } from './page.ts';

const SETTLE_MS = 350;

/** Calls back after client-side navigation, once the new page had time to render its title and content. */
export function onNavigate(callback: () => void): void {
  let current = cleanUrl(location.href);
  let timer = 0;
  const check = safe(() => {
    clearTimeout(timer);
    timer = window.setTimeout(
      safe(() => {
        const next = cleanUrl(location.href);
        if (next === current) return;
        current = next;
        callback();
      }),
      SETTLE_MS,
    );
  });
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name];
    history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
      const result = original.apply(this, args);
      check();
      return result;
    };
  }
  listen(window, 'popstate hashchange', check);
}
