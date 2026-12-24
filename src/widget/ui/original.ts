import type { Turn } from '../conversation.ts';
import { h, textButton } from '../dom.ts';
import { t } from '../i18n.ts';
import { isUntranslated, type Reading, readingsOf } from '../translation.ts';

export interface OriginalView {
  readonly el: HTMLElement;
  /** What the visitor wants to see at the moment. */
  readonly reading: Reading;
  update(): void;
}

/** The line below a message that was translated. It leads to the original and back. */
export function createOriginal(turn: Turn, switched: () => void): OriginalView {
  let isOriginal = false;
  const label = h('span');
  const toggle = textButton('', () => {
    isOriginal = !isOriginal;
    view.update();
    switched();
  });
  const el = h('p', { class: 'note orig' }, label, toggle);
  const view: OriginalView = {
    el,
    get reading() {
      const [first, original] = readingsOf(turn);
      return (isOriginal && original) || first;
    },
    update() {
      const failed = isUntranslated(turn);
      toggle.hidden = !readingsOf(turn)[1];
      el.hidden = toggle.hidden && !failed;
      label.textContent = failed ? t.untranslated : isOriginal ? '' : `${t.translated} · `;
      toggle.textContent = isOriginal ? t.showTranslation : t.showOriginal;
    },
  };
  view.update();
  return view;
}
