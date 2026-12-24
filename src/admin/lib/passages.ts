import { findPassage } from '../../widget/passage.ts';

/** Where a quoted text stands in what is on screen. Empty when it is not there any more. */
export function rangesOf(root: Element, quotes: string[]): Range[][] {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push(node);
    starts.push(text.length);
    text += node.data;
  }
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
  return quotes.map((quote) =>
    findPassage(text, quote).map(([from, to]) => {
      const range = document.createRange();
      const [last, offset] = point(to - 1);
      range.setStart(...point(from));
      range.setEnd(last, offset + 1);
      return range;
    }),
  );
}

/** Marks passages without touching the elements. Browsers without the interface show the text unmarked. */
export function paint(name: string, ranges: Range[]): void {
  if (typeof Highlight !== 'function') return;
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}

/** Notes beside a text: each as high as its passage, or right below the one before it. */
export function stackNotes(wanted: number[], heights: number[], gap: number): number[] {
  let free = 0;
  return wanted.map((top, i) => {
    const at = Math.max(top, free);
    free = at + heights[i]! + gap;
    return at;
  });
}
