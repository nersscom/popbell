import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { extension } from '../lib/extension.ts';
import { useDebounced, useLoad } from '../lib/hooks.ts';
import { navigate, type SitePage, sitePath } from '../lib/router.ts';
import { findSections, isNamed } from '../lib/sections.ts';
import { can, findOpen, lang, mayOpen, tryOut } from '../lib/store.ts';
import { plainAnswer } from './Answer.tsx';
import { Icon, type IconName } from './Icon.tsx';
import { Dialog } from './overlays.tsx';

interface Hit {
  key: string;
  group: string;
  icon: IconName;
  title: string;
  note?: string;
  run: () => void;
}

const PAGES: [SitePage, IconName][] = [
  ['overview', 'overview'],
  ['live', 'headset'],
  ['conversations', 'chat'],
  ['leads', 'tag'],
  ['messages', 'inbox'],
  ['prep', 'prep'],
  ['knowledge', 'book'],
  ['gaps', 'question'],
  ['appearance', 'palette'],
  ['channels', 'channels'],
  ['settings', 'gear'],
];
type NamedPage = Exclude<SitePage, 'setup'>;
const SERVER: ['model' | 'team' | 'keys' | 'account', IconName][] = [
  ['model', 'model'],
  ['team', 'team'],
  ['keys', 'key'],
  ['account', 'user'],
];

/** Opens from anywhere with Ctrl or Command and K. */
export function useFinderKey(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        findOpen.value = !findOpen.value;
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
}

/** One field for pages of the console, entries of the knowledge base, and a question to the assistant. */
export function Finder({ site }: { site: AdminSite }) {
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const s = t.value.shell;
  const n = t.value.nav;
  const typed = text.trim();
  const q = useDebounced(typed, 160);
  const close = () => {
    findOpen.value = false;
  };
  const go = (href: string) => () => navigate(href);

  const found = useLoad<{ q: string; hits: Hit[] }>(
    async (signal) => {
      if (!q || !can('knowledge')) return { q, hits: [] };
      const [docs, faqs] = await Promise.all([
        api.documents(site.id, { q, limit: 6 }, signal),
        api.faqs(site.id, signal),
      ]);
      const needle = q.toLowerCase();
      const matching = faqs
        .filter((faq) => [faq.question, ...faq.variants].some((v) => v.toLowerCase().includes(needle)))
        .slice(0, 6);
      return {
        q,
        hits: [
          ...matching.map(
            (faq): Hit => ({
              key: faq.id,
              group: s.faqs,
              icon: 'question',
              title: faq.question,
              note: plainAnswer(faq.answer),
              run: go(sitePath(site.id, 'knowledge', 'faq', faq.id)),
            }),
          ),
          ...docs.items.map(
            (doc): Hit => ({
              key: doc.id,
              group: s.documents,
              icon: 'book',
              title: doc.title,
              note: doc.url ? pageName(doc.url, site.baseUrl) : undefined,
              run: go(sitePath(site.id, 'knowledge', 'doc', doc.id)),
            }),
          ),
        ],
      };
    },
    [q, site.id],
  );

  const pages: Hit[] = [
    ...PAGES.filter(([page]) => mayOpen(page) && isNamed(page as NamedPage, typed)).map(
      ([page, icon]): Hit => ({
        key: page,
        group: s.goTo,
        icon,
        title: n[page as NamedPage],
        run: go(sitePath(site.id, page)),
      }),
    ),
    ...SERVER.filter(([page]) => mayOpen(page) && isNamed(page, typed)).map(
      ([page, icon]): Hit => ({ key: page, group: s.goTo, icon, title: n[page], run: go(`#/${page}`) }),
    ),
    ...(extension.value.pages ?? [])
      .filter(
        ({ duty, title }) =>
          can(duty) && Object.values(title).some((v) => v.toLowerCase().includes(typed.toLowerCase())),
      )
      .map(({ name, title, icon }): Hit => {
        const href = `#/extension/${name}`;
        return { key: href, group: s.goTo, icon, title: title[lang.value], run: go(href) };
      }),
  ];
  const sections = findSections(typed, lang.value, extension.value.settings)
    .filter(({ page }) => mayOpen(page))
    .map(
      ({ page, rest, title, label }): Hit => ({
        key: `${page}/${rest.join('/')}`,
        group: s.goTo,
        icon: page === 'settings' ? 'gear' : 'channels',
        title: `${n[page]} › ${title}`,
        note: label,
        run: go(sitePath(site.id, page, ...rest)),
      }),
    );
  const trial: Hit = {
    key: 'try',
    group: '',
    icon: 'chat',
    title: typed ? s.tryThis(typed) : t.value.attempt.open,
    note: s.tryHint,
    run: () => tryOut(typed),
  };
  const entries = typed ? (found.data?.hits ?? []) : [];
  const places = typed ? [...pages.slice(0, 4), ...sections.slice(0, 6)] : pages;
  const hits = [...places, ...entries];
  // A question goes first once it reads like one; a word more likely names a page or a part of it.
  const asks = /[?？]$/.test(typed) || (typed.length > 5 && !places.length);
  const all = asks || !hits.length ? [trial, ...hits] : [...hits, trial];
  const current = Math.min(active, all.length - 1);

  useEffect(() => setActive(0), [typed]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const choose = (hit: Hit | undefined) => {
    if (!hit) return;
    close();
    hit.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // An input method uses these keys itself.
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') setActive((current + 1) % all.length);
    else if (e.key === 'ArrowUp') setActive((current - 1 + all.length) % all.length);
    else if (e.key === 'Enter') choose(all[current]);
    else return;
    e.preventDefault();
  };

  return (
    <Dialog title={s.findTitle} kind="find" onClose={close}>
      <div class="find-field">
        <Icon name="search" size={18} />
        <input
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="find-list"
          aria-activedescendant={`find-${current}`}
          aria-label={s.findTitle}
          autoFocus
          placeholder={s.findPlaceholder}
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        {found.loading && typed && <span class="spinner" aria-hidden="true" />}
      </div>
      <div class="find-list" id="find-list" role="listbox" ref={list}>
        {all.map((hit, i) => (
          <>
            {hit.group && hit.group !== all[i - 1]?.group && (
              <div class="find-group" role="presentation" key={hit.group}>
                {hit.group}
              </div>
            )}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the field above handles the keys */}
            <div
              key={hit.key}
              id={`find-${i}`}
              class={hit.key === 'try' ? 'find-try' : undefined}
              role="option"
              tabIndex={-1}
              aria-selected={i === current}
              onPointerMove={() => i !== current && setActive(i)}
              onClick={() => choose(hit)}
            >
              <Icon name={hit.icon} size={17} />
              <span class="find-text">
                <span>{hit.title}</span>
                {hit.note && <small>{hit.note}</small>}
              </span>
              {i === current && <Icon name="enter" size={15} class="find-enter" />}
            </div>
          </>
        ))}
      </div>
      <p class="find-keys">{s.keys}</p>
    </Dialog>
  );
}
