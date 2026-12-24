import { useEffect, useRef } from 'preact/hooks';
import type { AdminSite, Channel, ChannelStatus } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { formatRelative } from '../lib/format.ts';
import { useLoad } from '../lib/hooks.ts';
import { sitePath } from '../lib/router.ts';
import { lang, me } from '../lib/store.ts';
import { ErrorNotice, PageHead } from '../ui/basics.tsx';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { ChannelPicture } from '../ui/Schema.tsx';
import { AppPlace, ChatPagePlace } from './ChannelPage.tsx';
import { ServerPlace } from './ChannelServer.tsx';
import { UsersPlace } from './ChannelUsers.tsx';
import { WebPlace } from './ChannelWeb.tsx';
import { WechatPlace } from './ChannelWechat.tsx';

const PLACES = {
  web: { icon: 'globe', view: WebPlace },
  page: { icon: 'link', view: ChatPagePlace },
  app: { icon: 'phone', view: AppPlace },
  wechat: { icon: 'code', view: WechatPlace },
  users: { icon: 'shield', view: UsersPlace },
  server: { icon: 'gear', view: ServerPlace },
} satisfies Record<string, { icon: IconName; view: (props: PlaceProps) => preact.JSX.Element }>;
type Place = keyof typeof PLACES;

export interface PlaceProps {
  site: AdminSite;
  /** The address visitors reach this server at. */
  publicUrl: string;
  /** The parts of the address after "channels". */
  rest: string[];
}

/** channels · channels/<place> · channels/web/check */
export function Channels({ site, rest }: { site: AdminSite; rest: string[] }) {
  const status = useLoad((signal) => api.channels(site.id, signal), [site.id]);
  const c = t.value.channels;
  const isOwner = me.value?.user?.role === 'owner';
  const places = (Object.keys(PLACES) as Place[]).filter((name) => name !== 'server' || isOwner);
  const place = places.find((name) => name === rest[0]) ?? 'web';
  const list = useRef<HTMLElement>(null);
  // On a phone the list scrolls sideways.
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [place]);
  const View = PLACES[place].view;
  return (
    <>
      <PageHead title={t.value.nav.channels} />
      <ErrorNotice error={status.error} retry={status.reload} />
      <div class="places">
        <nav ref={list} class="place-list" aria-label={t.value.nav.channels}>
          {places.map((name) => {
            const state = stateOf(name, site, status.data);
            return (
              <a
                key={name}
                href={sitePath(site.id, 'channels', name)}
                aria-current={name === place ? 'page' : undefined}
              >
                <Icon name={PLACES[name].icon} size={18} />
                <strong>{c.places[name]}</strong>
                <small class={state.inUse ? 'is-ok' : undefined}>{state.text}</small>
              </a>
            );
          })}
        </nav>
        <div class="place">
          <ChannelPicture place={place} />
          <View key={site.id} site={site} publicUrl={me.value?.publicUrl || location.origin} rest={rest} />
        </div>
      </div>
    </>
  );
}

const CHANNEL_OF: Partial<Record<Place, Channel>> = { web: 'web', page: 'page', wechat: 'wechat' };

function stateOf(place: Place, site: AdminSite, status: ChannelStatus | undefined) {
  const c = t.value.channels;
  const { page, wechat } = site.settings.channels;
  if (place === 'users') return { text: c.optional, inUse: false };
  if (place === 'server') return { text: c.owners, inUse: false };
  if (place === 'app') return { text: page ? c.optional : c.off, inUse: false };
  if ((place === 'page' && !page) || (place === 'wechat' && !wechat.length)) {
    return { text: c.off, inUse: false };
  }
  const last = status?.seen.find(({ channel }) => channel === CHANNEL_OF[place]);
  if (last) return { text: c.seen(formatRelative(last.lastAt, lang.value)), inUse: true };
  return { text: status ? c.notSeen : '', inUse: false };
}
