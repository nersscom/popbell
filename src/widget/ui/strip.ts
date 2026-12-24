import { dots, h, textButton } from '../dom.ts';
import { errorText, stateText, t } from '../i18n.ts';
import type { App } from '../state.ts';

export interface Strip {
  readonly el: HTMLElement;
  update(): void;
}

/** What is going on with a person. Stays in view above the conversation. `done` runs after the visitor left. */
export function createStrip(app: App, done: () => void): Strip {
  const face = h('i', { class: 'av', 'aria-hidden': 'true' });
  const name = h('b');
  const text = h('span');
  // Something is going on: waiting, or a reply that is being written.
  const busy = dots();
  const leave = textButton('btn', () => {
    void app.human.leave();
    done();
  });
  const retry = textButton('btn', () => app.talk(), t.retry);
  const el = h('div', { class: 'strip', hidden: true }, face, h('p', {}, name, text, busy), retry, leave);
  return {
    el,
    update() {
      const { state, note } = app.human;
      const agent = state?.stage === 'active' ? state.agent : '';
      const failed = note === 'failed';
      el.hidden = !state && !note;
      face.hidden = !agent;
      face.textContent = initial(agent);
      name.textContent = note === 'offline' ? '' : `${agent} `;
      text.textContent = failed
        ? errorText('internal')
        : note === 'offline'
          ? t.reconnecting
          : note === 'typing'
            ? t.typing
            : stateText(state);
      busy.hidden = failed || (!!agent && !note);
      retry.hidden = !failed;
      leave.textContent = agent ? t.end : t.cancel;
      // There is nothing to leave before the server has answered.
      leave.hidden = !state && !failed;
    },
  };
}

/** What stands for a person in place of a picture. */
export const initial = (name: string) => (Array.from(name)[0] ?? '').toUpperCase();
