import type { ComponentChildren } from 'preact';
import { describeError, t } from '../i18n/index.ts';
import { useNow } from '../lib/hooks.ts';
import { calls, link, live, livePath, setAvailable } from '../lib/live.ts';
import { route } from '../lib/router.ts';
import { toast } from '../lib/store.ts';
import { Switch } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';

export const switchTo = (on: boolean) =>
  setAvailable(on).catch((error) => toast(describeError(error), 'error'));

/** Whether visitors can ask for the person who is signed in. */
export function AvailableSwitch({ bare }: { bare?: boolean }) {
  if (!live.value) return null;
  const { available } = live.value;
  const w = t.value.live;
  return <Switch label={available ? w.on : w.off} checked={available} onChange={switchTo} bare={bare} />;
}

/** How many visitors ask for attention, or that the connection is lost while somebody relies on it. */
function CallCount() {
  const { waiting, unread } = calls.value;
  if (link.value === 'lost' && live.value?.available) {
    return (
      <span class="live-lost is-warn" title={t.value.live.lost}>
        <Icon name="alert" size={16} />
        <span class="sr">{t.value.live.lost}</span>
      </span>
    );
  }
  const number = waiting + unread;
  // While resting the number is there to read, not to call.
  const quiet = !live.value?.available && !unread;
  return number > 0 ? <span class={quiet ? 'count is-quiet' : 'count'}>{number}</span> : null;
}

/** The entry in the navigation, with the switch next to it. */
export function LiveNav({ children }: { children: ComponentChildren }) {
  return (
    <div class="nav-live">
      <a
        class="nav-link"
        href={livePath()}
        title={t.value.nav.hints.live}
        aria-current={route.value.page === 'live' ? 'page' : undefined}
      >
        <Icon name="headset" />
        {children}
        <CallCount />
      </a>
      <span title={live.value?.available ? t.value.live.introOn : t.value.live.introOff}>
        <AvailableSwitch bare />
      </span>
    </div>
  );
}

/** On phones the navigation is hidden, so visitors who call are announced in the top bar. */
export function LiveTopbar() {
  const { waiting, unread } = calls.value;
  // The live page shows the same and more.
  if (route.value.page === 'live' || (!live.value?.available && !waiting && !unread)) return null;
  return (
    <a class="icon-btn topbar-live" href={livePath()} aria-label={t.value.nav.live}>
      <Icon name="headset" />
      <CallCount />
    </a>
  );
}

/** How long somebody has been waiting, such as "1 min 20 s". Counts by itself. */
export function useWait(since: number): string {
  const seconds = Math.max(0, Math.floor((useNow(1000) - since) / 1000));
  return t.value.live.duration(Math.floor(seconds / 60), seconds % 60);
}
