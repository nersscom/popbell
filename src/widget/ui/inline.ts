import type { Turn } from '../conversation.ts';
import { addStyles, dots, h, icon, listen, textButton } from '../dom.ts';
import { t, uiLang } from '../i18n.ts';
import type { App } from '../state.ts';
import css from '../styles.css';

interface Box {
  root: ShadowRoot;
  wrap: HTMLElement;
  /** Brings it in line with the conversation. */
  update(): void;
}

/** The boxes that are there already. */
const boxes = new WeakMap<Element, Box>();
const targets = () => Array.from(document.querySelectorAll<HTMLElement>('[data-popbell-ask]'));

export function updateInlineBoxes(): void {
  for (const target of targets()) boxes.get(target)?.update();
}

/**
 * Turns every <div data-popbell-ask> into an ask box that hands its question to the panel. `again`: makes those that are there
 * already once more, in another language.
 */
export function mountInlineBoxes(app: App, sight: IntersectionObserver, again = false): void {
  for (const target of targets()) {
    const old = boxes.get(target);
    if (!!old !== again) continue;
    const root = old?.root ?? target.attachShadow({ mode: 'closed' });
    if (old) old.wrap.remove();
    else {
      addStyles(root, css);
      listen(root, 'keydown keypress keyup', (event: Event) => event.stopPropagation());
    }
    const label = target.dataset.placeholder || t.placeholder;
    const input = h('input', {
      type: 'text',
      placeholder: label,
      'aria-label': label,
      maxlength: app.config.maxQuestionChars,
      enterkeyhint: 'send',
      onfocus: () => app.prepare(),
    });
    const onsubmit = (event: Event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return input.focus();
      input.value = '';
      ask(text);
    };
    /** The answer to the question that was asked here last. */
    let answer: Turn | undefined;
    const go = h(
      'button',
      { class: 'go', type: 'submit', 'aria-label': t.askButton, title: t.askButton },
      icon('send'),
    );
    let isWaiting = false;
    const update = () => {
      const next = answer?.status === 'streaming' && !answer.text && app.chat.turns.includes(answer);
      if (next === isWaiting) return;
      isWaiting = next;
      go.replaceChildren(next ? dots() : icon('send'));
    };
    const ask = (text: string) => {
      const count = app.chat.turns.length;
      app.ask(text);
      // It stays a draft while another answer is being written.
      if (app.chat.turns.length > count) answer = app.chat.turns[app.chat.turns.length - 1];
      update();
    };
    const wrap = h(
      'div',
      { class: 'popbell inline', lang: uiLang },
      h('form', { class: 'box', onsubmit }, input, go),
    );
    const questions = app.suggestions.slice(0, 3);
    if (questions.length && target.dataset.suggestions !== 'off') {
      wrap.append(
        h('div', { class: 'opts' }, ...questions.map(({ text }) => textButton('btn', () => ask(text), text))),
      );
    }
    boxes.set(target, { root, wrap, update });
    root.append(wrap);
    app.theme.attach(wrap);
    sight.observe(target);
  }
}
