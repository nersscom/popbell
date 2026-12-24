import type { Source } from '../../shared/api.ts';
import type { Turn } from '../conversation.ts';
import { dots, fade, h, icon, iconButton, reducedMotion, textButton } from '../dom.ts';
import { duration, errorText, fill, isDense, langOf, t } from '../i18n.ts';
import { parseMarkdown, plainText } from '../markdown.ts';
import { copyFrom, renderMarkdown } from '../patch.ts';
import { tidy, withPassage } from '../quote.ts';
import { nextLength } from '../reveal.ts';
import { citedSources, mergeSources } from '../sources.ts';
import { type App, pageLabel } from '../state.ts';
import { shownText } from '../translation.ts';
import { createWait, type Phase } from '../wait.ts';
import { createLead, type LeadView } from './lead.ts';
import { createOriginal } from './original.ts';

const VISIBLE_SOURCES = 3;

export interface AnswerView {
  readonly el: HTMLElement;
  /** The part of the text on screen. */
  visibleText(): string;
  update(): void;
  /** Advances the text animation. Returns true while there is more to show. */
  frame(elapsedMs: number): boolean;
  /** Nobody sees it: no timers until the next update(). */
  rest(): void;
}

export function createAnswer(app: App, turn: Turn, openContact: () => void): AnswerView {
  const doing = h('span');
  const status = h('div', { class: 'status', hidden: true }, dots(), h('div', {}, doing));
  const body = h('div', { class: 'md' });
  const original = createOriginal(turn, () => {
    view.update();
    app.announce(plain());
  });
  const plain = () => answerText(turn, original.reading.text);
  /** Wherever the answer ends up, it says who wrote it. The owner's own words are not the model's. */
  const copyOf = () =>
    turn.mode === 'faq' || turn.mode === 'extractive' ? plain() : `${plain()}\n${t.byAi}`;
  const extra = h('div');
  const offer = h('div');
  const el = h('article', { class: 'a', 'aria-label': t.answer }, body, status, original.el, extra, offer);
  // Text that is already there when the view appears was read on an earlier page.
  let shown = turn.text.length;
  let painted = '';
  let finished = '';
  let offered = '';
  let lead: LeadView | null = null;
  let countdown = 0;

  const paint = (live: boolean) => {
    // Not the length of the text: what has arrived and is not shown yet would paint the same words again.
    const { text, lang } = original.reading;
    const key = `${shown} ${live} ${turn.sources?.length} ${lang}`;
    if (key === painted) return;
    painted = key;
    const sources = mergeSources(turn.sources ?? [], turn.text);
    const nodes = parseMarkdown(live ? text.slice(0, shown) : text, {
      live,
      link: (url) => app.link(url, turn.sources ?? []),
      hasSource: (n) => sources.has(n),
    });
    renderMarkdown(body, nodes, sources);
    body.lang = langOf(text, lang);
    body.classList.toggle('live', live);
  };

  const wait = createWait(
    turn,
    () => view.update(),
    (phase) => app.announce(phaseText(app, turn, phase)),
  );
  const contact = textButton('btn', () => openContact(), icon('mail'), t.leaveMessage);

  /** A sign of life until there is text, and wherever the text stops coming. */
  const updateStatus = () => {
    const phase = wait.look();
    const isStalled = phase === 'stalled';
    const last = body.lastElementChild;
    body.classList.toggle('stalled', isStalled);
    // Behind a table or a block of code there is no place in the line.
    body.classList.toggle('under', isStalled && !last?.matches('p,h3,h4,ul,ol'));
    if (!phase || isStalled) {
      // The text takes the place of the sign, and what is below does not move up for it.
      if (!status.hidden && turn.text) body.style.minHeight = `${status.offsetHeight}px`;
      status.hidden = true;
      return;
    }
    const text = phaseText(app, turn, phase);
    if (doing.textContent !== text) {
      const isFirst = !doing.textContent;
      doing.textContent = text;
      if (!isFirst) fade(doing);
    }
    if (phase === 'long' && mayLeave(app)) {
      if (!contact.isConnected) doing.after(contact);
    } else contact.remove();
    status.hidden = false;
  };

  /** Everything below the text appears once the text is complete. */
  const finish = () => {
    const key = `${turn.status} ${turn.rating} ${turn.failure?.code} ${turn.answered}`;
    if (key === finished) return;
    const first = finished === '';
    finished = key;
    clearInterval(countdown);
    body.style.minHeight = '';
    extra.replaceChildren();
    if (turn.status === 'error') extra.append(failure());
    else {
      const sources = listedSources(turn);
      if (sources.length) extra.append(sourceList(app, sources));
      extra.append(actions());
    }
    if (first) fade(extra);
  };

  /** A person can still help when the site has no answer. Not while one is involved already. */
  const updateOffer = (live: boolean) => {
    const { human, canTalk, config } = app;
    if (!lead && turn.offerContact && !live && turn.status !== 'error' && !human.state) {
      lead = createLead(app, turn);
      offered = 'lead';
      offer.replaceChildren(lead.el);
      fade(offer);
    }
    // It stays to say that the contact has arrived. When it was left elsewhere, or somebody has come, it goes.
    if (lead?.sent) return;
    if (lead && turn.offerContact && !human.state) return lead.update();
    lead = null;
    const wanted =
      !live &&
      turn.status !== 'error' &&
      (turn.answered === false || turn.offerHuman) &&
      config.handoff.enabled &&
      !human.state;
    const key = wanted ? `offer ${canTalk}` : '';
    if (key === offered) return;
    offered = key;
    offer.replaceChildren();
    if (!wanted) return;
    offer.append(handoff(app, turn.answered === false, openContact));
    fade(offer);
  };

  const failure = () => {
    const { code, retryAt } = turn.failure ?? { code: 'internal' as const };
    const text = h('p', {}, errorText(code, retryAt));
    const wait = h('p', { class: 'note' });
    const retry = textButton('btn', () => app.retry(turn), t.retry);
    const tick = () => {
      const left = (retryAt ?? 0) - Date.now();
      retry.disabled = left > 0;
      wait.textContent = left > 0 ? fill(t.wait, duration(left)) : '';
      wait.hidden = left <= 0;
      if (left <= 0) clearInterval(countdown);
    };
    tick();
    if (retryAt) countdown = window.setInterval(tick, 1000);
    const box = h('div', { class: 'fail', role: 'alert' }, text, wait);
    if (code !== 'unauthorized' && code !== 'too_long') box.append(retry);
    return box;
  };

  const actions = () => {
    const rate = (value: 1 | -1) => () => {
      const rating = turn.rating === value ? null : value;
      void app.feedback(turn, rating);
      // The row was drawn again with the new state: keep the keyboard where it was.
      extra.querySelectorAll<HTMLElement>('[aria-pressed]')[value > 0 ? 0 : 1]?.focus();
      if (rating === -1) {
        const form = reasonForm();
        extra.append(form);
        form.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
      }
    };
    const thumb = (value: 1 | -1) => {
      const button = iconButton('up', value > 0 ? t.good : t.bad, rate(value), value > 0 ? '' : 'flip');
      button.setAttribute('aria-pressed', String(turn.rating === value));
      return button;
    };
    const row = h('div', { class: 'acts' });
    if (turn.text) {
      row.append(
        iconButton('copy', t.copy, (event) => copyFrom(event.currentTarget as HTMLElement, copyOf())),
      );
    }
    if (turn.id && turn.status === 'done') row.append(thumb(1), thumb(-1));
    if (turn.status === 'stopped') row.append(h('span', { class: 'note' }, t.stopped));
    return row;
  };

  const reasonForm = () => {
    const send = async (reason: string) => {
      if (reason && !(await app.feedback(turn, -1, reason))) return;
      card.replaceChildren(h('p', { class: 'note' }, t.thanks));
      app.announce(t.thanks);
      // The button that had the keyboard is gone: back to the one that opened this.
      (card.previousElementSibling?.lastElementChild as HTMLElement | null)?.focus();
    };
    const input = h('input', {
      class: 'field',
      maxlength: 300,
      placeholder: t.reasonOther,
      'aria-label': t.reasonOther,
    });
    const onsubmit = (event: Event) => {
      event.preventDefault();
      send(input.value.trim());
    };
    const card = h(
      'form',
      { class: 'card', onsubmit },
      h('p', {}, t.why),
      h(
        'div',
        { class: 'opts' },
        ...([1, 2, 3] as const).map((n) => {
          const reason = t[`reason.${n}`];
          return textButton('btn', () => send(reason), reason);
        }),
      ),
      h('div', { class: 'say' }, input, h('button', { class: 'btn', type: 'submit' }, t.send)),
    );
    fade(card);
    return card;
  };

  const view: AnswerView = {
    el,
    visibleText: () => turn.text.slice(0, shown),
    update() {
      const streaming = turn.status === 'streaming';
      if (shown > turn.text.length) shown = turn.text.length;
      // Once the visitor has gone on, the rest appears at once: two answers do not grow at the same time.
      const isLast = app.chat.turns[app.chat.turns.length - 1] === turn;
      if (!isLast || reducedMotion() || document.hidden || turn.status === 'stopped')
        shown = turn.text.length;
      const live = streaming || shown < turn.text.length;
      paint(live);
      original.update();
      updateStatus();
      body.hidden = !turn.text;
      if (live) {
        if (finished) extra.replaceChildren();
        finished = '';
      } else finish();
      updateOffer(live);
    },
    frame(elapsedMs) {
      if (shown < turn.text.length) {
        shown = nextLength(turn.text, shown, elapsedMs, turn.status === 'streaming');
        view.update();
      }
      return shown < turn.text.length;
    },
    rest: wait.rest,
  };
  view.update();
  return view;
}

/** The answer as plain text, without citation numbers. */
export function answerText(turn: Turn, text = shownText(turn)): string {
  const hasSource = (n: number) => !!turn.sources?.some((s) => s.n === n);
  return plainText(parseMarkdown(text, { link: () => null, hasSource })).trim();
}

/** Whoever is talking to a person needs no form. */
const mayLeave = ({ config, human }: App) => config.handoff.enabled && !human.state;

function phaseText(app: App, turn: Turn, phase: Phase): string {
  if (phase === 'reconnecting') return t.reconnecting;
  if (phase === 'reading') {
    // Naming the sources shows what the answer will be based on.
    const titles = Array.from(new Set(turn.sources?.map((s) => pageLabel(s.title, '')))).slice(0, 2);
    return `${t.onPage} ${titles.join(isDense() ? '、' : ', ')}`;
  }
  if (phase !== 'long') return t[`phase.${phase}`];
  // Without an id nothing has come from the server yet, so nobody can say that it is at work.
  const text = turn.id ? t['phase.long'] : t['phase.slow'];
  // With a person in the conversation, the button that stops an answer sends messages.
  if (app.human.state) return text;
  return [text, mayLeave(app) ? t.mayLeave : t.mayStop].join(isDense() ? '' : ' ');
}

function listedSources(turn: Turn): Source[] {
  const merged = mergeSources(turn.sources ?? [], turn.text);
  const cited = citedSources(merged, turn.text);
  if (cited.length || turn.answered === false) return cited;
  return Array.from(new Set(merged.values())).slice(0, VISIBLE_SOURCES);
}

function sourceList(app: App, sources: Source[]): HTMLElement {
  const list = h('ul', { class: 'src', 'aria-label': t.sources });
  const nameOf = (source: Source) => {
    const heading = source.heading?.split(' › ').pop();
    const title = pageLabel(source.title, app.config.siteName);
    // On this page the section is what the visitor looks for, and a long title would push it out of sight.
    return !heading || heading === title ? title : app.isHere(source) ? heading : `${title} · ${heading}`;
  };
  const names = sources.map(nameOf);
  const row = (source: Source) => {
    const here = app.isHere(source);
    let name = nameOf(source);
    // Two sections of the same name are told apart by how their passages begin.
    if (names.indexOf(name) !== names.lastIndexOf(name)) name += ` · ${tidy(source.snippet).slice(0, 60)}`;
    const content = [
      h('i', {}, String(source.n)),
      h('span', { dir: 'auto' }, name),
      here && h('em', {}, t.thisPage),
    ];
    if (!unfolds(app, source)) {
      return h('li', {}, h('a', { 'data-n': source.n, href: source.url! }, ...content));
    }
    const quote = h('div', { class: 'quote', hidden: true }, passage(source), original(source));
    const toggle = () => {
      quote.hidden = !quote.hidden;
      button.setAttribute('aria-expanded', String(!quote.hidden));
      if (quote.hidden) return;
      fade(quote, 'translateY(-4px)');
      quote.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    };
    const button = textButton('', toggle, ...content, icon('fold'));
    button.setAttribute('aria-expanded', 'false');
    return h('li', {}, button, quote);
  };
  const visible = sources.length > VISIBLE_SOURCES + 1 ? VISIBLE_SOURCES : sources.length;
  list.append(...sources.slice(0, visible).map(row));
  if (visible < sources.length) {
    const showAll = () => {
      const others = sources.slice(visible).map(row);
      more.replaceWith(...others);
      others[0]!.querySelector<HTMLElement>('a,button')!.focus();
    };
    const more = h('li', {}, textButton('more', showAll, fill(t.moreSources, sources.length - visible)));
    list.append(more);
  }
  return list;
}

/** The passage is shown right here, because this page cannot show it where it stands. */
export const unfolds = (app: App, { url }: Source) =>
  !url || !!app.host || new URL(url, location.href).origin !== location.origin;

/** The quoted words, marked as they would be on their own page. */
export const passage = (source: Source) => h('p', { dir: 'auto' }, h('mark', {}, tidy(source.snippet)));

/** A link that a new tab opens at the passage. */
export const original = ({ url, snippet }: Source) =>
  !!url &&
  h(
    'a',
    { href: withPassage(url, snippet), target: '_blank', rel: 'noopener' },
    t.openOriginal,
    icon('right'),
  );

/** `missed`: there was no answer. Otherwise the visitor seems to want a person. */
function handoff(app: App, missed: boolean, openContact: () => void): HTMLElement {
  const { text, url } = app.config.handoff;
  const words = text || (missed && t.notFound);
  const card = h('div', { class: 'card' }, words && h('p', {}, words));
  const buttons = h(
    'div',
    { class: 'opts' },
    app.canTalk && textButton('btn', () => app.talk(), icon('person'), t.talk),
    textButton('btn', openContact, icon('mail'), t.leaveMessage),
  );
  const href = handoffUrl(url);
  if (href) buttons.append(h('a', { class: 'btn', href, target: '_blank', rel: 'noopener' }, t.contactUs));
  card.append(buttons);
  return card;
}

/** Set by the administrator, so mail and phone links are fine; script URLs are not. */
export function handoffUrl(url: string): string | null {
  return /^(https?:|mailto:|tel:)/i.test(url.trim()) ? url.trim() : null;
}
