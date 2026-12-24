import type { Source } from '../../shared/api.ts';
import { fade, h, icon, listen, textButton } from '../dom.ts';
import { t } from '../i18n.ts';
import { type App, pageLabel } from '../state.ts';
import { original, passage, unfolds } from './answer.ts';

export interface Preview {
  /** `lost`: this page no longer has the passage, so there is nowhere to go. */
  show(anchor: HTMLElement, source: Source, lost?: boolean): void;
  toggle(anchor: HTMLElement, source: Source): void;
  hide(): void;
  hideSoon(): void;
}

/** The passage behind a citation, shown next to its number. */
export function createPreview(app: App, layer: HTMLElement): Preview {
  const card = h('div', { class: 'pop', role: 'tooltip', hidden: true });
  layer.append(card);
  let current: HTMLElement | null = null;
  let timer = 0;

  const hide = () => {
    clearTimeout(timer);
    card.hidden = true;
    current = null;
  };
  const hideSoon = () => {
    clearTimeout(timer);
    timer = window.setTimeout(hide, 160);
  };

  const show = (anchor: HTMLElement, source: Source, lost = false) => {
    clearTimeout(timer);
    if (current === anchor) return;
    current = anchor;
    const title = pageLabel(source.title, app.config.siteName);
    const children: (Node | false)[] = [
      h('b', {}, title),
      !!source.heading && source.heading !== title && h('small', {}, source.heading),
      passage(source),
    ];
    if (unfolds(app, source)) children.push(original(source));
    else if (!lost) {
      const go = () => {
        hide();
        if (!app.openSource(source)) show(anchor, source, true);
      };
      children.push(textButton('', go, app.isHere(source) ? t.goToPassage : t.openPage, icon('right')));
    }
    card.replaceChildren(...children.filter((c): c is Node => !!c));
    card.hidden = false;

    const box = layer.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const left = Math.max(12, Math.min(at.left - box.left - 24, box.width - card.offsetWidth - 12));
    const above = at.top - box.top > card.offsetHeight + 16;
    card.style.left = `${left}px`;
    card.style.top = `${above ? at.top - box.top - card.offsetHeight - 8 : at.bottom - box.top + 8}px`;
    fade(card, `translateY(${above ? 4 : -4}px)`, 150);
  };

  // The first Escape is for the card, the next one closes the window.
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || card.hidden) return;
    event.stopPropagation();
    event.preventDefault();
    // The keyboard may be on the button in the card.
    if (card.matches(':focus-within')) current?.focus();
    hide();
  };
  listen(layer, 'keydown', onEscape, { capture: true });
  listen(card, 'mouseenter focusin', () => clearTimeout(timer));
  listen(card, 'mouseleave focusout', hideSoon);
  return {
    show,
    hide,
    hideSoon,
    toggle: (anchor, source) => (current === anchor ? hide() : show(anchor, source)),
  };
}
