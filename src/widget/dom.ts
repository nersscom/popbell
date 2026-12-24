type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | EventListener | undefined>;

/** Wraps a callback so that a bug in the widget never becomes an error of the host page. */
export function safe<A extends unknown[]>(fn: (...args: A) => unknown): (...args: A) => void {
  return (...args) => {
    try {
      const result = fn(...args);
      if (result instanceof Promise) result.catch(report);
    } catch (err) {
      report(err);
    }
  };
}

function report(err: unknown): void {
  console.warn('[Popbell]', err);
}

/** Creates an element. `on…` props are listeners, `true` sets an empty attribute, false and undefined are skipped. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') el.addEventListener(name.slice(2), safe(value));
    else if (value !== undefined && value !== false)
      el.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

/** An icon button. The label is both its accessible name and its tooltip. */
export function iconButton(
  name: IconName,
  label: string,
  onclick: EventListener,
  cls = '',
): HTMLButtonElement {
  const button = textButton(`ib ${cls}`, onclick, icon(name));
  setLabel(button, label);
  return button;
}

/** For a button without visible text. */
export function setLabel(button: HTMLElement, label: string): void {
  button.title = label;
  button.setAttribute('aria-label', label);
}

/** A button with visible text. */
export function textButton(cls: string, onclick: EventListener, ...children: Child[]): HTMLButtonElement {
  return h('button', { class: cls, type: 'button', onclick }, ...children);
}

export function listen<E extends Event>(
  target: EventTarget | null | undefined,
  types: string,
  fn: (event: E) => unknown,
  options?: AddEventListenerOptions,
): void {
  for (const type of types.split(' ')) target?.addEventListener(type, safe(fn) as EventListener, options);
}

const SVG = 'http://www.w3.org/2000/svg';

/** 24×24 line icons, drawn for this widget. */
const ICONS = {
  ask: 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H12l-4.5 4v-4h-1A2.5 2.5 0 0 1 4 13.5zM8.2 8.4h7.6M8.2 11.7h4.6',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  send: 'M12 19V5.5M6 11.2l6-6 6 6',
  small: 'M19.5 10H14V4.5M14 10l6-6M4.5 14H10v5.5M10 14l-6 6',
  wide: 'M14 4.5h5.5V10M19.5 4.5L14 10M10 19.5H4.5V14M4.5 19.5L10 14',
  side: 'M3.5 5h17v14h-17zM14.5 5v14',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  copy: 'M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  up: 'M7 11v9H4V11h3zM7 11l4-7.5c1.4 0 2.5 1.1 2.5 2.5V9.5h4.7a2 2 0 0 1 2 2.3l-1 6.5a2 2 0 0 1-2 1.7H7',
  page: 'M6 3.5h8l4 4v13H6zM14 3.5v4h4M9 12h6M9 15.5h4',
  quote: 'M5 5v14M9.5 8H19M9.5 12H19M9.5 16h5.5',
  right: 'M5 12h13.5M13 6.5l5.5 5.5-5.5 5.5',
  down: 'M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5',
  fold: 'M6.5 9.5l5.5 5.5 5.5-5.5',
  back: 'M14.5 6l-6 6 6 6',
  stop: 'M8 8h8v8H8z',
  mail: 'M3.5 6h17v12h-17zM4 6.5l8 6.5 8-6.5',
  person: 'M8.2 8a3.8 3.8 0 1 0 7.6 0 3.8 3.8 0 1 0-7.6 0M4.5 19.5c1.5-6 13.5-6 15 0',
  plus: 'M12 5.5v13M5.5 12h13',
  globe: 'M3.5 12a8.5 8.5 0 1 0 17 0 8.5 8.5 0 1 0-17 0h17M12 3.5a4 8.5 0 1 0 0 17 4 8.5 0 1 0 0-17',
};
export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `i-${name}`);
  svg.append(line(ICONS[name]));
  return svg;
}

function line(d: string): SVGElement {
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  return path;
}

/** The mark of the assistant: a note with one line highlighted, which is what it does on the page. */
export function mark(): SVGElement {
  const svg = icon('ask');
  const highlighted = line('M8.2 11.7h4.6');
  highlighted.setAttribute('class', 'hl');
  svg.append(highlighted);
  return svg;
}

/** Three dots that move as long as something is going on. What it is stands next to them. */
export const dots = (cls = '') =>
  h('span', { class: `dots ${cls}`, 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** False on touch screens, where there is no hover and focusing a field opens the keyboard. */
export const canHover = () => matchMedia('(hover: hover)').matches;

/**
 * Fades an element in from `transform`, or back out. Web Animations instead of CSS keyframes: moving the widget
 * to a new <body> must not replay them.
 */
export function fade(el: Element, transform = 'none', duration = 200, out = false): Animation | null {
  if (reducedMotion() || !el.animate) return null;
  return el.animate(
    [
      { opacity: 0, transform },
      { opacity: 1, transform: 'none' },
    ],
    { duration, easing: 'cubic-bezier(.2,.8,.2,1)', direction: out ? 'reverse' : 'normal' },
  );
}

export interface Sheet {
  /** Replaces all rules. */
  set(text: string): void;
  /** Puts it back where the page has dropped it. */
  keep(): void;
  remove(): void;
}

/** Constructed sheets are exempt from the host's style-src policy; the element is for older browsers. */
export function createSheet(root: ShadowRoot | Document): Sheet {
  let sheet: CSSStyleSheet | null = null;
  const style = document.createElement('style');
  let current = '';
  try {
    sheet = new CSSStyleSheet();
  } catch {
    // Set on the chat page, whose policy asks for it.
    style.nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? '';
  }
  const keep = () => {
    if (!sheet) {
      if (!style.isConnected) (root instanceof Document ? root.head : root).append(style);
    } else if (!root.adoptedStyleSheets.includes(sheet))
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  };
  return {
    keep,
    set(text) {
      // Each change costs the browser a look at every element.
      if (text === current) return;
      current = text;
      if (sheet) sheet.replaceSync(text);
      else style.textContent = text;
      keep();
    },
    remove() {
      if (sheet) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
      style.remove();
      current = '';
    },
  };
}

export const addStyles = (root: ShadowRoot | Document, text: string) => createSheet(root).set(text);
