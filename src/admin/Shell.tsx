import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite } from '../shared/api.ts';
import { t } from './i18n/index.ts';
import { extension, extensionFailed } from './lib/extension.ts';
import { hostOf } from './lib/format.ts';
import { navigate, route, type SitePage, sitePath } from './lib/router.ts';
import { signOut } from './lib/session.ts';
import {
  can,
  currentSite,
  findOpen,
  lang,
  mayOpen,
  me,
  setLang,
  setTheme,
  sites,
  theme,
  tryOpen,
} from './lib/store.ts';
import { LiveNav, LiveTopbar } from './screens/LiveStatus.tsx';
import { TryDialog } from './screens/TryPanel.tsx';
import { IconButton, Notice, Segmented } from './ui/basics.tsx';
import { Finder, useFinderKey } from './ui/Finder.tsx';
import { Icon, type IconName, Mark } from './ui/Icon.tsx';

type Entry = {
  page: Exclude<SitePage, 'setup'>;
  icon: IconName;
  count?: 'openGaps' | 'openLeads' | 'unreadContacts';
};

const GROUPS: { name?: 'visitors' | 'knowledge' | 'assistant'; entries: Entry[] }[] = [
  { entries: [{ page: 'overview', icon: 'overview' }] },
  {
    name: 'visitors',
    entries: [
      { page: 'live', icon: 'headset' },
      { page: 'conversations', icon: 'chat' },
      { page: 'leads', icon: 'tag', count: 'openLeads' },
      { page: 'messages', icon: 'inbox', count: 'unreadContacts' },
    ],
  },
  {
    name: 'knowledge',
    entries: [
      { page: 'prep', icon: 'prep' },
      { page: 'knowledge', icon: 'book' },
      { page: 'gaps', icon: 'question', count: 'openGaps' },
    ],
  },
  {
    name: 'assistant',
    entries: [
      { page: 'appearance', icon: 'palette' },
      { page: 'channels', icon: 'channels' },
      { page: 'settings', icon: 'gear' },
    ],
  },
];

const MAC = /mac|iphone|ipad/i.test(navigator.platform);

export function Shell({ children }: { children: ComponentChildren }) {
  const [menu, setMenu] = useState(false);
  const r = route.value;
  const site = currentSite.value;
  const n = t.value.nav;
  useFinderKey();
  // Any navigation closes the menu
  useEffect(() => setMenu(false), [r]);

  return (
    <div class={menu ? 'shell menu-open' : 'shell'}>
      <button type="button" class="skip" onClick={() => document.getElementById('main')?.focus()}>
        {n.skip}
      </button>
      <div class="topbar">
        <IconButton icon={menu ? 'close' : 'menu'} label={n.menu} onClick={() => setMenu(!menu)} />
        <span class="topbar-title">{site?.name}</span>
        <span class="topbar-end">
          <LiveTopbar />
          <IconButton icon="search" label={t.value.shell.find} onClick={() => (findOpen.value = true)} />
        </span>
      </div>
      <aside class="sidebar">
        <div class="brand">
          <Mark />
          <span>Popbell</span>
          {me.value?.demo && <span class="tag">{n.demo}</span>}
        </div>
        <SiteSwitcher />
        <button type="button" class="find-open" onClick={() => (findOpen.value = true)}>
          <Icon name="search" size={16} />
          {t.value.shell.find}
          <kbd>{MAC ? '⌘ K' : 'Ctrl K'}</kbd>
        </button>
        {site && (
          <nav class="nav" aria-label={site.name}>
            {GROUPS.map(({ name, entries }) => {
              const open = entries.filter(({ page }) => mayOpen(page));
              if (!open.length) return null;
              return (
                <>
                  {name && <p class="nav-group">{t.value.shell.groups[name]}</p>}
                  {open.map((entry) => (
                    <SiteLink key={entry.page} site={site} active={r.page === entry.page} {...entry} />
                  ))}
                </>
              );
            })}
          </nav>
        )}
        <nav class="nav nav-global" aria-label={n.global}>
          {can('manage') && (
            <>
              <NavLink href="#/model" active={r.page === 'model'} icon="model">
                {n.model}
              </NavLink>
              <NavLink href="#/team" active={r.page === 'team'} icon="team">
                {n.team}
              </NavLink>
              <NavLink href="#/keys" active={r.page === 'keys'} icon="key">
                {n.keys}
              </NavLink>
            </>
          )}
          {extension.value.pages
            ?.filter(({ duty }) => can(duty))
            .map(({ name, title, icon }) => (
              <NavLink
                key={name}
                href={`#/extension/${name}`}
                active={r.page === 'extension' && r.name === name}
                icon={icon}
              >
                {title[lang.value]}
              </NavLink>
            ))}
          {extensionFailed.value && <p class="nav-note">{t.value.shell.extensionFailed}</p>}
          {me.value?.extensionProblem && (
            <p class="nav-note">{t.value.shell.extensionProblem[me.value.extensionProblem]}</p>
          )}
        </nav>
        <Who />
      </aside>
      {menu && (
        <button
          type="button"
          class="scrim"
          aria-label={t.value.common.close}
          onClick={() => setMenu(false)}
        />
      )}
      <main id="main" tabIndex={-1}>
        {me.value?.trial && (
          <div class="trial-note">
            <TrialNote />
          </div>
        )}
        {children}
      </main>
      {tryOpen.value && site && <TryDialog site={site} onClose={() => (tryOpen.value = false)} />}
      {findOpen.value && site && <Finder site={site} />}
    </div>
  );
}

function TrialNote() {
  const s = t.value.shell.trial;
  return (
    <Notice tone="info" action={<a href={lang.value === 'zh' ? '/zh.html#install' : '/#install'}>{s.own}</a>}>
      {s.note}
    </Notice>
  );
}

function SiteLink({ site, page, icon, count, active }: Entry & { site: AdminSite; active: boolean }) {
  const n = t.value.nav;
  if (page === 'live') return <LiveNav>{n.live}</LiveNav>;
  const hints: Partial<Record<SitePage, string>> = n.hints;
  const number = count ? site.stats[count] : 0;
  return (
    <NavLink href={sitePath(site.id, page)} active={active} icon={icon} hint={hints[page]}>
      {n[page]}
      {number > 0 && <span class="count">{number > 99 ? '99+' : number}</span>}
    </NavLink>
  );
}

/** The signed-in person, with what belongs to them rather than to a website. */
function Who() {
  const { open, setOpen, box } = usePopup();
  const r = route.value;
  useEffect(() => setOpen(false), [r]);
  const user = me.value?.user;
  if (!user) return null;
  const s = t.value.shell;
  const a = t.value.account;
  const name = user.name || user.login;
  return (
    <div class="who" ref={box}>
      {open && (
        <div class="popup">
          <a href="#/account">
            <Icon name="user" size={16} />
            {t.value.nav.account}
          </a>
          <hr />
          <div class="popup-row">
            {s.language}
            <Segmented
              label={s.language}
              value={lang.value}
              options={[
                { value: 'zh', label: '中文' },
                { value: 'en', label: 'EN' },
              ]}
              onChange={setLang}
            />
          </div>
          <div class="popup-row">
            {s.theme}
            <Segmented
              label={s.theme}
              value={theme.value}
              options={(['auto', 'light', 'dark'] as const).map((value) => ({
                value,
                label: a.themes[value],
              }))}
              onChange={setTheme}
            />
          </div>
          <hr />
          <button type="button" onClick={signOut}>
            <Icon name="logout" size={16} />
            {a.logout}
          </button>
        </div>
      )}
      <button type="button" aria-expanded={open} title={s.you} onClick={() => setOpen(!open)}>
        <span class="avatar" aria-hidden="true">
          {[...name][0]?.toUpperCase()}
        </span>
        <span class="switcher-text">
          <strong>{name}</strong>
          <small>{t.value.team.roles[user.role]}</small>
        </span>
        <Icon name="more" size={16} />
      </button>
    </div>
  );
}

/** Closes on a click elsewhere and with Escape. */
function usePopup() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      box.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    };
    addEventListener('pointerdown', onPointer);
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('pointerdown', onPointer);
      removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, box };
}

/** The hash belongs to the router, so the link moves the focus itself. */
function NavLink(props: {
  href: string;
  active: boolean;
  icon: IconName;
  /** What a name of our own stands for. */
  hint?: string;
  children: ComponentChildren;
}) {
  return (
    <a class="nav-link" href={props.href} title={props.hint} aria-current={props.active ? 'page' : undefined}>
      <Icon name={props.icon} />
      {props.children}
    </a>
  );
}

function SiteSwitcher() {
  const { open, setOpen, box } = usePopup();
  const site = currentSite.value;
  const n = t.value.nav;
  if (!site) return null;
  const page = 'siteId' in route.value ? route.value.page : 'overview';
  return (
    <div class="switcher" ref={box}>
      <button type="button" aria-expanded={open} title={n.switchSite} onClick={() => setOpen(!open)}>
        <span class="switcher-text">
          <strong>{site.name}</strong>
          <small>{hostOf(site.baseUrl)}</small>
        </span>
        <Icon name="down" size={16} />
      </button>
      {open && (
        <div class="switcher-list">
          {sites.value.map((s) => (
            <button
              type="button"
              key={s.id}
              aria-current={s.id === site.id ? 'true' : undefined}
              onClick={() => {
                setOpen(false);
                navigate(sitePath(s.id, page));
              }}
            >
              <span class="switcher-text">
                <strong>{s.name}</strong>
                <small>{hostOf(s.baseUrl)}</small>
              </span>
              {s.id === site.id && <Icon name="check" size={16} />}
            </button>
          ))}
          {can('manage') && (
            <a href="#/new-site">
              <Icon name="plus" size={16} />
              {n.addSite}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
