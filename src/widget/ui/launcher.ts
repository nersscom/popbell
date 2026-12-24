import type { ChatMessage } from '../../shared/api.ts';
import { fade, h, icon, iconButton, mark, textButton } from '../dom.ts';
import { noticeText, t } from '../i18n.ts';
import type { App } from '../state.ts';

const TIP_DELAY_MS = 2500;

export interface Launcher {
  readonly el: HTMLElement;
  show(): void;
  hide(): void;
  focus(): void;
  /** Marks that something has arrived while the panel was closed. A message from a person is shown as well. */
  notify(message?: ChatMessage): void;
  /** Offers one question about the page. Undefined removes the offer. */
  propose(question: string | undefined): void;
  /** An ask box of the page is in view: no offer beside it, and on a phone no button on top of it. */
  stepAside(value: boolean): void;
}

export function createLauncher(app: App): Launcher {
  const { launcher, launcherLabel } = app.config.appearance;
  const label = launcherLabel || (launcher === 'bar' ? t.placeholder : t.open);
  const events = {
    type: 'button',
    'aria-label': label,
    'aria-haspopup': 'dialog',
    onclick: () => app.open(),
    // Enough intent to start the proof of work.
    onpointerenter: () => app.prepare(),
    onfocus: () => app.prepare(),
  };
  const button =
    launcher === 'bar'
      ? h('button', { ...events, class: 'bar' }, h('span', {}, label), h('b', {}, icon('send')))
      : h('button', { ...events, class: 'launch', title: launcherLabel || undefined }, mark());
  const el = h('div', { class: 'dock', hidden: true }, button);
  let tip: HTMLElement | null = null;
  let timer = 0;
  let shown = '';
  let offer: string | undefined;
  let aside = false;

  const removeTip = () => {
    clearTimeout(timer);
    tip?.remove();
    tip = null;
    shown = '';
  };
  const showTip = (open: () => void, title: string, text: HTMLElement | string, dismiss: () => void) => {
    const close = () => {
      dismiss();
      app.save();
      removeTip();
    };
    tip = h(
      'div',
      { class: 'tip' },
      textButton('tip-q', open, h('p', { class: 'label' }, title), text),
      iconButton('close', t.dismiss, close),
    );
    el.prepend(tip);
    fade(tip, 'translateY(8px)');
  };

  /** Whoever has a conversation needs the button to get back to it. */
  const makeRoom = () => el.classList.toggle('aside', aside && !app.chat.turns.length);
  const propose = (question: string | undefined) => {
    removeTip();
    offer = question;
    if (!question || aside) return;
    timer = window.setTimeout(() => {
      const dismiss = () => {
        app.ui.quiet = true;
        offer = undefined;
      };
      showTip(() => app.ask(question), t.aboutPage, question, dismiss);
    }, TIP_DELAY_MS);
  };

  return {
    el,
    show() {
      makeRoom();
      el.hidden = false;
    },
    notify(message) {
      button.classList.add('new');
      button.setAttribute('aria-label', `${label} (${t.unread})`);
      if (!message || message.id === shown) return;
      propose(undefined);
      shown = message.id;
      const dismiss = () => {
        app.ui.seen = message.id;
      };
      const said = message.mode === 'human';
      const line = h('p', { class: 'line' }, said ? message.text : noticeText(message));
      showTip(() => app.open(), (said && message.author) || t.unread, line, dismiss);
    },
    hide() {
      button.classList.remove('new');
      button.setAttribute('aria-label', label);
      propose(undefined);
      el.hidden = true;
    },
    focus: () => button.focus({ preventScroll: true }),
    propose,
    stepAside(value) {
      if (value === aside) return;
      aside = value;
      makeRoom();
      if (offer) propose(offer);
    },
  };
}
