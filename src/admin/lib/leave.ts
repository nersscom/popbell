import { t } from '../i18n/index.ts';
import { ask } from './store.ts';

/** Asks before typed text is thrown away. */
export function confirmDiscard(): Promise<boolean> {
  const c = t.value.common;
  return ask({ title: c.leaveTitle, body: c.leaveBody, confirm: c.leaveConfirm, danger: true });
}
