import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AdminMe } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api, RequestError } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { restart } from '../lib/session.ts';
import { dismissToast, loginPrompt, me, question, setMe, toasts } from '../lib/store.ts';
import { Button, ErrorNotice, IconButton } from './basics.tsx';
import { TextField } from './fields.tsx';
import { Icon } from './Icon.tsx';

/** A native modal dialog: focus trap, Escape and return of focus come from the browser. */
export function Dialog({
  title,
  onClose,
  children,
  kind = 'center',
  closable = true,
}: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
  kind?: 'center' | 'side' | 'find';
  closable?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const mounted = useRef(true);
  // Before the next key arrives: what is typed right after Ctrl+K must not reach the page below.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      mounted.current = false;
      dialog.close();
      // The browser only does this while the dialog is still in the page. What opened it may be gone by now.
      const next = opener?.isConnected ? opener : document.getElementById('main');
      if (next instanceof HTMLElement) next.focus({ preventScroll: next !== opener });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      class={`dialog dialog-${kind}`}
      aria-labelledby={id}
      onCancel={(e) => {
        // Chrome also fires this for Escape in a nested dialog; only the open one may close.
        if (e.target !== ref.current) return;
        e.preventDefault();
        if (closable) onClose();
      }}
      onClose={() => {
        // A second Escape closes it whatever onCancel says. Only `onClose` may decide that.
        if (!mounted.current) return;
        ref.current!.showModal();
        if (closable) onClose();
      }}
      onMouseDown={(e) => {
        if (closable && e.target === ref.current) onClose();
      }}
    >
      <div class="dialog-box">
        <header class="dialog-head">
          <h2 id={id}>{title}</h2>
          {closable && <IconButton icon="close" label={t.value.common.close} onClick={onClose} />}
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function QuestionHost() {
  const q = question.value;
  const [typed, setTyped] = useState('');
  // A new question starts empty
  useEffect(() => setTyped(''), [q]);
  if (!q) return null;
  const c = t.value.common;
  const ready = !q.typed || typed.trim() === q.typed;
  return (
    <Dialog title={q.title} onClose={() => q.answer(false)}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) q.answer(true);
        }}
      >
        <p class="dialog-text">{q.body}</p>
        {q.typed && <TextField label={c.typeToConfirm(q.typed)} value={typed} onInput={setTyped} autoFocus />}
        <div class="dialog-actions">
          <Button onClick={() => q.answer(false)}>{c.cancel}</Button>
          <Button type="submit" tone={q.danger ? 'danger' : 'primary'} disabled={!ready}>
            {q.confirm}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const TOAST_ICONS = { ok: 'check', error: 'alert', call: 'headset' } as const;

export function ToastHost() {
  return (
    <div class="toasts" role="status">
      {toasts.value.map((item) => (
        <div key={item.id} class={`toast toast-${item.tone}`}>
          <Icon name={TOAST_ICONS[item.tone]} size={16} />
          <span>{item.text}</span>
          {item.action && (
            <button
              type="button"
              class="toast-action"
              onClick={() => {
                item.action?.run();
                dismissToast(item.id);
              }}
            >
              {item.action.label}
            </button>
          )}
          <IconButton icon="close" label={t.value.common.close} onClick={() => dismissToast(item.id)} />
        </div>
      ))}
    </div>
  );
}

export function LoginForm({
  needsLogin,
  knownLogin = '',
  onDone,
}: {
  needsLogin: boolean;
  knownLogin?: string;
  onDone: (now: AdminMe) => void;
}) {
  const [several, setSeveral] = useState(needsLogin);
  const [late, setLate] = useState(false);
  const trial = me.value?.trial;
  const [login, setLogin] = useState(knownLogin || (trial?.login ?? ''));
  const [password, setPassword] = useState(trial?.password ?? '');
  const { busy, error, run } = useAction();
  const s = t.value.login;
  const w = t.value.team;
  const problem = !error
    ? null
    : several && error instanceof RequestError && error.code === 'unauthorized'
      ? w.wrong
      : describeError(error);
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          try {
            onDone(await api.login(password, several ? login : undefined));
          } catch (e) {
            // Somebody else has joined since this page was opened.
            if (several || !(e instanceof RequestError) || e.code !== 'bad_request') throw e;
            setSeveral(true);
            setLate(true);
          }
        });
      }}
    >
      {several && (
        <TextField
          label={w.login}
          autoComplete="username"
          autoFocus={!login}
          value={login}
          onInput={setLogin}
          hint={late ? w.loginNeeded : undefined}
        />
      )}
      <TextField
        label={several ? w.password : s.password}
        type="password"
        autoComplete="current-password"
        autoFocus={!several || Boolean(knownLogin)}
        value={password}
        onInput={setPassword}
        error={problem}
      />
      <Button type="submit" tone="primary" busy={busy} disabled={!password || (several && !login.trim())}>
        {s.submit}
      </Button>
    </form>
  );
}

/** Shown over the current page when the session has expired, so nothing typed there is lost. */
export function LoginHost() {
  const prompt = loginPrompt.value;
  if (!prompt) return null;
  const s = t.value.login;
  const before = me.value?.user;
  return (
    <Dialog title={s.expired} onClose={() => {}} closable={false}>
      <p class="dialog-text">{s.expiredBody}</p>
      <LoginForm
        needsLogin={prompt.needsLogin}
        knownLogin={before?.login}
        onDone={(now) => {
          // The page and the request that waits belong to the person before.
          if (now.user?.id !== before?.id) return restart();
          setMe(now);
          prompt.done();
        }}
      />
    </Dialog>
  );
}

/** Appears once a form has changes and stays in view until they are saved or discarded. */
export function SaveBar({
  dirty,
  busy,
  error,
  invalid,
  onSave,
  onReset,
}: {
  dirty: boolean;
  busy: boolean;
  error: unknown;
  /** `onSave` is still called, and has to refuse. */
  invalid: boolean;
  onSave: () => void;
  onReset: () => void;
}) {
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!invalid) setRefused(false);
  }, [invalid]);
  if (!dirty) return null;
  const c = t.value.common;
  const save = () => {
    onSave();
    if (!invalid) return;
    setRefused(true);
    // The form marks its fields first.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('main [aria-invalid="true"]')?.focus());
  };
  return (
    <div class="save-bar">
      <div class="save-bar-box">
        {error ? (
          <ErrorNotice error={error} />
        ) : (
          <span class="save-bar-text">{refused ? c.fixFirst : c.unsaved}</span>
        )}
        <Button tone="ghost" onClick={onReset} disabled={busy}>
          {c.discard}
        </Button>
        <Button tone="primary" onClick={save} busy={busy}>
          {busy ? c.saving : c.save}
        </Button>
      </div>
    </div>
  );
}
