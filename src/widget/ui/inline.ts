import { addStyles, h, icon, listen, textButton } from '../dom.ts';
import { lang, t } from '../i18n.ts';
import type { App } from '../state.ts';
import css from '../styles.css';

const done = new WeakSet<Element>();

/** Turns every <div data-popbell-ask> into an ask box that hands its question to the panel. */
export function mountInlineBoxes(app: App, sight: IntersectionObserver): void {
  for (const target of Array.from(document.querySelectorAll<HTMLElement>('[data-popbell-ask]'))) {
    if (done.has(target)) continue;
    done.add(target);
    const root = target.attachShadow({ mode: 'closed' });
    addStyles(root, css);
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
      app.ask(text);
    };
    const wrap = h(
      'div',
      { class: 'popbell inline', lang: lang === 'zh' ? 'zh-CN' : 'en' },
      h(
        'form',
        { class: 'box', onsubmit },
        input,
        h(
          'button',
          { class: 'go', type: 'submit', 'aria-label': t.askButton, title: t.askButton },
          icon('send'),
        ),
      ),
    );
    const questions = app.suggestions.slice(0, 3);
    if (questions.length && target.dataset.suggestions !== 'off') {
      wrap.append(
        h(
          'div',
          { class: 'opts' },
          ...questions.map(({ text }) => textButton('btn', () => app.ask(text), text)),
        ),
      );
    }
    listen(root, 'keydown keypress keyup', (event: Event) => event.stopPropagation());
    root.append(wrap);
    app.theme.attach(wrap);
    sight.observe(target);
  }
}
