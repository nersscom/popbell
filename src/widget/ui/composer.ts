import { HOME } from '../../shared/home.ts';
import { canHover, h, icon, iconButton, listen, setLabel } from '../dom.ts';
import { t } from '../i18n.ts';
import type { App } from '../state.ts';
import { isTranslated } from '../translation.ts';

export interface Composer {
  readonly el: HTMLElement;
  update(): void;
  focus(): void;
  setQuote(quote: string | undefined): void;
  /** Replaces what is written here. */
  write(text: string): void;
}

export function createComposer(app: App, stop: () => void): Composer {
  const input = h('textarea', { rows: 1, enterkeyhint: 'send', dir: 'auto' });
  const count = h('span', { class: 'count', role: 'status' });
  const go = h('button', { class: 'go', type: 'button' });
  const quoteText = h('p', { dir: 'auto' });
  const clip = h(
    'div',
    { class: 'clip', hidden: true },
    quoteText,
    iconButton('close', t.remove, () => {
      setQuote(undefined);
      input.focus();
    }),
  );
  const { disclosure, showBranding } = app.config.appearance;
  const brand = h('a', { href: HOME, target: '_blank', rel: 'noopener' }, 'Popbell');
  const notice = h('span', {});
  const aside = h('span', {});
  const el = h(
    'div',
    { class: 'foot' },
    h('div', { class: 'box' }, clip, h('div', { class: 'write' }, input, count, go)),
    h('div', { class: 'fine' }, notice, aside),
  );
  let mode = '';

  const update = () => {
    const { state } = app.human;
    // An answer that is still being written does not keep the visitor from writing to a person.
    const busy = app.chat.busy && !state;
    const length = Array.from(input.value.trim()).length;
    const max = app.config.maxQuestionChars;
    const over = length > max;
    const next = busy ? 'stop' : 'send';
    if (next !== mode) {
      mode = next;
      go.replaceChildren(icon(next));
      setLabel(go, t[next]);
    }
    const hadFocus = go.matches(':focus');
    go.disabled = !busy && (length === 0 || over);
    // A disabled button takes no keys, Escape included. The answer has ended or was stopped with it.
    if (hadFocus && go.disabled && canHover()) input.focus();
    count.textContent = length > max * 0.8 ? String(max - length) : '';
    count.classList.toggle('over', over);
    const usual = app.host ? t.placeholderAny : t.placeholder;
    input.placeholder = app.ui.quote ? t.placeholderQuote : state ? t.placeholderHuman : usual;
    input.setAttribute('aria-label', input.placeholder);
    const newest = app.chat.turns.filter(({ role }) => role === 'assistant').pop();
    // What a person writes is not from the AI.
    const byAi = state?.stage !== 'active' && (isTranslated(newest) ? t.noticeTranslated : t.notice);
    notice.textContent = [byAi, disclosure].filter(Boolean).join(' · ');
    // Advice for the moment of typing. Next to a disclosure there is no room for it.
    if (length && !state && !disclosure) aside.textContent = t.noSecrets;
    else if (!showBranding) aside.textContent = '';
    else if (brand.parentNode !== aside) aside.replaceChildren(brand);
  };

  const resize = () => {
    input.style.height = '';
    if (input.value) input.style.height = `${input.scrollHeight}px`;
  };

  const setQuote = (quote: string | undefined) => {
    app.ui.quote = quote;
    app.save();
    quoteText.textContent = quote ?? '';
    clip.hidden = !quote;
    update();
  };

  const submit = () => {
    const text = input.value.trim();
    if (go.disabled || mode === 'stop') return;
    input.value = '';
    app.ui.draft = '';
    resize();
    app.ask(text);
  };

  listen(input, 'input', () => {
    app.ui.draft = input.value;
    app.save();
    // Typing is certain intent: have the session ready by the time Enter is pressed.
    if (input.value.trim()) {
      app.prepare();
      app.human.typed();
    }
    resize();
    update();
  });
  listen(input, 'keydown', (event: KeyboardEvent) => {
    // keyCode 229: Safari reports the Enter that confirms an IME candidate after compositionend.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  });
  listen(go, 'click', () => (mode === 'stop' ? stop() : submit()));

  input.value = app.ui.draft ?? '';
  if (app.ui.quote) {
    quoteText.textContent = app.ui.quote;
    clip.hidden = false;
  }
  update();
  return {
    el,
    update,
    setQuote,
    write(text) {
      input.value = text;
      app.ui.draft = text;
      resize();
      update();
    },
    focus() {
      resize();
      input.focus({ preventScroll: true });
    },
  };
}
