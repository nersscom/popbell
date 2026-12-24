import { useEffect, useState } from 'preact/hooks';
import type { AdminUser, Invitation, Role, UserPatch } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { targetOf } from '../lib/activity.ts';
import { isLocalhost } from '../lib/address.ts';
import { api, RequestError } from '../lib/api.ts';
import { formatDateTime, formatRelative } from '../lib/format.ts';
import { useAction, useForm, useLoad } from '../lib/hooks.ts';
import { confirmDiscard } from '../lib/leave.ts';
import { usePages } from '../lib/pages.ts';
import { ask, lang, me, setMe, toast } from '../lib/store.ts';
import { Button, ErrorNotice, Notice, PageHead, Skeleton, Snippet } from '../ui/basics.tsx';
import { TextField } from '../ui/fields.tsx';
import { More } from '../ui/More.tsx';
import { Dialog } from '../ui/overlays.tsx';

const ROLES: Role[] = ['owner', 'editor', 'agent'];
/** As the server checks it. */
const LOGIN = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._@+-]{0,59}$/u;

/** The account that the server can take charge of, through POPBELL_ADMIN_PASSWORD. */
const FIRST_OWNER = 'usr_owner';

const nameOf = (user: Pick<AdminUser, 'name' | 'login'>) => user.name || user.login;

export function Team() {
  const users = useLoad((signal) => api.users(signal), []);
  const activity = usePages((offset, limit, signal) => api.audit(offset, limit, signal), []);
  const [open, setOpen] = useState<'invite' | AdminUser | null>(null);
  const w = t.value.team;
  const list = users.data;
  const alone = list?.filter((user) => !user.pending && !user.disabled).length === 1;

  // Whoever comes back from sending a link wants to know whether it has been used.
  useEffect(() => {
    addEventListener('focus', users.reload);
    return () => removeEventListener('focus', users.reload);
  }, [users.reload]);

  const refresh = () => {
    users.reload();
    activity.reload();
  };
  const props = { alone, onChanged: refresh, onClose: () => setOpen(null) };
  return (
    <>
      <PageHead title={t.value.nav.team} intro={w.intro}>
        <Button tone="primary" icon="plus" onClick={() => setOpen('invite')}>
          {w.invite}
        </Button>
      </PageHead>
      <ErrorNotice error={users.error} retry={users.reload} />
      {!list && users.loading && <Skeleton rows={3} />}
      {list && <People users={list} onOpen={setOpen} />}
      <section class="activity">
        <header>
          <h2>{w.activity}</h2>
          <p class="muted">{w.activityIntro}</p>
        </header>
        <ErrorNotice error={activity.error} retry={activity.reload} />
        {!activity.items && activity.loading && <Skeleton rows={4} />}
        {activity.items?.length === 0 && <p class="hint">{w.activityEmpty}</p>}
        <ol>
          {activity.items?.map((entry) => (
            <li key={entry.id}>
              <time dateTime={new Date(entry.at).toISOString()}>{formatDateTime(entry.at, lang.value)}</time>
              <p>
                <strong>{entry.user || w.someone}</strong>
                {entry.login && entry.login !== entry.user && ` (${entry.login})`}
                {entry.key ? w.byKey(entry.key) : ' '}
                {w.actions[entry.action] ?? entry.action}{' '}
                <span class="activity-target">{targetOf(entry)}</span>
              </p>
            </li>
          ))}
        </ol>
        <More list={activity} />
      </section>
      {open === 'invite' && <InviteDialog {...props} />}
      {open && open !== 'invite' && <PersonDialog {...props} user={open} />}
    </>
  );
}

function People({ users, onOpen }: { users: AdminUser[]; onOpen: (user: AdminUser) => void }) {
  const w = t.value.team;
  return (
    <table class="table">
      <thead>
        <tr>
          <th>{w.colName}</th>
          <th>{w.colRole}</th>
          <th>{w.colState}</th>
          <th>{w.colLogin}</th>
        </tr>
      </thead>
      <tbody>
        {users.map((user) => (
          <tr key={user.id}>
            <td class="cell-main">
              <button
                type="button"
                class="person"
                aria-label={w.manage(nameOf(user))}
                onClick={() => onOpen(user)}
              >
                {nameOf(user)}
                {user.id === me.value?.user?.id && <span class="tag">{w.you}</span>}
              </button>
              {user.name && <small>{user.login}</small>}
            </td>
            <td>{w.roles[user.role]}</td>
            <td>
              {user.disabled ? (
                <span class="tag">{w.disabled}</span>
              ) : user.pending ? (
                <span class="tag tag-warn">{w.pending}</span>
              ) : (
                w.active
              )}
            </td>
            <td>{user.lastLoginAt ? formatRelative(user.lastLoginAt, lang.value) : w.never}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RolePicker({
  value,
  onChange,
  notes,
}: {
  value: Role;
  onChange: (role: Role) => void;
  /** What each role allows, where it differs from what a person may do. */
  notes?: Record<Role, string>;
}) {
  const w = t.value.team;
  return (
    <fieldset class="presets roles">
      <legend>{w.role}</legend>
      {ROLES.map((role) => (
        <label key={role}>
          <input type="radio" name="role" checked={role === value} onChange={() => onChange(role)} />
          <strong>{w.roles[role]}</strong>
          <span>{(notes ?? w.roleNotes)[role]}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function OwnPassword({
  value,
  onInput,
  error,
  hint,
}: {
  value: string;
  onInput: (value: string) => void;
  error: unknown;
  /** Why it is asked for. */
  hint?: string;
}) {
  const w = t.value.team;
  return (
    <TextField
      label={w.ownPassword}
      type="password"
      autoComplete="current-password"
      hint={hint ?? w.ownPasswordHint}
      error={isWrongPassword(error) ? t.value.errors.unauthorized : null}
      value={value}
      onInput={onInput}
    />
  );
}

export const isWrongPassword = (error: unknown) => error instanceof RequestError && error.status === 401;
export const isConflict = (error: unknown) => error instanceof RequestError && error.status === 409;

interface DialogProps {
  /** Nobody else can sign in yet. */
  alone: boolean;
  onChanged: () => void;
  onClose: () => void;
}

function InviteDialog({ alone, onChanged, onClose }: DialogProps) {
  const form = useForm({ name: '', login: '', role: 'agent' as Role });
  const [password, setPassword] = useState('');
  const [tried, setTried] = useState(false);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const { busy, error, run } = useAction();
  const w = t.value.team;
  const { name, login, role } = form.value;
  if (invitation) return <LinkDialog invitation={invitation} alone={alone} onClose={onClose} />;

  const valid = LOGIN.test(login.trim());
  const confirms = role === 'owner';
  const close = async () => {
    if (!form.dirty || (await confirmDiscard())) onClose();
  };
  return (
    <Dialog title={w.inviteTitle} onClose={close}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!valid) return;
          run(async () => {
            const made = await api.createUser({
              name: name.trim(),
              login: login.trim(),
              role,
              password: confirms ? password : undefined,
            });
            form.commit(form.value);
            setInvitation(made);
            onChanged();
          });
        }}
      >
        <TextField
          label={w.name}
          hint={w.nameHint}
          optional
          maxLength={40}
          autoFocus
          value={name}
          onInput={(value) => form.patch({ name: value })}
        />
        <TextField
          label={w.login}
          hint={w.loginHint}
          error={isConflict(error) ? w.loginTaken : tried && !valid ? w.loginInvalid : null}
          maxLength={60}
          autoComplete="off"
          value={login}
          onInput={(value) => form.patch({ login: value })}
        />
        <RolePicker value={role} onChange={(next) => form.patch({ role: next })} />
        {confirms && <OwnPassword value={password} onInput={setPassword} error={error} />}
        <ErrorNotice error={isConflict(error) || isWrongPassword(error) ? null : error} />
        <div class="dialog-actions">
          <Button onClick={close}>{t.value.common.cancel}</Button>
          <Button
            type="submit"
            tone="primary"
            busy={busy}
            disabled={!login.trim() || (confirms && !password)}
          >
            {w.inviteRun}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The only time that a code can be seen. */
function LinkDialog({
  invitation: { user, code },
  renewed = false,
  alone,
  onClose,
}: {
  invitation: Invitation;
  /** Takes the place of an earlier link. */
  renewed?: boolean;
  alone: boolean;
  onClose: () => void;
}) {
  const w = t.value.team;
  const base = me.value?.publicUrl || location.origin;
  return (
    <Dialog title={w.linkTitle(nameOf(user))} onClose={onClose}>
      <div class="stack">
        <p class="dialog-text">{w.linkBody}</p>
        <Snippet code={`${base}/admin/#/join/${code}`} primary />
        <div class="hint">
          <p>{w.linkOnce}</p>
          {renewed && <p>{user.pending ? w.linkRenewed : w.linkReset}</p>}
        </div>
        {isLocalhost(base) && <Notice tone="warn">{t.value.settings.publicUrlMissing}</Notice>}
        {alone && user.pending && <Notice tone="info">{w.linkFirst(me.value?.user?.login ?? '')}</Notice>}
        <div class="dialog-actions">
          <Button onClick={onClose}>{w.linkDone}</Button>
        </div>
      </div>
    </Dialog>
  );
}

function PersonDialog({ user, alone, onChanged, onClose }: DialogProps & { user: AdminUser }) {
  const form = useForm({ name: user.name, login: user.login, role: user.role });
  const [password, setPassword] = useState('');
  const [tried, setTried] = useState(false);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const { busy, error, run } = useAction();
  const w = t.value.team;
  const c = t.value.common;
  const { name, login, role } = form.value;
  const self = user.id === me.value?.user?.id;
  if (invitation) return <LinkDialog invitation={invitation} renewed alone={alone} onClose={onClose} />;

  const valid = LOGIN.test(login.trim());
  const confirms = !self && (user.role === 'owner' || role === 'owner');
  const own = confirms ? password : undefined;
  const locked = confirms && !password;
  const shown = nameOf(user);

  const close = async () => {
    if (!form.dirty || (await confirmDiscard())) onClose();
  };
  /** One request, then back to the list. */
  const act = (request: () => Promise<unknown>, done: string) =>
    run(async () => {
      await request();
      form.reset();
      onChanged();
      onClose();
      toast(done);
    });
  const patch = (change: UserPatch, done: string) =>
    act(async () => {
      await api.updateUser(user.id, { ...change, password: own });
      if (self) setMe(await api.me());
    }, done);

  const disable = async () => {
    const sure = await ask({
      title: w.disableTitle(shown),
      body: w.disableBody,
      confirm: w.disable,
      danger: true,
    });
    if (sure) patch({ disabled: true }, w.disabledDone);
  };
  const remove = async () => {
    const sure = await ask({
      title: w.removeTitle(shown),
      body: w.removeBody,
      confirm: c.remove,
      danger: true,
    });
    if (sure) act(() => api.deleteUser(user.id, own), w.removed);
  };
  const newLink = () =>
    run(async () => {
      setInvitation(await api.inviteUser(user.id, own));
      onChanged();
    });

  // A conflict is either the sign-in name or the protection of the first owner's account.
  const changesLogin = login.trim().toLowerCase() !== user.login;
  const refused = isConflict(error) && user.id === FIRST_OWNER && (role !== 'owner' || !changesLogin);
  const taken = isConflict(error) && !refused;
  return (
    <Dialog title={w.manage(shown)} onClose={close}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (valid) patch({ name: name.trim(), login: login.trim(), role }, c.saved);
        }}
      >
        <TextField
          label={w.name}
          hint={w.nameHint}
          optional
          maxLength={40}
          value={name}
          onInput={(value) => form.patch({ name: value })}
        />
        <TextField
          label={w.login}
          hint={w.loginHint}
          error={taken ? w.loginTaken : tried && !valid ? w.loginInvalid : null}
          maxLength={60}
          autoComplete="off"
          value={login}
          onInput={(value) => form.patch({ login: value })}
        />
        {self ? (
          <p class="hint">{w.selfNote}</p>
        ) : (
          <RolePicker value={role} onChange={(next) => form.patch({ role: next })} />
        )}
        {confirms && <OwnPassword value={password} onInput={setPassword} error={error} />}
        {refused && <Notice tone="warn">{w.serverNote}</Notice>}
        <ErrorNotice error={isConflict(error) || isWrongPassword(error) ? null : error} />
        <div class="dialog-actions">
          <Button onClick={close}>{c.cancel}</Button>
          <Button type="submit" tone="primary" busy={busy} disabled={!form.dirty || locked}>
            {c.save}
          </Button>
        </div>
        {!self && (
          <div class="row person-more">
            {!user.disabled && (
              <Button small icon="copy" onClick={newLink} disabled={busy || locked}>
                {user.pending ? w.newInvitation : w.newPassword}
              </Button>
            )}
            {user.disabled ? (
              <Button
                small
                onClick={() => patch({ disabled: false }, w.enabledDone)}
                disabled={busy || locked}
              >
                {w.enable}
              </Button>
            ) : (
              <Button small icon="ban" onClick={disable} disabled={busy || locked}>
                {w.disable}
              </Button>
            )}
            <Button small tone="danger" icon="trash" onClick={remove} disabled={busy || locked}>
              {c.remove}
            </Button>
          </div>
        )}
      </form>
    </Dialog>
  );
}
