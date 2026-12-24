import { t } from '../i18n/index.ts';
import { ask, leaveQuestion } from './store.ts';

/** Asks before typed text, or something that is shown only once, is gone. */
export function confirmDiscard(): Promise<boolean> {
  const c = t.value.common;
  return ask(
    leaveQuestion() ?? { title: c.leaveTitle, body: c.leaveBody, confirm: c.leaveConfirm, danger: true },
  );
}
