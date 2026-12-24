import { pageRight } from '../dock.ts';
import { fade, icon, listen, textButton } from '../dom.ts';
import { t } from '../i18n.ts';

const MAX_QUOTE = 1000;

/** A small button next to selected text. Mouse and keyboard only: on touch it would fight the system menu. */
export function createSelectionAsk(
  host: Element,
  enabled: () => boolean,
  ask: (quote: string) => void,
): HTMLElement {
  let quote = '';
  let timer = 0;
  const use = () => {
    const text = quote;
    hide();
    ask(text);
  };
  const button = textButton('pick', use, icon('quote'), t.selectionAsk);
  button.hidden = true;
  // Pressing the button must not clear the selection it is about.
  listen(button, 'mousedown', (event: Event) => event.preventDefault());

  const hide = () => {
    clearTimeout(timer);
    button.hidden = true;
  };

  const show = () => {
    const selection = getSelection();
    const text = selection?.toString().trim() ?? '';
    if (!selection?.rangeCount || text.length < 2 || !enabled()) return hide();
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const at = node instanceof Element ? node : node.parentElement;
    if (!at || host.contains(at) || isExcluded(at)) return hide();
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1);
    const end = rects[rects.length - 1];
    if (!end || end.bottom < 0 || end.top > innerHeight) return hide();
    quote = text.replace(/\s+/g, ' ').slice(0, MAX_QUOTE);
    const fresh = button.hidden;
    button.hidden = false;
    const { offsetWidth: width, offsetHeight: height } = button;
    const below = end.bottom + 8 + height < innerHeight;
    button.style.left = `${Math.max(8, Math.min(end.right - width / 2, pageRight() - width - 8))}px`;
    button.style.top = `${below ? end.bottom + 8 : end.top - height - 8}px`;
    if (fresh) fade(button, 'translateY(4px)', 150);
  };
  const later = () => {
    clearTimeout(timer);
    timer = window.setTimeout(show, 180);
  };

  let touch = false;
  listen(
    document,
    'pointerdown',
    (event: PointerEvent) => {
      touch = event.pointerType === 'touch';
      if (event.target !== host) hide();
    },
    { capture: true, passive: true },
  );
  listen(document, 'mouseup', () => !touch && later(), { passive: true });
  listen(document, 'keyup', (event: KeyboardEvent) => {
    if (event.key === 'Escape') hide();
    else if (event.shiftKey || event.key === 'Shift') later();
  });
  listen(document, 'selectionchange', () => {
    if (getSelection()?.isCollapsed) hide();
  });
  listen(window, 'scroll', hide, { capture: true, passive: true });
  return button;
}

/** Editors and parts the owner excluded. Other page furniture may be quoted: the visitor chose it. */
function isExcluded(start: Element): boolean {
  for (let el: Element | null = start; el; el = el.parentElement) {
    if (el.matches('input,textarea,select,[data-popbell-ignore]') || (el as HTMLElement).isContentEditable)
      return true;
  }
  return false;
}
