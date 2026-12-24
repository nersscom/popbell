import type { AdminMe } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api } from './api.ts';
import { confirmDiscard } from './leave.ts';
import { forgetChanges, hasUnsavedChanges, me, setMe, sites, toast } from './store.ts';

export async function signOut(): Promise<void> {
  if (hasUnsavedChanges() && !(await confirmDiscard())) return;
  try {
    await api.logout();
    // Also says whether the next person has to enter a name.
    const now = await api.me();
    sites.value = [];
    setMe(now);
  } catch (error) {
    toast(describeError(error), 'error');
  }
}

/** Starts the console again, so that nothing stays on screen that belongs to the person before. */
export function restart(): void {
  forgetChanges();
  history.replaceState(null, '', '#/');
  location.reload();
}

/**
 * Compares who is signed in with who was. The role may have changed since the page was opened, and another tab of this
 * browser may have signed in as someone else. Returns whether it is still the same person.
 */
export function recheckPerson(now: AdminMe): boolean {
  const before = me.value?.user;
  if (!before || !now.user) return true;
  if (now.user.id !== before.id) {
    restart();
    return false;
  }
  if (now.user.role !== before.role) {
    // What was typed can no longer be saved, so it must not hold back the way to a page that is still open.
    forgetChanges();
    setMe(now);
    toast(t.value.team.roleChanged(t.value.team.roles[now.user.role]));
  }
  return true;
}
