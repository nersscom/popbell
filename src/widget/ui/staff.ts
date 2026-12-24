import type { Turn } from '../conversation.ts';
import { h, icon, textButton } from '../dom.ts';
import { noticeText, t } from '../i18n.ts';
import { linkAddresses } from '../markdown.ts';
import { renderMarkdown } from '../patch.ts';
import type { App } from '../state.ts';
import { initial } from './strip.ts';

/** A message from a person. Only text and links to known hosts: whoever writes it, nothing in it is markup. */
export function createStaffMessage(app: App, turn: Turn): HTMLElement {
  const author = turn.author ?? '';
  const face = h('i', { class: 'av', 'aria-hidden': 'true' }, initial(author));
  const body = h('div', { class: 'p-t', dir: 'auto' });
  renderMarkdown(
    body,
    linkAddresses(turn.text, (url) => app.link(url, [])),
    new Map(),
  );
  return h('article', { class: 'p', 'aria-label': author }, face, h('div', {}, h('b', {}, author), body));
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
