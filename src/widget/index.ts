/** Entry of popbell.js. Everything is wrapped: whatever goes wrong here, the host page must not notice. */
import { createWidget, type EventName, type Options, type Widget } from './app.ts';
import { safe } from './dom.ts';
import { readScreen } from './screen.ts';

type Method = 'open' | 'close' | 'toggle' | 'ask' | 'talkToHuman' | 'on' | 'setContext' | 'identify';
type Call = [Method, ...unknown[]];

interface Api extends Widget {
  /** `(window.Popbell ||= []).push(['ask', '…'])` works before and after the script has loaded. */
  push(...calls: Call[]): void;
}

declare global {
  interface Window {
    Popbell?: Api | Call[];
  }
}

function readOptions(): Options | null {
  // currentScript is null in modules and some tag managers.
  const script =
    (document.currentScript as HTMLScriptElement | null) ??
    document.querySelector<HTMLScriptElement>('script[src*="/popbell.js"]');
  if (!script?.src) return null;
  const { site = '', lang, domain, hidden, sidebar, page } = script.dataset;
  const options: Options = {
    origin: new URL(script.src).origin,
    site,
    hidden: hidden !== undefined && hidden !== 'false',
    sidebar: sidebar !== 'off' && sidebar !== 'false',
  };
  if (page !== undefined) {
    options.hidden = true;
    options.sidebar = false;
    options.screen = readScreen();
  }
  if (lang) options.lang = lang;
  if (domain) options.domain = domain;
  return options;
}

function main(): void {
  const queued = window.Popbell;
  // Loaded twice, or run again by Turbo: the first instance keeps working.
  if (queued && !Array.isArray(queued)) return;
  const options = readOptions();
  if (!options) return;

  let widget: Widget | null = null;
  const waiting: ((w: Widget) => void)[] = [];
  const withWidget = (fn: (w: Widget) => void) => {
    if (widget) safe(fn)(widget);
    else waiting.push(fn);
  };
  const api: Api = {
    open: (view) => withWidget((w) => w.open(view)),
    close: () => withWidget((w) => w.close()),
    toggle: () => withWidget((w) => w.toggle()),
    ask: (text) => withWidget((w) => w.ask(String(text))),
    talkToHuman: () => withWidget((w) => w.talkToHuman()),
    setContext: (vars) => withWidget((w) => w.setContext(vars)),
    identify: (jwt) => withWidget((w) => w.identify(jwt)),
    on(name: EventName, handler) {
      let off = () => {};
      withWidget((w) => {
        off = w.on(name, handler);
      });
      return () => off();
    },
    push(...calls) {
      for (const [method, ...args] of calls) {
        const call = api[method] as ((...a: unknown[]) => void) | undefined;
        if (call) call(...args);
      }
    },
  };
  window.Popbell = api;
  if (queued) api.push(...queued);

  const start = safe(() => {
    widget = createWidget(options);
    for (const fn of waiting) safe(fn)(widget);
  });
  // An async script in <head> can run before <body> exists. Do not wait for more than that: a panel that was
  // open on the previous page should be back before the first paint.
  if (document.body) start();
  else {
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      observer.disconnect();
      start();
    });
    observer.observe(document.documentElement, { childList: true });
  }
}

safe(main)();
