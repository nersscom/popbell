import { addStyles, listen, reducedMotion, safe } from './dom.ts';
import { findPassage } from './passage.ts';

const NAME = 'popbell-passage';
const VISIBLE_MS = 9000;
const IGNORE = 'script,style,noscript,template,textarea,select,[data-popbell-ignore]';

let styled = false;
let clear: (() => void) | null = null;
/** The passage marked last. */
let current: Range[] = [];

/** Text nodes of the page with their offsets in the joined text. */
function readNodes(): { nodes: Text[]; starts: number[]; text: string } {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement;
    if (!node.data.trim() || !parent || parent.closest(IGNORE)) continue;
    // Hidden duplicates (mobile menus, tabs) would win over the visible text. Closed <details> can be opened.
    if (!parent.getClientRects().length && !parent.closest('details:not([open])')) continue;
    nodes.push(node);
    starts.push(text.length);
    text += node.data;
  }
  return { nodes, starts, text };
}

function locate(snippet: string): Range[] {
  const { nodes, starts, text } = readNodes();
  const point = (offset: number): [Text, number] => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return [nodes[low]!, offset - starts[low]!];
  };
  return findPassage(text, snippet).map(([from, to]) => {
    const range = document.createRange();
    const [last, offset] = point(to - 1);
    range.setStart(...point(from));
    range.setEnd(last, offset + 1);
    return range;
  });
}

/**
 * Scrolls to the snippet and marks it for a moment. Returns false when the page does not contain it.
 * The host DOM stays untouched: the mark is a CSS highlight, or boxes in `layer` where that is missing.
 * `arrived` learns where the passage is when the page has come to rest.
 */
export function showPassage(
  snippet: string,
  dark: boolean,
  layer: HTMLElement,
  arrived: (parts: DOMRect[]) => void,
): boolean {
  const ranges = locate(snippet);
  const first = ranges[0];
  if (!first) return false;
  for (let el = first.startContainer.parentElement; el; el = el.parentElement) {
    if (el instanceof HTMLDetailsElement) el.open = true;
  }
  const target = first.startContainer.parentElement!;
  target.scrollIntoView({
    behavior: reducedMotion() ? 'auto' : 'smooth',
    block: target.getBoundingClientRect().height > innerHeight * 0.7 ? 'start' : 'center',
  });

  clear?.();
  const registry = CSS.highlights;
  if (registry && typeof Highlight === 'function') {
    if (!styled) {
      // Text colour is set too, so that light text on a dark page stays readable on the mark.
      addStyles(document, `::highlight(${NAME}){background-color:#ffe08a;color:#1a1a19}`);
      styled = true;
    }
    registry.set(NAME, new Highlight(...ranges));
    clear = () => registry.delete(NAME);
  } else {
    clear = drawBoxes(ranges, dark, layer);
  }
  current = ranges;
  whenStill(ranges, arrived);
  const mine = clear;
  setTimeout(() => {
    if (clear === mine) {
      mine();
      clear = null;
    }
  }, VISIBLE_MS);
  return true;
}

/**
 * Reports where the passage is each time it has come to rest within the first seconds. Smooth scrolling starts when
 * the browser likes, pages have scrolling areas of their own, and a page that has just loaded moves its content.
 */
function whenStill(ranges: Range[], arrived: (parts: DOMRect[]) => void): void {
  const until = performance.now() + 2500;
  let last = Number.NaN;
  let reported = Number.NaN;
  let still = 0;
  const look = safe(() => {
    const boxes = ranges.map((range) => range.getBoundingClientRect());
    const { top } = boxes[0]!;
    still = top === last ? still + 1 : 0;
    last = top;
    if (still === 5 && top !== reported && top >= 0 && top < innerHeight) {
      reported = top;
      arrived(boxes);
    }
    // A passage that is marked later has its own watch.
    if (performance.now() < until && current === ranges) requestAnimationFrame(look);
  });
  requestAnimationFrame(look);
}

function drawBoxes(ranges: Range[], dark: boolean, layer: HTMLElement): () => void {
  const abort = new AbortController();
  const draw = () => {
    layer.textContent = '';
    for (const range of ranges) {
      for (const rect of Array.from(range.getClientRects())) {
        const box = document.createElement('div');
        box.className = dark ? 'mark dark' : 'mark';
        box.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
        layer.append(box);
      }
    }
  };
  draw();
  listen(window, 'scroll resize', draw, { capture: true, passive: true, signal: abort.signal });
  return () => {
    abort.abort();
    layer.textContent = '';
  };
}
