/**
 * Makes room for the panel beside the page, as the side panel of a browser does.
 *
 * A margin on <html> narrows everything in the normal flow, but not what is laid out against the window: fixed
 * headers, dialogs, elements of 100vw. For those we ask the browser. With a transform on <html>, which is never
 * painted, the narrowed <html> takes the place of the window for a moment, and every element shows where it would be
 * in a window of that width. Each one is then moved there and checked; what does not end up there is left alone.
 *
 * All changes are rules in one style sheet, two attributes and the widths in media queries (see media.ts), so taking
 * them back restores the page exactly.
 */
import { createSheet, listen, safe } from './dom.ts';
import { createMediaShift } from './media.ts';

/** One value for the panel and the page: both follow the window without any script. */
export const DOCK_WIDTH = 'clamp(360px, 28vw, 440px)';
/** At least 640px are left for the page. */
const ROOM = '(min-width: 1000px) and (min-height: 461px)';

const DOCK = 'data-popbell-dock';
const FIT = 'data-popbell-fit';
/** Beats every selector of the page, also those with !important and an id. */
const STRONG = ':not(#popbell-0):not(#popbell-0):not(#popbell-0)';
/** One frame. */
const SCAN_MS = 16;
/** In the long run, scans take a twentieth of the time at most, however busy or large the page is. */
const SHARE = 20;
/** What they may use at once, so that a dialog is in its place before it is seen. */
const CREDIT_MS = 200;
const MAX_WAIT_MS = 1000;
/** Everything a moved element may still animate when the page says "transition: all". */
const CALM =
  'opacity,visibility,transform,translate,scale,rotate,top,bottom,height,max-height,color,background-color,border-color,box-shadow,filter,backdrop-filter';

export interface Dock {
  /** Has to be in the document: measures the window without the scrollbar. */
  readonly el: HTMLElement;
  /** The window is large enough and the page can be narrowed. */
  readonly fits: boolean;
  /** Narrows the page. False when that is not possible. `instant`: the page is only just loading. */
  take(instant: boolean): boolean;
  release(): void;
}

interface Box {
  left: number;
  right: number;
  width: number;
  margin: number;
}

const px = (value: string) => Number.parseFloat(value) || 0;
const near = (a: number, b: number) => Math.abs(a - b) < 1;

/** Where layout puts an element. Unlike getBoundingClientRect, transforms and running slides do not count. */
function boxOf(el: Element): Box {
  const { left, right, width, marginLeft } = getComputedStyle(el);
  return { left: px(left), right: px(right), width: px(width), margin: px(marginLeft) };
}

/** Right edge of what the visitor sees of the page. */
export function pageRight(): number {
  const root = document.documentElement;
  return root.getAttribute(DOCK) === 'right' ? root.getBoundingClientRect().right : innerWidth;
}

export function createDock(
  side: 'left' | 'right',
  enabled: boolean,
  host: Element,
  /** The window became large enough, or too small. */
  changed: () => void,
): Dock {
  const root = document.documentElement;
  const room = matchMedia(ROOM);
  const sheet = createSheet(document);
  const media = createMediaShift(DOCK_WIDTH);
  const gauge = document.createElement('div');
  gauge.className = 'gauge';

  let on = false;
  let printing = false;
  /** This page cannot be narrowed. */
  let stuck = false;
  /** Rules by the number in the element's attribute. */
  let rules: string[] = [];
  let fitted: HTMLElement[] = [];
  let tail = '';
  /** What the elements looked like after the last scan. */
  let known = new Map<HTMLElement, string>();
  /** Too wide, and nothing helped. */
  let odd = new WeakSet<Element>();
  /** Something changed that may concern any element, or that our own rules may hide. */
  let stale = false;
  /** Otherwise, the parts of the page that changed. */
  const fresh = new Set<Element>();
  let seenWidth = 0;
  let timer = 0;
  let scannedAt = 0;
  let credit = CREDIT_MS;

  const windowWidth = () => gauge.getBoundingClientRect().width;

  const write = () => {
    const page = `:root[${DOCK}]${STRONG}`;
    sheet.set(
      `${page}{transition:none!important}@media screen{:root[${DOCK}^=${side}]${STRONG}{--popbell-dock:${DOCK_WIDTH};width:auto!important;margin-${side}:var(--popbell-dock)!important}:root[${DOCK}$=measure]${STRONG}{transform:translate(0)!important}${tail}${rules.join('')}}`,
    );
  };

  const setRule = (el: HTMLElement, css: string) => {
    let n = fitted.indexOf(el);
    if (n < 0) n = fitted.push(el) - 1;
    el.setAttribute(FIT, String(n));
    // The transitions of the page would delay our changes, and start again with every check.
    rules[n] = css && `[${FIT}="${n}"]${STRONG}{${css}${calm(el)}}`;
  };

  /**
   * Everything visible in these parts of the page that is laid out against the window, and everything that is still
   * as wide as the window.
   */
  function collect(parts: Iterable<Element>): { attached: Set<HTMLElement>; wide: Set<HTMLElement> } {
    const attached = new Set<HTMLElement>();
    const wide = new Set<HTMLElement>();
    const full = windowWidth() - 1;
    const visit = (el: Element, inWide: boolean) => {
      if (el === host || !(el instanceof HTMLElement)) return;
      const { display, position } = getComputedStyle(el);
      if (display === 'none') return;
      let isWide = false;
      if (position === 'fixed' || (position === 'absolute' && isPage(el.offsetParent))) attached.add(el);
      else if (el !== root && isAsWide(el, full) && !odd.has(el)) {
        isWide = true;
        // The inner ones may fit by themselves once the outer one does.
        if (!inWide) wide.add(el);
      }
      for (let child = el.firstElementChild; child; child = child.nextElementSibling)
        visit(child, inWide || isWide);
    };
    for (const el of parts) visit(el, false);
    return { attached, wide };
  }

  /** 100vw includes the scrollbar. A drawing would be distorted, so it is left alone. */
  const isAsWide = (el: HTMLElement, full: number) =>
    el.offsetWidth >= full && el.offsetWidth <= innerWidth + 1 && el.tagName !== 'CANVAS';
  const isPage = (el: Element | null) => !el || el === document.body || el === root;

  const isShown = (el: HTMLElement) =>
    el.isConnected && el.getClientRects().length > 0 && /absolute|fixed/.test(getComputedStyle(el).position);

  const looks = (el: Element) => {
    const { left, width } = boxOf(el);
    return [left, width, el.getAttribute('class'), el.getAttribute('style')].join();
  };

  /** A copy of an element that the page has made must not follow the rule of the original. */
  function dropCopies(): void {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[${FIT}]`)))
      if (!fitted.includes(el)) el.removeAttribute(FIT);
  }

  /** Looks for changes, and fits everything again if there are any. */
  function scan(): void {
    clearTimeout(timer);
    timer = 0;
    if (!on || printing) return;
    const from = performance.now();
    // Frameworks that replace the document may have dropped it.
    if (root.getAttribute(DOCK) !== side) root.setAttribute(DOCK, side);
    sheet.keep();
    dropCopies();
    if (media.apply()) stale = true;
    const width = windowWidth();
    if (width !== seenWidth || fresh.size > 40) stale = true;
    seenWidth = width;
    // Usually only a small part has changed.
    const parts = stale ? [root] : Array.from(fresh).filter((el) => el.isConnected);
    const { attached, wide } = collect(parts);
    if (!stale) for (const el of known.keys()) if (isShown(el)) attached.add(el);
    if (
      stale ||
      wide.size ||
      attached.size !== known.size ||
      Array.from(attached).some((el) => known.get(el) !== looks(el))
    )
      fit(Array.from(attached), wide);
    stale = false;
    fresh.clear();
    // Our own changes are no news.
    observer.takeRecords();
    const now = performance.now();
    credit = Math.min(CREDIT_MS, credit + (from - scannedAt) / SHARE) - (now - from);
    scannedAt = now;
  }

  function soon(): void {
    if (timer || !on) return;
    const pause = Math.min(MAX_WAIT_MS, Math.max(SCAN_MS, -credit * SHARE));
    const wait = scannedAt + pause - performance.now();
    if (wait <= 0) scan();
    else timer = window.setTimeout(safe(scan), wait);
  }

  function fit(attached: HTMLElement[], wide: Set<HTMLElement>): void {
    const before = fitted;
    const { scrollX: across } = window;
    const full = windowWidth();
    fitted = [];
    rules = [];
    odd = new WeakSet();
    tail = '';
    for (const el of before) if (attached.includes(el)) setRule(el, ' ');
    for (const el of before) {
      if (attached.includes(el)) continue;
      el.removeAttribute(FIT);
      if (el.isConnected) wide.add(el);
    }
    write();

    const now = attached.map(boxOf);
    const seen = attached.map((el) => {
      const { left, right } = el.getBoundingClientRect();
      return left > -1 && right < full + 1;
    });
    root.setAttribute(DOCK, `${side} measure`);
    const page = root.getBoundingClientRect();
    const start = page.left + scrollX;
    const goals = attached.map((el, i) => {
      const box = boxOf(el);
      const outer = el.offsetWidth;
      // 100vw does not know about <html>.
      if (outer >= full - 1 && outer <= innerWidth + 1) {
        box.width -= outer - page.width;
        box.left = 0;
        box.margin = 0;
      }
      box.left += start;
      // 100vw may also hide in a margin. What could be seen before must not end up behind the panel for good.
      const { left, right } = el.getBoundingClientRect();
      const isHidden = side === 'right' ? right > page.right + 1 : left < page.left - 1;
      if (seen[i] && isHidden && outer <= page.width && getComputedStyle(el).position === 'fixed') {
        const was = now[i]!;
        return { ...was, left: was.left + (side === 'right' ? page.width - full : full - page.width) };
      }
      return box;
    });
    root.setAttribute(DOCK, side);

    const isThere = (el: Element, goal: Box) => {
      const box = boxOf(el);
      return near(box.left + box.margin, goal.left + goal.margin) && near(box.width, goal.width);
    };
    let open = attached.map((el, i) => ({ el, now: now[i]!, goal: goals[i]! }));
    open = open.filter(({ el, goal }) => !isThere(el, goal));
    // Moving only the edge at the panel keeps the element as flexible as it was.
    for (const { el, now } of open)
      setRule(el, `${side}:calc(${now[side]}px + var(--popbell-dock))!important;`);
    write();
    open = open.filter(({ el, goal }) => !isThere(el, goal));
    for (const { el, goal } of open) {
      setRule(
        el,
        `left:${goal.left}px!important;right:auto!important;width:${goal.width}px!important;min-width:0!important;max-width:none!important;margin-left:${goal.margin}px!important;`,
      );
    }
    write();
    for (const { el, goal } of open) if (!isThere(el, goal)) setRule(el, '');
    write();

    // Elements in the normal flow that take their width from the window. Each pass goes one level deeper.
    for (let pass = 0; pass < 4 && wide.size; pass++) {
      // What was inside a wide header fits by now.
      const still = Array.from(wide).filter((el) => isAsWide(el, full - 1));
      if (!still.length) break;
      const cap = `min-width:0!important;max-width:${page.width}px!important;`;
      const margins = still.map((el) => boxOf(el).margin);
      for (const el of still) setRule(el, cap);
      write();
      // Such elements often reach the edge of the window with a negative margin.
      const shifts = still.map((el) => page.left - el.getBoundingClientRect().left);
      still.forEach((el, i) => {
        if (shifts[i]! > 1) setRule(el, `${cap}margin-left:${margins[i]! + shifts[i]!}px!important;`);
      });
      write();
      for (const el of still) {
        const box = el.getBoundingClientRect();
        if (box.left > page.left - 1 && box.width <= page.width + 1) continue;
        odd.add(el);
        setRule(el, '');
      }
      write();
      wide = collect(still).wide;
    }

    if (side === 'right') tail = reach();
    if (tail) write();
    // Without the tail for a moment, the page may have lost its place sideways.
    if (scrollX !== across) pageScroller().scrollTo({ left: across, behavior: 'instant' });
    known = new Map(attached.map((el) => [el, looks(el)]));
  }

  /**
   * A page of a fixed width is still wider than its place. In a narrower window one could scroll sideways; here the
   * browser does not know that the panel covers the last part, so the page gets that much longer.
   */
  function reach(): string {
    const { body } = document;
    const styles = [getComputedStyle(root), getComputedStyle(body)];
    // <body> scrolls by itself, or the text runs the other way.
    if (styles.every((s) => s.overflowX !== 'visible') || styles[0]!.direction === 'rtl') return '';
    const flow = document.compatMode === 'BackCompat' ? root : body;
    const end = flow.getBoundingClientRect().left + flow.scrollWidth;
    if (end <= root.getBoundingClientRect().right + 8) return '';
    const left = `calc(${Math.ceil(end + scrollX) - 1}px + var(--popbell-dock))`;
    return `:root[${DOCK}]${STRONG}::after{content:""!important;display:block!important;position:absolute!important;inset:0 auto auto ${left}!important;width:1px!important;height:1px!important;visibility:hidden!important}`;
  }

  const observer = new MutationObserver(
    safe((records: MutationRecord[]) => {
      for (const { attributeName, target, addedNodes } of records) {
        if (/^(class|hidden|open|data-)/.test(attributeName ?? '')) stale = true;
        else if (attributeName === 'style') fresh.add(target as Element);
        for (const node of Array.from(addedNodes)) if (node instanceof Element) fresh.add(node);
      }
      soon();
    }),
  );
  /** For changes that leave no trace in the DOM: a menu behind a checkbox, a scrollbar. */
  const nudge = () => {
    if (!on) return;
    stale = true;
    setTimeout(safe(soon));
  };
  listen(document, 'change click', nudge, { capture: true, passive: true });
  listen(
    document,
    'transitionend animationend',
    (event: Event) => {
      if (!on || !(event.target instanceof Element)) return;
      fresh.add(event.target);
      soon();
    },
    { capture: true, passive: true },
  );
  listen(document, 'DOMContentLoaded', nudge);
  // Also style sheets, whose load events do not bubble.
  listen(
    window,
    'load',
    () => {
      media.recheck();
      nudge();
    },
    { capture: true },
  );
  // On paper there is no panel.
  listen(window, 'beforeprint', () => {
    printing = true;
    media.restore();
  });
  listen(window, 'afterprint', () => {
    printing = false;
    nudge();
  });
  listen(window, 'resize', () => on && soon());
  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => on && windowWidth() !== seenWidth && nudge()).observe(gauge);
  listen(room, 'change', () => changed());

  function undo(): void {
    on = false;
    clearTimeout(timer);
    timer = 0;
    observer.disconnect();
    media.restore();
    // First back without transitions, then hand the elements back to the page.
    fitted.forEach((el) => void setRule(el, ' '));
    tail = '';
    root.setAttribute(DOCK, 'off');
    write();
    for (const el of [root, ...fitted]) void getComputedStyle(el).width;
    for (const el of fitted) el.removeAttribute(FIT);
    root.removeAttribute(DOCK);
    sheet.remove();
    fitted = [];
    dropCopies();
    rules = [];
    known.clear();
    fresh.clear();
  }

  /** Scripts of the page that measure only when the window changes have to measure now. */
  const tellPage = () => {
    if (document.readyState !== 'loading') dispatchEvent(new Event('resize'));
  };

  return {
    el: gauge,
    get fits() {
      return enabled && !stuck && room.matches;
    },
    take(instant) {
      if (!this.fits) this.release();
      if (on || !this.fits) return on;
      const change = () => {
        const full = windowWidth();
        // All at once, so that the browser calculates the page only once.
        media.apply();
        root.setAttribute(DOCK, side);
        write();
        // A page whose <html> has a transform or filter would narrow our own panel too.
        const margin = getComputedStyle(root)[side === 'left' ? 'marginLeft' : 'marginRight'];
        if (windowWidth() < full - 100 || px(margin) < 300) {
          stuck = true;
          return undo();
        }
        on = true;
        stale = true;
        scan();
        // Most of that was the page itself taking its new shape.
        credit = CREDIT_MS;
        observer.observe(document, { subtree: true, childList: true, attributes: true });
        tellPage();
      };
      // While loading, the browser itself returns to the place it remembers, which was in the narrow page.
      if (instant) change();
      else keepPlace(change);
      return on;
    },
    release() {
      if (!on) return;
      keepPlace(() => {
        undo();
        tellPage();
      });
    },
  };

  /** Changes the width of the page without moving the text that the visitor is reading. */
  function keepPlace(change: () => void): void {
    const mark = readingMark();
    const top = mark?.getBoundingClientRect().top ?? 0;
    change();
    if (!mark?.isConnected) return;
    const moved = mark.getBoundingClientRect().top - top;
    const scroller = scrollerOf(mark);
    // At the very top the visitor stays at the very top.
    if (near(moved, 0) || !scroller.scrollTop) return;
    scroller.scrollTo({ top: scroller.scrollTop + moved, behavior: 'instant' });
  }

  /** The first piece of text or picture in the upper half of the window that scrolls with the page. */
  function readingMark(): Element | null {
    const { left, right } = root.getBoundingClientRect();
    const middle = (Math.max(left, 0) + Math.min(right, innerWidth)) / 2;
    for (let y = 0.15; y < 0.7; y += 0.06) {
      const el = document.elementFromPoint(middle, innerHeight * y);
      if (!el || el === host || isPage(el) || el.getBoundingClientRect().height > innerHeight) continue;
      let scrolls = true;
      for (let up: Element | null = el; up && scrolls; up = up.parentElement)
        scrolls = !/fixed|sticky/.test(getComputedStyle(up).position);
      if (scrolls) return el;
    }
    return null;
  }
}

/** Not `scrollTo()`: many a page has a function of its own by that name. */
const pageScroller = () => document.scrollingElement ?? document.documentElement;

function scrollerOf(el: Element): Element {
  const page = pageScroller();
  for (let up = el.parentElement; up && up !== document.body && up !== page; up = up.parentElement) {
    if (up.scrollHeight > up.clientHeight && /auto|scroll/.test(getComputedStyle(up).overflowY)) return up;
  }
  return page;
}

/** Leaves the page all its transitions except those of the properties that we set. */
function calm(el: Element): string {
  const { transitionProperty, transitionDuration } = getComputedStyle(el);
  if (!/[1-9]/.test(transitionDuration)) return '';
  // An unknown name keeps the others paired with their durations.
  const names = transitionProperty
    .split(/, */)
    .map((name) =>
      name === 'all' ? CALM : /^(left|right|(min-|max-)?width|margin|inset)/.test(name) ? '--popbell' : name,
    );
  return `transition-property:${names.join()}!important;`;
}
