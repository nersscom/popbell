import type { Turn } from '../conversation.ts';
import { h, icon, textButton } from '../dom.ts';
import { langOf, noticeText, t } from '../i18n.ts';
import { linkAddresses } from '../markdown.ts';
import { renderMarkdown } from '../patch.ts';
import type { App } from '../state.ts';
import { createOriginal } from './original.ts';
import { initial } from './strip.ts';

/** A message from a person. Only text and links to known hosts: whoever writes it, nothing in it is markup. */
export function createStaffMessage(app: App, turn: Turn): { el: HTMLElement; update(): void } {
  const author = turn.author ?? '';
  const face = h('i', { class: 'av', 'aria-hidden': 'true' }, initial(author));
  const body = h('div', { class: 'p-t', dir: 'auto' });
  let painted = '';
  const original = createOriginal(turn, () => update());
  const update = () => {
    original.update();
    const { text, lang } = original.reading;
    if (text === painted) return;
    // The translation has come after the message, or the visitor has asked for the other one.
    if (painted) app.announce(text);
    painted = text;
    renderMarkdown(
      body,
      linkAddresses(text, (url) => app.link(url, [])),
      new Map(),
    );
    body.lang = langOf(text, lang);
  };
  update();
  const name = h('b', { dir: 'auto' }, author);
  const el = h('article', { class: 'p', 'aria-label': author }, face, h('div', {}, name, body, original.el));
  return { el, update };
}

/** An event in the conversation. When nobody came, the contact form is one click away. */
export function createNotice(app: App, turn: Turn, openContact: () => void): HTMLElement {
  if (turn.text === 'human.missed' && app.config.handoff.enabled) {
    return h(
      'div',
      { class: 'card event' },
      h('p', {}, noticeText(turn)),
      h('div', { class: 'opts' }, textButton('btn', openContact, icon('mail'), t.leaveMessage)),
    );
  }
  return h('p', { class: 'note event' }, noticeText(turn));
}
