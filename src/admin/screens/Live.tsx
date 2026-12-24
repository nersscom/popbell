import { useEffect } from 'preact/hooks';
import type { AdminSite, LiveConversation } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { askPermission, muted, permission, setMuted } from '../lib/alerts.ts';
import { inBrief } from '../lib/extension.ts';
import { formatRelative } from '../lib/format.ts';
import { useNow } from '../lib/hooks.ts';
import { groups, isMine, isOffered, link, live, livePath, take, unread, viewing } from '../lib/live.ts';
import { navigate, sitePath } from '../lib/router.ts';
import { can, lang, me, sites } from '../lib/store.ts';
import { typing } from '../lib/talk.ts';
import { plainAnswer } from '../ui/Answer.tsx';
import { Button, Empty, IconButton, LinkButton, Notice, PageHead, Skeleton } from '../ui/basics.tsx';
import { HandoffSteps } from '../ui/Schema.tsx';
import { AvailableSwitch, switchTo, useWait } from './LiveStatus.tsx';
import { LiveTalk } from './LiveTalk.tsx';

/** live · live/<conversation id> */
export function Live({ site, rest }: { site: AdminSite; rest: string[] }) {
  const selected = rest[0] ?? null;
  const w = t.value.live;
  const state = live.value;
  // Messages in the conversation on screen need no alert
  useEffect(() => {
    viewing.value = selected;
    return () => {
      viewing.value = null;
    };
  }, [selected]);

  const nothing = state?.conversations.length === 0;
  return (
    <div class={selected ? 'talks live has-selection' : 'talks live'}>
      <PageHead title={t.value.nav.live} intro={state && (state.available ? w.introOn : w.introOff)}>
        {state && (
          <>
            <IconButton
              icon={muted.value ? 'bellOff' : 'bell'}
              label={muted.value ? w.unmute : w.mute}
              onClick={() => setMuted(!muted.value)}
            />
            <AvailableSwitch />
          </>
        )}
      </PageHead>
      <div class="live-notices">
        {link.value === 'lost' && (
          <div class="live-lost" role="status">
            <Notice tone="warn">{w.lost}</Notice>
          </div>
        )}
        {!sites.value.some(isOffered) && (
          <Notice
            tone="warn"
            action={
              can('manage') && (
                <LinkButton small href={sitePath(site.id, 'settings', 'handoff')}>
                  {w.openSettings}
                </LinkButton>
              )
            }
          >
            {w.closed} {!can('manage') && t.value.team.ownerOnly}
          </Notice>
        )}
        {state?.available && permission.value !== 'granted' && (
          <Notice
            tone="info"
            action={
              permission.value === 'default' && (
                <Button small onClick={askPermission}>
                  {w.allowAlerts}
                </Button>
              )
            }
          >
            {permission.value === 'default' ? w.askAlerts : w.noAlerts}
          </Notice>
        )}
      </div>
      {!state ? (
        <Skeleton />
      ) : nothing && !selected ? (
        <Quiet available={state.available} />
      ) : (
        <div class="split">
          <div class="split-list">
            <Queue selected={selected} />
          </div>
          <div class="split-detail">
            {selected ? (
              <LiveTalk key={selected} site={site} id={selected} />
            ) : (
              <div class="split-pick">
                <HandoffSteps />
                <p>{w.pick}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Quiet({ available }: { available: boolean }) {
  const w = t.value.live;
  if (!available) {
    return (
      <Empty
        icon="headset"
        title={w.idleTitle}
        actions={
          <Button tone="primary" onClick={() => switchTo(true)}>
            {w.start}
          </Button>
        }
      >
        {w.idleBody}
      </Empty>
    );
  }
  return (
    <>
      <Empty icon="headset" title={w.emptyTitle}>
        {w.emptyBody}
        <Colleagues />
      </Empty>
      <HandoffSteps />
    </>
  );
}

function Colleagues() {
  const names = (live.value?.staff ?? []).filter((s) => s.id !== me.value?.user?.id).map((s) => s.name);
  if (!names.length) return null;
  return <span class="live-colleagues">{t.value.live.colleagues(names)}</span>;
}

function Queue({ selected }: { selected: string | null }) {
  const w = t.value.live;
  const { waiting, mine, others } = groups.value;
  return (
    <>
      {[
        { title: w.waiting, items: waiting },
        { title: w.mine, items: mine },
        { title: w.others, items: others },
      ].map(
        ({ title, items }) =>
          items.length > 0 && (
            <section key={title} aria-label={title}>
              <h2 class="live-group">
                {title}
                <span>{items.length}</span>
              </h2>
              <ul>
                {items.map((c) => (
                  <Row key={c.id} item={c} active={c.id === selected} />
                ))}
              </ul>
            </section>
          ),
      )}
      {!waiting.length && !mine.length && !others.length && <p class="no-match">{w.emptyTitle}</p>}
      <Colleagues />
    </>
  );
}

function Row({ item, active }: { item: LiveConversation; active: boolean }) {
  const w = t.value.live;
  const waiting = item.stage === 'waiting';
  const missed = isMine(item) ? unread(item) : 0;
  const about = [
    item.stage === 'active' && !isMine(item) && item.agentName && w.with(item.agentName),
    item.pageTitle || (item.pageUrl && pageName(item.pageUrl)),
    sites.value.length > 1 && item.siteName,
  ];
  return (
    <li class={waiting ? 'live-row is-waiting' : 'live-row'}>
      <a
        class={missed ? 'talk is-unread' : 'talk'}
        href={livePath(item.id)}
        aria-current={active ? 'true' : undefined}
      >
        <span class="live-row-top">
          <strong>
            {typing.value.has(item.id) ? (
              <em>{w.typing}</em>
            ) : (
              plainAnswer(inBrief(item.lastText, item.translation)) || '–'
            )}
          </strong>
          {!waiting && <Ago at={item.lastAt} />}
        </span>
        <span class="live-row-end">
          <span class="live-row-about">{about.filter(Boolean).join(' · ')}</span>
          {missed > 0 && (
            <span class="count">
              {missed}
              <span class="sr">{w.unread(missed)}</span>
            </span>
          )}
        </span>
        {waiting && (
          <span class="live-row-wait">
            <Waited since={item.since} />
          </span>
        )}
      </a>
      {waiting && (
        <Button
          small
          tone="primary"
          onClick={async () => {
            if (await take(item.id)) navigate(livePath(item.id));
          }}
        >
          {w.take}
        </Button>
      )}
    </li>
  );
}

function Ago({ at }: { at: number }) {
  const now = useNow(30_000);
  return <time dateTime={new Date(at).toISOString()}>{formatRelative(at, lang.value, now)}</time>;
}

function Waited({ since }: { since: number }) {
  return <>{t.value.live.waited(useWait(since))}</>;
}
