import { RequestError } from '../client.ts';
import { fade, h, icon, iconButton, textButton } from '../dom.ts';
import { errorText, t } from '../i18n.ts';
import type { App } from '../state.ts';

/**
 * False for a sentence such as "Please call me about 10 roasters". Anything short may be the name in some app: there are
 * too many of them to know.
 */
export const seemsContact = (text: string) =>
  /@|\w_\w|(\d[\s().-]*){5}/.test(text) || (/\w{4}/.test(text) && text.split(/\s+/).length < 5);

/** Contact form, laid over the conversation. `close` returns to it. `intro` says why the visitor sees it. */
export function createContact(app: App, message: string, intro: string, close: () => void): HTMLElement {
  const name = h('input', { class: 'field', name: 'name', autocomplete: 'name', maxlength: 80 });
  const contact = h('input', {
    class: 'field',
    name: 'contact',
    autocomplete: 'email',
    maxlength: 200,
    required: true,
  });
  const text = h('textarea', { class: 'field', name: 'message', rows: 5, maxlength: 2000, required: true });
  text.value = message;
  const submit = h('button', { class: 'btn main', type: 'submit' }, t.submit);
  const problem = h('p', { class: 'err', role: 'alert', hidden: true });

  let isAsked = false;
  const label = (title: string, field: HTMLElement, optional = false) =>
    h('label', {}, title, optional && ' ', optional && h('small', {}, `(${t.optional})`), field);

  const onsubmit = async (event: Event) => {
    event.preventDefault();
    const empty = [contact, text].find((field) => !field.value.trim());
    // Asked only once: the visitor knows better.
    const isOdd = !empty && !isAsked && !seemsContact(contact.value.trim());
    problem.hidden = !empty && !isOdd;
    if (!problem.hidden) {
      const field = empty ?? contact;
      isAsked ||= isOdd;
      problem.textContent = isOdd ? t.leadInvalid : t.required;
      field.after(problem);
      field.focus();
      return;
    }
    submit.disabled = true;
    try {
      await app.contact({
        name: name.value.trim(),
        contact: contact.value.trim(),
        message: text.value.trim(),
      });
      const back = textButton('btn', close, t.backToChat);
      const done = h(
        'div',
        { class: 'done' },
        icon('check'),
        h('h3', {}, t.contactDone),
        h('p', {}, t.contactDoneText),
        back,
      );
      form.replaceChildren(done);
      fade(done, 'translateY(6px)');
      app.announce(t.contactDone);
      back.focus();
    } catch (err) {
      submit.disabled = false;
      problem.textContent = errorText(err instanceof RequestError ? err.code : 'network');
      problem.hidden = false;
      submit.before(problem);
    }
  };

  const form = h(
    'form',
    { class: 'form', novalidate: true, onsubmit },
    h('p', {}, intro),
    label(t.contact, contact),
    label(t.message, text),
    label(t.name, name, true),
    submit,
  );
  return h(
    'div',
    { class: 'view' },
    h('div', { class: 'head' }, iconButton('back', t.backToChat, close), h('h2', {}, t.leaveMessage)),
    form,
  );
}
