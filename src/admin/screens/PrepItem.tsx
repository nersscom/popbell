import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite, PrepDecision, PrepItem } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { formatNumber } from '../lib/format.ts';
import { useDirty } from '../lib/hooks.ts';
import { lang } from '../lib/store.ts';
import { AnswerText } from '../ui/Answer.tsx';
import { Button, ErrorNotice } from '../ui/basics.tsx';
import { Quotes } from '../ui/Evidence.tsx';
import { AutoArea } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';

type State = 'open' | 'saving' | 'saved';

/**
 * One question that waits for the owner. While it is being saved it folds up and the next one opens; if saving fails
 * it stays in the list with everything that was typed.
 */
export function PrepItemRow({
  item,
  site,
  active,
  focus,
  onToggle,
  onLeave,
  onStay,
  onSettled,
  onIgnored,
  onGone,
}: {
  item: PrepItem;
  site: AdminSite;
  active: boolean;
  /** Take the focus on opening, and again when this is another object. */
  focus: object | null;
  onToggle: () => void;
  /** Saving has begun. */
  onLeave: () => void;
  /** Saving has failed. */
  onStay: () => void;
  onSettled: () => void;
  onIgnored: () => void;
  /** The row has disappeared. */
  onGone: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<State>('open');
  const [error, setError] = useState<unknown>(null);
  const row = useRef<HTMLLIElement>(null);
  const head = useRef<HTMLButtonElement>(null);
  const p = t.value.prep;
  const { options } = item;
  const single = options.length === 1 ? options[0] : undefined;
  const typing = !options.length || editing;
  const expanded = active && state === 'open';
  useDirty(draft.trim() !== '' && draft !== single?.answer);

  useEffect(() => {
    if (!expanded || !focus) return;
    const field = typing ? row.current!.querySelector('textarea') : null;
    (field ?? head.current!).focus({ preventScroll: true });
    // Once it has unfolded, its whole height counts.
    const timer = setTimeout(() => {
      row.current?.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
    }, 260);
    return () => clearTimeout(timer);
  }, [expanded, focus]);

  const leave = async (action: () => Promise<unknown>, done: () => void) => {
    if (state !== 'open') return;
    setState('saving');
    setError(null);
    onLeave();
    try {
      await action();
    } catch (e) {
      setState('open');
      setError(e);
      onStay();
      return;
    }
    setState('saved');
    done();
    await foldAway(row.current);
    onGone();
  };
  /** While the only version is being rewritten, its button is gone and so is its key. */
  const offered = editing && single ? [] : options;
  const settle = (decision: PrepDecision) => leave(() => api.settlePrep(item.id, decision), onSettled);
  const saveDraft = () => {
    if (draft.trim()) settle({ answer: draft.trim() });
  };

  // The numbers stand on the buttons from the start, so they work before anything in the question has the focus.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTakenElsewhere()) return;
    const choice = Number(e.key) - 1;
    // Nothing is published that cannot be seen.
    if (!offered[choice] || !isInView(row.current!.querySelectorAll('kbd')[choice])) return;
    settle({ option: choice });
  };
  useLayoutEffect(() => {
    if (!expanded) return;
    const listen = (e: KeyboardEvent) => onKey.current(e);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, [expanded]);

  const note = expanded
    ? item.reason
    : error
      ? p.notSaved(describeError(error))
      : state === 'open'
        ? draft.trim() || item.reason
        : state === 'saving'
          ? p.saving
          : p.published;

  return (
    <li ref={row} class={`ask ${expanded ? 'is-open' : ''} ${state === 'open' ? '' : 'is-leaving'}`}>
      <h3>
        <button
          ref={head}
          type="button"
          class="ask-head"
          aria-expanded={expanded}
          disabled={state !== 'open'}
          onClick={onToggle}
        >
          <span class="ask-text">
            <strong>{item.question}</strong>
            <span class={error && !expanded ? 'ask-note is-urgent' : 'ask-note'}>{note}</span>
          </span>
          {state === 'saving' ? (
            <span class="spinner" aria-hidden="true" />
          ) : state === 'saved' ? (
            <Icon name="check" size={16} class="is-ok" />
          ) : (
            <span class="tag">{item.status in p.kinds && p.kinds[item.status as keyof typeof p.kinds]}</span>
          )}
        </button>
      </h3>
      <div class="ask-fold" inert={!expanded}>
        <div class="ask-body">
          {options.length > 1 && (
            <ol class="prep-options">
              {options.map((option, i) => (
                <li key={i} class="prep-option">
                  <AnswerText text={option.answer} site={site} />
                  <Quotes site={site} evidence={option.evidence} />
                  <Button
                    small
                    aria-label={p.useVersion(option.answer)}
                    onClick={() => settle({ option: i })}
                  >
                    {p.use}
                    <kbd>{i + 1}</kbd>
                  </Button>
                </li>
              ))}
            </ol>
          )}
          {single && !editing && (
            <>
              <div class="prep-option">
                <AnswerText text={single.answer} site={site} />
                <Quotes site={site} evidence={single.evidence} first={2} />
              </div>
              <div class="row">
                <Button small tone="primary" onClick={() => settle({ option: 0 })}>
                  {p.approve}
                  <kbd>1</kbd>
                </Button>
                <Button
                  small
                  onClick={() => {
                    setDraft(draft || single.answer);
                    setEditing(true);
                  }}
                >
                  {p.edit}
                </Button>
              </div>
            </>
          )}
          {(!single || editing) && (
            <form
              class="line"
              onSubmit={(e) => {
                e.preventDefault();
                saveDraft();
              }}
            >
              <AutoArea
                rows={1}
                maxLength={10_000}
                focus={editing}
                enterkeyhint="done"
                aria-label={p.yourAnswer(item.question)}
                placeholder={options.length ? p.versionPlaceholder : p.linePlaceholder}
                value={draft}
                onInput={setDraft}
                onKeyDown={(e) => {
                  // Enter also ends the input of Chinese characters. Safari only tells by the key code.
                  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  if (!e.repeat) saveDraft();
                }}
              />
              <Button type="submit" small tone="primary" disabled={!draft.trim()}>
                {p.save}
              </Button>
            </form>
          )}
          {error ? <ErrorNotice error={error} /> : null}
          <div class="ask-foot">
            <span class="ask-meta">
              {[
                item.topic,
                item.asked > 0 && p.visitorsAsked(formatNumber(item.asked, lang.value)),
                item.origin === 'live' && p.fromLive,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <Button small tone="ghost" onClick={() => leave(() => api.ignorePrep(item.id, true), onIgnored)}>
              {p.skip}
            </Button>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Somebody is typing, choosing from a list, or has a dialog in front of the questions. */
const isTakenElsewhere = () =>
  document.activeElement?.closest('input, textarea, select, [contenteditable], dialog') != null ||
  document.querySelector('dialog[open], [role="dialog"]') !== null;

function isInView(element: Element | undefined): boolean {
  if (!element) return false;
  const { top, bottom } = element.getBoundingClientRect();
  return top >= 0 && bottom <= innerHeight;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Shows the tick for a moment, then closes the gap that the row leaves. */
async function foldAway(row: HTMLElement | null): Promise<void> {
  if (!row || calm()) return;
  row.style.overflow = 'hidden';
  const from = { height: `${row.offsetHeight}px`, opacity: 1 };
  const fold = row.animate([from, { height: '0px', opacity: 0 }], {
    delay: 450,
    duration: 320,
    easing: 'cubic-bezier(0.3, 0, 0.2, 1)',
    fill: 'forwards',
  });
  await fold.finished.catch(() => {});
}
