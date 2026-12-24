import type { Source } from '../../shared/api.ts';
import type { Turn } from '../conversation.ts';
import {
  canHover,
  dots,
  fade,
  h,
  icon,
  iconButton,
  listen,
  reducedMotion,
  safe,
  textButton,
} from '../dom.ts';
import { langOf, t, uiLang } from '../i18n.ts';
import { copyFrom } from '../patch.ts';
import { mergeSources } from '../sources.ts';
import { type App, pageLabel, samePage } from '../state.ts';
import { type AnswerView, createAnswer, unfolds } from './answer.ts';
import { createPreview } from './preview.ts';
import { createNotice, createStaffMessage } from './staff.ts';

/** A message to staff that is on its way for longer than this gets a sign that says so. */
const SENDING_MS = 1000;

interface Row {
  el: HTMLElement;
  where?: HTMLElement;
  answer?: AnswerView;
  update?(): void;
  /** Nobody sees it: no timers until the next update(). */
  rest?(): void;
}

export interface Messages {
  readonly el: HTMLElement;
  /** Brings the list in line with the conversation and the current page. */
  update(): void;
  visibleText(): string;
  /** Scrolls so that the newest question is at the top, or the end is visible. */
  follow(): void;
  restoreScroll(): void;
  /** Nobody sees the list: no timers until the next update(). */
  rest(): void;
}

/** `layer` hosts the citation preview and the jump button, `foot` is what the button sits on. */
export function createMessages(
  app: App,
  layer: HTMLElement,
  foot: HTMLElement,
  openContact: () => void,
): Messages {
  const turns = h('div');
  const welcome = h('div');
  const tail = h('div');
  const list = h(
    'div',
    { class: 'list', role: 'log', 'aria-live': 'off', 'aria-label': t.panel, tabindex: '0' },
    welcome,
    turns,
    tail,
  );
  const toLatest = () => {
    following = false;
    list.scrollTo({ top: bottom(), behavior: reducedMotion() ? 'auto' : 'smooth' });
  };
  const jump = iconButton('down', t.latest, toLatest, 'jump');
  jump.hidden = true;
  foot.append(jump);
  const rows = new Map<string, Row>();
  const preview = createPreview(app, layer);
  let following = true;
  let ownScroll = 0;
  let height = 0;
  let frame = 0;
  let last = 0;
  let tailKey = '';
  let welcomeKey = '';

  const bottom = () => list.scrollHeight - list.clientHeight;
  /** The end of the conversation is about a person, not an answer. */
  const withPerson = () => {
    const newest = app.chat.turns[app.chat.turns.length - 1];
    return !!app.human.state || newest?.mode === 'human' || newest?.mode === 'notice';
  };
  /** Room for a few lines only: the window has given way to a passage, or the keyboard is open. */
  const isLow = () => list.clientHeight < 200;
  /**
   * Reading an answer starts at the question, so following stops once that has reached the top. Where the question
   * would take all the room, reading starts at the answer.
   */
  const goal = () => {
    if (withPerson()) return bottom();
    const start = app.chat.turns.filter((turn) => turn.role === 'user' || isLow()).pop();
    const row = start && rows.get(start.key);
    return Math.max(0, Math.min(bottom(), row ? (row.where ?? row.el).offsetTop - 14 : 0));
  };
  const setScroll = (top: number) => {
    list.scrollTop = top;
    ownScroll = list.scrollTop;
  };
  /** The button would cover the few lines that there are. */
  const updateJump = () => {
    jump.hidden = isLow() || bottom() - list.scrollTop < 160;
  };

  const tick = safe((now: number) => {
    const elapsed = Math.min(100, now - last);
    last = now;
    let more = false;
    for (const row of rows.values()) if (row.answer?.frame(elapsed)) more = true;
    if (following) {
      const distance = goal() - list.scrollTop;
      if (Math.abs(distance) > 1) {
        setScroll(list.scrollTop + (reducedMotion() ? distance : distance * (1 - Math.exp(-elapsed / 90))));
        more ||= Math.abs(goal() - list.scrollTop) > 1 && Math.abs(distance) > 1.5;
      }
    }
    updateJump();
    if (more) frame = requestAnimationFrame(tick);
    else {
      frame = 0;
      updateTail();
    }
  });
  const run = () => {
    if (frame) return;
    last = performance.now() - 16;
    frame = requestAnimationFrame(tick);
  };

  listen(
    list,
    'scroll',
    () => {
      // A list that became taller or shorter moves by itself. That is not the visitor scrolling away.
      const resized = list.clientHeight !== height;
      height = list.clientHeight;
      if (!resized && Math.abs(list.scrollTop - ownScroll) > 2)
        following = Math.abs(goal() - list.scrollTop) < 8;
      app.ui.scroll = list.scrollTop;
      updateJump();
      preview.hide();
    },
    { passive: true },
  );
  // The keyboard of a phone or the line about a person takes its space from the list.
  new ResizeObserver(() => {
    updateJump();
    if (following) run();
  }).observe(list);

  const sourceAt = (target: EventTarget | null): [HTMLElement, Source] | null => {
    const el = (target as Element | null)?.closest?.<HTMLElement>('[data-n]');
    const row = el && Array.from(rows.values()).find((r) => r.el.contains(el));
    const turn = row && app.chat.turns.find((x) => rows.get(x.key) === row);
    const source = turn && mergeSources(turn.sources ?? [], turn.text).get(Number(el!.dataset.n));
    return source ? [el!, source] : null;
  };
  listen(list, 'click', (event: MouseEvent) => {
    const target = event.target as Element;
    const copy = target.closest<HTMLElement>('[data-copy]');
    if (copy) return copyFrom(copy, copy.closest('.code')!.querySelector('pre')!.textContent!);
    const hit = sourceAt(target);
    if (!hit || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const [el, source] = hit;
    // A finger has no hover: the first tap on a number shows what is behind it.
    if (!canHover() && el.classList.contains('cite')) preview.toggle(el, source);
    else if (unfolds(app, source)) preview.show(el, source);
    else {
      preview.hide();
      if (!app.openSource(source)) preview.show(el, source, true);
    }
  });
  listen(list, 'mouseover focusin', (event: Event) => {
    // Whoever writes into a card below the answer wants to see that field.
    if ((event.target as Element).matches('.field:focus')) following = false;
    if (event.type === 'mouseover' && !canHover()) return;
    const hit = sourceAt(event.target);
    if (!hit?.[0].classList.contains('cite')) return;
    if (event.type === 'mouseover' || hit[0].matches(':focus-visible')) preview.show(...hit);
  });
  listen(list, 'mouseout focusout', () => preview.hideSoon());

  const suggestionRows = (items: string[]) =>
    h(
      'ul',
      { class: 'rows' },
      ...items.map((text) =>
        h(
          'li',
          {},
          textButton('row', () => app.ask(text), h('span', { dir: 'auto' }, text), icon('right')),
        ),
      ),
    );

  const updateWelcome = () => {
    const { appearance } = app.config;
    const show = app.chat.turns.length === 0 && !app.human.state;
    const key = show ? JSON.stringify([app.suggestions, app.page.label]) : '';
    if (key === welcomeKey) return;
    const refreshed = welcomeKey !== '' && show;
    welcomeKey = key;
    welcome.replaceChildren();
    if (!show) return;
    const page = app.suggestions.filter((s) => s.kind !== 'starter').map((s) => s.text);
    const starters = app.suggestions.filter((s) => s.kind === 'starter').map((s) => s.text);
    welcome.append(
      h(
        'div',
        { class: 'hello' },
        h('h3', {}, appearance.welcome || t.greeting),
        h('p', {}, appearance.subtitle || t.intro),
      ),
    );
    const groups = h('div');
    if (page.length) groups.append(h('p', { class: 'label' }, t.aboutPage), suggestionRows(page));
    if (starters.length) groups.append(h('p', { class: 'label' }, t.popular), suggestionRows(starters));
    welcome.append(groups);
    if (refreshed) fade(groups, 'translateY(6px)');
  };

  /** Below the newest answer: follow-ups, or questions about the page the visitor has moved on to. */
  function updateTail(): void {
    const newest = app.chat.turns[app.chat.turns.length - 1];
    const idle =
      newest?.role === 'assistant' &&
      newest.status !== 'streaming' &&
      newest.status !== 'error' &&
      !withPerson();
    const moved = idle && !samePage(newest.pageUrl, app.page.url);
    const asked = new Set(app.chat.turns.map((turn) => turn.text));
    const items = !idle
      ? []
      : (moved
          ? app.suggestions.filter((s) => s.kind !== 'starter').map((s) => s.text)
          : (newest.followups ?? [])
        )
          .filter((text) => !asked.has(text))
          .slice(0, 3);
    const key = items.length ? JSON.stringify([moved, items]) : '';
    if (key === tailKey) return;
    tailKey = key;
    tail.replaceChildren();
    if (!items.length) return;
    if (moved) tail.append(where(app.page.label));
    tail.append(suggestionRows(items));
    fade(tail, 'translateY(6px)');
    updateJump();
  }

  const where = (label: string) => h('div', { class: 'where' }, h('span', { dir: 'auto' }, label));

  const createRow = (turn: Turn): Row => {
    if (turn.mode === 'human') return createStaffMessage(app, turn);
    if (turn.mode === 'notice') return { el: createNotice(app, turn, openContact) };
    if (turn.role === 'assistant') {
      const answer = createAnswer(app, turn, openContact);
      return { el: answer.el, answer, update: answer.update, rest: answer.rest };
    }
    const quote = turn.quote ?? app.ui.quotes?.[turn.id];
    const el = h(
      'div',
      { class: 'q', dir: 'auto', lang: langOf(turn.text, turn.lang) },
      h('span', { class: 'sr', dir: 'ltr', lang: uiLang }, `${t.you}: `),
      quote && h('div', { class: 'q-quote', dir: 'auto' }, quote),
      turn.text,
    );
    const again = textButton('', () => app.resend(turn), t.retry);
    const problem = h('p', { class: 'note' }, t.notSent, again);
    // Beside the message, where it moves nothing when it comes and goes.
    const sending = dots('beside');
    sending.hidden = true;
    el.append(problem, sending);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rest = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const update = () => {
      const { delivery } = turn;
      if (delivery !== 'sending') {
        rest();
        sending.hidden = true;
      } else if (sending.hidden && !document.hidden)
        timer ??= setTimeout(() => {
          sending.hidden = false;
          app.announce(t.sendingMessage);
        }, SENDING_MS);
      // A message that is just being sent looks at first as if it had arrived: it nearly always does.
      problem.hidden = !delivery || delivery === 'sending';
      again.hidden = delivery !== 'failed';
    };
    update();
    return { el, update, rest };
  };

  return {
    el: list,
    visibleText: () => {
      const turn = app.chat.turns.find((x) => x.status === 'streaming');
      return (turn && rows.get(turn.key)?.answer?.visibleText()) ?? '';
    },
    update() {
      const { turns: items } = app.chat;
      const present = new Set(items.map((turn) => turn.key));
      for (const [key, row] of rows) {
        if (present.has(key)) continue;
        row.rest?.();
        row.el.remove();
        row.where?.remove();
        rows.delete(key);
      }
      const pages = items.filter((turn) => turn.role === 'user').map((turn) => turn.pageUrl);
      const travelled =
        pages.some((url) => !samePage(url, pages[0]!)) || (pages[0] && !samePage(pages[0], app.page.url));
      let previous: string | null | undefined;
      let anchor: ChildNode | null = turns.firstChild;
      const place = (el: HTMLElement) => {
        if (el === anchor) anchor = el.nextSibling;
        else turns.insertBefore(el, anchor);
      };
      for (const turn of items) {
        let row = rows.get(turn.key);
        if (!row) {
          row = createRow(turn);
          rows.set(turn.key, row);
        } else row.update?.();
        if (turn.role === 'user') {
          const label = turn.pageTitle && pageLabel(turn.pageTitle, app.config.siteName);
          const wanted = travelled && label && (previous === undefined || !samePage(previous, turn.pageUrl));
          previous = turn.pageUrl;
          if (wanted && !row.where) row.where = where(label);
          else if (!wanted && row.where) {
            if (row.where === anchor) anchor = anchor.nextSibling;
            row.where.remove();
            row.where = undefined;
          }
          if (row.where) place(row.where);
        }
        place(row.el);
      }
      updateWelcome();
      if (app.chat.busy || app.human.state) updateTail();
      run();
    },
    follow() {
      following = true;
      run();
    },
    restoreScroll() {
      const saved = app.ui.scroll;
      const person = !!app.human.state;
      following = app.chat.busy || person;
      setScroll(person ? goal() : (saved ?? goal()));
      updateJump();
    },
    rest() {
      for (const row of rows.values()) row.rest?.();
    },
  };
}
