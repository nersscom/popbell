import { DOCK_WIDTH, type Dock } from '../dock.ts';
import {
  canHover,
  fade,
  h,
  type IconName,
  icon,
  iconButton,
  listen,
  safe,
  setLabel,
  textButton,
} from '../dom.ts';
import { fill, t, uiLang } from '../i18n.ts';
import { type App, isPhone } from '../state.ts';
import { createComposer } from './composer.ts';
import { createContact } from './contact.ts';
import { createMessages } from './messages.ts';
import { createStrip } from './strip.ts';

export interface Panel {
  readonly el: HTMLElement;
  /** On the screen and not on its way out. */
  readonly isOpen: boolean;
  /** Conversation, suggestions or page changed. */
  update(): void;
  /** Shows the panel. `instant` skips the transition: it was open on the previous page. */
  show(instant: boolean): void;
  hide(): void;
  /** Shows the panel the way the visitor chose, as far as the window has room for it. */
  fit(): void;
  /** Shows the panel in one of the three ways, from now on. */
  setView(view: View): void;
  /** Uncovers the marked parts of the page: the window gives up height until it is used again. */
  uncover(parts: DOMRect[]): void;
  setQuote(quote: string | undefined): void;
  /** Opens the contact form. `intro` says why the visitor sees it. */
  contact(intro?: string): void;
  /** One line above the question field, for a moment. */
  toast(text: string): void;
  /** Puts a question into the field without sending it. */
  draft(text: string): void;
  /** Keeps a question that was just asked, and its answer, in view. */
  follow(): void;
  /** Puts the keyboard into the window. */
  focus(): void;
  /** Puts scroll position back after the element was moved in the DOM. */
  restore(): void;
}

/** Only in Chromium so far. */
interface Watcher {
  onclose: (() => void) | null;
  destroy(): void;
}
declare global {
  interface Window {
    CloseWatcher?: new () => Watcher;
  }
}

const OPEN_FROM = 'translateY(12px) scale(.98)';
export const VIEWS = ['small', 'wide', 'side'] as const;
export type View = (typeof VIEWS)[number];
/** Between the window and a passage of the page, and the least height at which the window can still be read. */
const GAP = 14;
const LOWEST = 210;
/** For further passages it gives up less, so that the answer can still be read. */
const READABLE = 260;

/** On a website a window in front of the page. On the chat page (`app.host`) the panel is the page. */
export function createPanel(app: App, dock: Dock): Panel {
  const { host } = app;
  const closable = !host || host.closable;
  const title = app.config.appearance.title || app.config.siteName;
  const pageName = h('span', { dir: 'auto' });
  const now = h('div', { class: 'now' }, icon('page'), t.onPage, pageName);
  /** On the chat page anybody can sign the visitor in with a link, so they have to see who they are. */
  const who = h('div', { class: 'who' });
  const item = (name: IconName, label: string, action: () => void, role = 'menuitem') => {
    const select = () => {
      openMenu(false);
      action();
    };
    const button = textButton('', select, icon(name), label);
    button.setAttribute('role', role);
    return button;
  };
  const restart = item('plus', t.newChat, () => confirmRestart());
  const talk = item('person', t.talk, () => app.talk());
  const items = h('div', {}, restart, talk);
  if (app.config.handoff.enabled) items.append(item('mail', t.leaveMessage, () => openContact()));
  const { languages } = app;
  if (languages.length) items.append(item('globe', t.language, () => openMenu(true, true)));
  /** Takes the place of the others in the same menu. */
  const choices = h(
    'div',
    { role: 'group', 'aria-label': t.language },
    ...languages.map(({ code, name }) => {
      const button = item('check', name, () => app.choose(code), 'menuitemradio');
      button.lang = code;
      button.setAttribute('aria-checked', String(code === uiLang));
      return button;
    }),
  );
  const menu = h('div', { class: 'menu', role: 'menu', hidden: true }, items, choices);
  /** Those that can be seen. */
  const menuItems = () => Array.from(menu.querySelectorAll('button')).filter((x) => x.offsetWidth > 0);
  const more = iconButton('more', t.menu, () => openMenu(!!menu.hidden));
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  const size = iconButton('wide', t.wide, () => setView(current === 'small' ? 'wide' : 'small'), 'size');
  const side = iconButton('side', t.side, () => setView(current === 'side' ? 'small' : 'side'), 'size');
  const head = h(
    'header',
    { class: 'head' },
    h('div', { class: 'head-t' }, h(host ? 'h1' : 'h2', {}, title), now, who),
    more,
    !host && size,
    !host && side,
    closable && iconButton('close', t.close, () => app.close()),
    menu,
  );

  const el = h(host ? 'main' : 'section', {
    class: host ? 'panel page' : 'panel',
    role: !host && 'dialog',
    'aria-label': `${title} · ${t.panel}`,
    tabindex: '-1',
    hidden: true,
  });
  el.style.setProperty('--dock', DOCK_WIDTH);
  const composer = createComposer(app, () => app.chat.stop(messages.visibleText()));
  const messages = createMessages(app, el, composer.el, () => openContact());
  const focusComposer = () => canHover() && composer.focus();
  /** A phone would cover the conversation with its keyboard. */
  const focusPanel = () => (canHover() ? composer.focus() : el.focus({ preventScroll: true }));
  const strip = createStrip(app, focusComposer);
  el.append(head, strip.el, messages.el, composer.el);
  /** A sheet or view on top of the conversation. Only one at a time. */
  let over: HTMLElement | null = null;
  let closing: Animation | null = null;

  const setOver = (next: HTMLElement | null, focus = true) => {
    over?.remove();
    over = next;
    for (const part of [head, strip.el, messages.el, composer.el]) part.inert = !!next;
    if (next) el.append(next);
    else if (focus) focusPanel();
  };

  function openMenu(isOpen: boolean, choose = false): void {
    menu.hidden = !isOpen;
    items.hidden = choose;
    choices.hidden = !choose;
    more.setAttribute('aria-expanded', String(isOpen));
    if (!isOpen) return;
    restart.hidden = app.chat.turns.length === 0;
    talk.hidden = !app.canTalk;
    fade(menu, 'translateY(-4px)', 150);
    (menuItems().find((x) => x.matches('[aria-checked=true]')) ?? menuItems()[0])?.focus();
  }

  function openContact(intro = t.contactIntro): void {
    const question = app.chat.turns.filter((turn) => turn.role === 'user').pop()?.text ?? '';
    const view = createContact(app, question, intro, () => setOver(null));
    setOver(view);
    fade(view, 'translateX(16px)');
    view.querySelector('input')!.focus();
  }

  function confirmRestart(): void {
    const start = async () => {
      setOver(null);
      await app.startOver();
    };
    const cancel = textButton('btn', () => setOver(null), t.cancel);
    const sheet = h(
      'div',
      { class: 'sheet', role: 'alertdialog', 'aria-label': t.newChatConfirm },
      h('h3', {}, t.newChatConfirm),
      h('p', {}, t.newChatText),
      h('div', { class: 'opts' }, cancel, textButton('btn main', start, t.delete)),
    );
    const veil = h(
      'div',
      { class: 'veil', onclick: (event: Event) => event.target === veil && setOver(null) },
      sheet,
    );
    setOver(veil);
    fade(veil);
    fade(sheet, 'translateY(14px)');
    cancel.focus();
  }

  function setView(name: View): void {
    app.ui.view = name;
    app.save();
    rise();
    fit();
  }

  /** Where the window stood before it gave up height for a passage of the page. */
  let before: DOMRect | null = null;

  function uncover(parts: DOMRect[]): void {
    if (host || el.hidden || closing || current === 'side' || isPhone()) return;
    const own = before ?? el.getBoundingClientRect();
    rise();
    // The page has scrolled to the first part. The others count as far as the window can leave them free.
    const lowest = own.bottom - GAP - READABLE;
    const covered = parts.filter(
      (part, i) =>
        (!i || part.bottom <= lowest) &&
        part.right > own.left &&
        part.left < own.right &&
        part.bottom > own.top &&
        part.top < own.bottom,
    );
    if (!covered.length) return;
    const top = Math.min(...covered.map((part) => part.top));
    const below = own.bottom - Math.max(...covered.map((part) => part.bottom)) - GAP;
    const above = top - GAP - 16;
    before = own;
    if (below >= LOWEST || below >= above) el.style.height = `${Math.max(LOWEST, below)}px`;
    else {
      el.style.height = `${Math.max(LOWEST, Math.min(own.height, above))}px`;
      el.style.bottom = `${innerHeight - top + GAP}px`;
    }
  }

  /** Back to the full height. */
  function rise(): void {
    if (before) el.style.height = el.style.bottom = '';
    before = null;
  }

  /** The view on the screen. */
  let current: View = 'small';
  const away = () => `translateX(${app.config.appearance.position === 'left' ? '-' : ''}100%)`;

  /** `loading`: the sidebar was open on the previous page. */
  function fit(animate = true, loading = false): void {
    // On its way out, it has already given the room back.
    if (host || el.hidden || closing) return;
    let next: View = app.ui.view ?? app.config.appearance.view ?? 'small';
    if (next === 'side') {
      // The page is narrowed once, before the panel slides in: the slide itself stays smooth on any page.
      if (!dock.take(loading)) next = 'small';
    } else dock.release();
    side.hidden = !dock.fits;
    if (next === current) return;
    const beside = next === 'side' || current === 'side';
    current = next;
    // A window that turns into a sidebar must not stretch across the page.
    if (beside) el.classList.remove('sized');
    el.classList.toggle('wide', next === 'wide');
    el.classList.toggle('side', next === 'side');
    showView();
    if (!animate || !beside) return;
    fade(el, next === 'side' ? away() : OPEN_FROM);
    settle();
  }

  /** What the two buttons lead to from here. */
  function showView(): void {
    const other = current === 'small' ? 'wide' : 'small';
    size.replaceChildren(icon(other));
    setLabel(size, t[other]);
    side.setAttribute('aria-pressed', String(current === 'side'));
  }
  showView();

  /** From now on, changes between the small and the large window are animated. */
  const settle = () => setTimeout(() => el.classList.toggle('sized', !el.hidden && current !== 'side'), 300);

  listen(el, 'click', (event: Event) => {
    const target = event.target as Element;
    if (!menu.contains(target) && !more.contains(target)) openMenu(false);
    // A click on another source finds a passage that may lie elsewhere. Any other click is about the conversation.
    if (!target.closest('.src,.cite')) rise();
  });
  /** Closes what is on top. */
  function stepBack(): void {
    if (!menu.hidden) {
      openMenu(false);
      more.focus();
    } else if (over) setOver(null);
    else if (closable) app.close();
  }

  /** On a phone the window looks like a page of its own, so the Back button of Android leads out of it. */
  let watcher: Watcher | null = null;
  function watchBack(): void {
    watcher?.destroy();
    watcher = null;
    if (host || !isPhone() || !window.CloseWatcher) return;
    watcher = new window.CloseWatcher();
    // Each one works once.
    watcher.onclose = safe(() => {
      stepBack();
      if (!el.hidden && !closing) watchBack();
    });
  }
  listen(el, 'keydown', (event: KeyboardEvent) => {
    if (event.isComposing) return;
    // The menu goes when the keyboard leaves it.
    if (event.key === 'Tab') openMenu(false);
    if (event.key === 'Escape') {
      event.preventDefault();
      stepBack();
    } else if (!menu.hidden && /^Arrow(Up|Down)$/.test(event.key)) {
      event.preventDefault();
      const all = menuItems();
      const at = all.findIndex((x) => x.matches(':focus'));
      all[(at + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    } else if (event.key === 'Tab' && !host && isPhone()) trapFocus(event);
  });

  /** On a phone the panel covers the page, so the keyboard must not leave it. */
  function trapFocus(event: KeyboardEvent): void {
    const all = Array.from(
      (over ?? el).querySelectorAll<HTMLElement>('button,a[href],input,textarea'),
    ).filter((x) => x.getClientRects().length > 0 && !(x as HTMLButtonElement).disabled);
    const edge = event.shiftKey ? all[0] : all[all.length - 1];
    if (!edge?.matches(':focus')) return;
    event.preventDefault();
    (event.shiftKey ? all[all.length - 1] : all[0])?.focus();
  }

  // overscroll-behavior does nothing where there is nothing to scroll: the swipe would move or reload the page behind
  // the panel.
  let from: Touch | undefined;
  listen(el, 'touchstart', (event: TouchEvent) => (from = event.touches[0]), { passive: true });
  const holdPage = (event: TouchEvent) => {
    const [to, second] = Array.from(event.touches);
    if (!isPhone() || !event.cancelable || !from || !to || second) return;
    const isSideways = Math.abs(to.clientX - from.clientX) > Math.abs(to.clientY - from.clientY);
    for (let at = event.target as Element | null; at; at = at.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(at);
      const [flow, room] = isSideways
        ? [overflowX, at.scrollWidth - at.clientWidth]
        : [overflowY, at.scrollHeight - at.clientHeight];
      if (flow === 'auto' && room > 0) return;
    }
    event.preventDefault();
  };
  listen(el, 'touchmove', holdPage, { passive: false });

  // The on-screen keyboard shrinks the visual viewport, not the layout viewport that position: fixed uses.
  const keyboard = () => {
    const vv = window.visualViewport;
    if (el.hidden) return;
    if (!host) el.setAttribute('aria-modal', String(isPhone()));
    if (!vv || vv.scale > 1.01) return;
    const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
    el.style.setProperty('--vh', `${vv.height / zoom}px`);
    el.style.setProperty('--vt', `${vv.offsetTop / zoom}px`);
    const isUp = innerHeight - vv.height > 120;
    if (el.classList.contains('keys') === isUp) return;
    el.classList.toggle('keys', isUp);
    // The field that the keyboard is for may be behind it now.
    if (isUp) el.querySelector(':focus')?.scrollIntoView({ block: 'nearest' });
  };
  listen(window.visualViewport, 'resize scroll', keyboard);
  listen(document, 'visibilitychange', () => {
    if (document.hidden) messages.rest();
    else if (!el.hidden) messages.update();
  });

  return {
    el,
    get isOpen() {
      return !el.hidden && !closing;
    },
    update() {
      if (pageName.textContent !== app.page.label) {
        const first = !pageName.textContent;
        pageName.textContent = app.page.label;
        if (!first) fade(now, 'translateY(5px)', 260);
      }
      now.hidden = !app.page.label;
      who.hidden = app.user === null;
      who.textContent = app.user ? fill(t.signedInAs, app.user) : t.signedIn;
      more.hidden = !app.config.handoff.enabled && !languages.length && app.chat.turns.length === 0;
      strip.update();
      if (!el.hidden) messages.update();
      composer.update();
    },
    show(instant) {
      closing?.cancel();
      closing = null;
      el.hidden = false;
      keyboard();
      watchBack();
      rise();
      fit(false, instant);
      messages.update();
      messages.restoreScroll();
      if (!instant) {
        fade(el, current === 'side' ? away() : OPEN_FROM);
        focusPanel();
      } else if (host && window.parent === window) focusComposer();
      settle();
    },
    hide() {
      if (el.hidden || closing) return;
      watcher?.destroy();
      openMenu(false);
      if (over) setOver(null, false);
      dock.release();
      el.classList.remove('sized');
      const end = () => {
        el.hidden = true;
        messages.rest();
      };
      closing = fade(el, current === 'side' ? away() : OPEN_FROM, 130, true);
      if (closing) closing.onfinish = end;
      else end();
    },
    fit() {
      rise();
      fit();
    },
    setView,
    uncover,
    setQuote(quote) {
      composer.setQuote(quote);
      if (quote) composer.focus();
    },
    follow() {
      rise();
      messages.follow();
      // The suggestion that was clicked is gone. On a phone, focusing the field would open the keyboard.
      focusComposer();
    },
    contact: openContact,
    toast(text) {
      const line = h('p', { class: 'toast', role: 'status' }, text);
      composer.el.append(line);
      fade(line, 'translateY(6px)');
      setTimeout(() => line.remove(), 5000);
    },
    draft(text) {
      if (over) setOver(null, false);
      composer.write(text);
    },
    focus: focusPanel,
    restore: messages.restoreScroll,
  };
}
