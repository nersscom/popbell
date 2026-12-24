import { isReachable } from '../../shared/contact.ts';
import { failure } from '../client.ts';
import type { Turn } from '../conversation.ts';
import { fade, h, icon, textButton } from '../dom.ts';
import { errorText, fill, t, uiLang } from '../i18n.ts';
import type { App } from '../state.ts';
import { seemsContact } from './contact.ts';

export interface LeadView {
  readonly el: HTMLElement;
  /** The visitor has left a contact here. */
  readonly sent: boolean;
  update(): void;
}

/** Asks somebody who may want to buy for a way to reach them, in one line below the answer. */
export function createLead(app: App, turn: Turn): LeadView {
  let sent = false;
  let isAsked = false;
  const contact = h('input', {
    class: 'field',
    name: 'contact',
    autocomplete: uiLang === 'zh-Hans' ? 'tel' : 'email',
    maxlength: 120,
    placeholder: t.contact,
    'aria-label': t.contact,
  });
  contact.value = turn.contact ?? '';
  const submit = h('button', { class: 'btn main', type: 'submit' }, t.send);
  const problem = h('p', { class: 'err', role: 'alert', hidden: true });
  const talk = textButton('btn', () => app.talk(), icon('person'), t.talk);
  const live = h('div', { class: 'opts' }, talk);

  const complain = (text: string) => {
    problem.textContent = text;
    problem.hidden = false;
  };
  const onsubmit = async (event: Event) => {
    event.preventDefault();
    if (submit.disabled) return;
    problem.hidden = true;
    const value = contact.value.trim();
    // Something that may yet be a contact is questioned only once.
    if (!isReachable(value) || (!isAsked && !seemsContact(value))) {
      isAsked = isReachable(value);
      complain(t.leadInvalid);
      return contact.focus();
    }
    submit.disabled = true;
    sent = true;
    try {
      // The server adds the question this is about.
      await app.contact({ name: '', contact: value, message: '' });
      const done = h(
        'p',
        { class: 'yes', tabindex: -1 },
        icon('check'),
        h('span', {}, fill(t.leadDone, value)),
      );
      el.replaceChildren(done);
      fade(done);
      done.focus();
      app.announce(fill(t.leadDone, value));
    } catch (err) {
      sent = false;
      submit.disabled = false;
      complain(errorText(failure(err).code));
    }
  };
  const el = h(
    'form',
    { class: 'card lead', novalidate: true, onsubmit },
    h('p', {}, app.config.leadText || t.lead),
    h('div', { class: 'say' }, contact, submit),
    problem,
    h('p', { class: 'note' }, t.leadUse),
    live,
  );
  const view: LeadView = {
    el,
    get sent() {
      return sent;
    },
    update() {
      live.hidden = !app.canTalk;
    },
  };
  view.update();
  return view;
}
