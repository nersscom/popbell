import { useEffect, useId, useState } from 'preact/hooks';
import type { ApiKey, NewApiKey, Role } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { isLocalhost, isNetwork, readNetworks } from '../lib/address.ts';
import { api } from '../lib/api.ts';
import { reachOf } from '../lib/deployment.ts';
import { formatDate, formatRelative } from '../lib/format.ts';
import { useAction, useDirty, useForm, useLoad } from '../lib/hooks.ts';
import { confirmDiscard } from '../lib/leave.ts';
import { ask, lang, me, toast } from '../lib/store.ts';
import { Button, CodeBlock, Empty, ErrorNotice, Notice, PageHead, Skeleton, Snippet } from '../ui/basics.tsx';
import { AreaField, Choice, TextField } from '../ui/fields.tsx';
import { Dialog } from '../ui/overlays.tsx';
import { isConflict, isWrongPassword, OwnPassword, RolePicker } from './Team.tsx';

/** As the server checks it. */
const MAX_ADDRESSES = 20;
const MAX_NAME = 40;
const DAY_MS = 86_400_000;

type End = '30' | '90' | '365' | 'none';

const guidePath = () => (lang.value === 'zh' ? '/agent.zh.md' : '/agent.md');
const creatorOf = ({ createdBy }: ApiKey) => createdBy.name || createdBy.login;

export function Keys() {
  const keys = useLoad((signal) => api.keys(signal), []);
  const [open, setOpen] = useState<'create' | ApiKey | null>(null);
  const w = t.value.keys;
  const list = keys.data;

  // Whoever comes back from the agent wants to know whether the key has been used.
  useEffect(() => {
    addEventListener('focus', keys.reload);
    return () => removeEventListener('focus', keys.reload);
  }, [keys.reload]);

  const props = {
    address: list?.address ?? null,
    onChanged: keys.reload,
    onClose: () => setOpen(null),
  };
  const create = list && !me.value?.trial && (
    <Button tone="primary" icon="plus" onClick={() => setOpen('create')}>
      {w.create}
    </Button>
  );
  const isEmpty = list?.items.length === 0;
  return (
    <>
      <PageHead
        title={t.value.nav.keys}
        intro={
          <>
            {w.intro}
            {/* Chinese has no space between two sentences. */}
            {lang.value === 'zh' ? '' : ' '}
            <a href={guidePath()} target="_blank" rel="noopener">
              {w.guide}
              <span class="sr"> {t.value.common.opensNewTab}</span>
            </a>
          </>
        }
      >
        {!isEmpty && create}
      </PageHead>
      <ErrorNotice error={keys.error} retry={keys.reload} />
      {!list && keys.loading && <Skeleton rows={3} />}
      {isEmpty && (
        <Empty icon="key" title={w.empty} actions={create}>
          {w.emptyBody}
        </Empty>
      )}
      {list && !isEmpty && <List keys={list.items} onOpen={setOpen} />}
      {open === 'create' && <CreateDialog {...props} />}
      {open && open !== 'create' && <KeyDialog {...props} item={open} />}
    </>
  );
}

function List({ keys, onOpen }: { keys: ApiKey[]; onOpen: (key: ApiKey) => void }) {
  const w = t.value.keys;
  return (
    <table class="table keys">
      <thead>
        <tr>
          <th>{w.colName}</th>
          <th>{w.colRole}</th>
          <th>{w.colAddresses}</th>
          <th>{w.colEnds}</th>
          <th>{w.colUsed}</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((key) => (
          <tr key={key.id}>
            <td class="cell-main">
              <button
                type="button"
                class="person"
                aria-label={w.manage(key.name)}
                onClick={() => onOpen(key)}
              >
                <span class="key-name">{key.name}</span>
              </button>
              <small>
                {w.hint(key.hint)}
                {key.problem && (
                  <span class="tag tag-warn">{key.problem === 'expired' ? w.expired : w.creatorOff}</span>
                )}
              </small>
            </td>
            <td data-label={w.colRole}>{t.value.team.roles[key.role]}</td>
            <td class="key-address" data-label={w.colAddresses} title={key.allowedIps.join('\n')}>
              <span>{key.allowedIps[0] ?? w.anywhere}</span>
              {key.allowedIps.length > 1 && <small>{w.more(key.allowedIps.length - 1)}</small>}
            </td>
            <td data-label={w.colEnds}>
              {key.expiresAt === null ? w.noEnd : formatDate(key.expiresAt, lang.value)}
            </td>
            <td class="key-address" data-label={w.colUsed}>
              <span>{key.lastUsedAt ? formatRelative(key.lastUsedAt, lang.value) : w.unused}</span>
              {key.lastUsedIp && <small title={key.lastUsedIp}>{w.from(key.lastUsedIp)}</small>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What is wrong with the addresses as they were typed, or null. */
function addressProblem(typed: string): string | null {
  const w = t.value.keys;
  const all = readNetworks(typed);
  const wrong = all.find((one) => !isNetwork(one));
  if (wrong) return w.addressWrong(wrong);
  return all.length > MAX_ADDRESSES ? w.addressesMany(MAX_ADDRESSES) : null;
}

function AddressesField({
  value,
  onInput,
  address,
  tried,
}: {
  value: string;
  onInput: (value: string) => void;
  /** Where this browser comes from. */
  address: string | null;
  tried: boolean;
}) {
  const w = t.value.keys;
  const all = readNetworks(value);
  const added = address !== null && all.includes(address);
  const inside = address !== null && reachOf(address) !== 'public' && reachOf(location.hostname) === 'public';
  return (
    <div>
      <AreaField
        label={w.addresses}
        hint={w.addressesHint}
        error={tried ? addressProblem(value) : null}
        optional
        rows={2}
        spellcheck={false}
        autoComplete="off"
        value={value}
        onInput={onInput}
      />
      <div class="key-more">
        {address && (
          <div class="row">
            <span>{w.thisBrowser(address)}</span>
            {/* Stays when it has done its work, so that the focus is not lost. */}
            <Button
              small
              icon={added ? 'check' : 'plus'}
              onClick={() => !added && onInput([...all, address].join('\n'))}
            >
              {added ? w.added : w.addThis}
            </Button>
          </div>
        )}
        {inside && <Notice tone="warn">{w.addressInside}</Notice>}
        {all.length === 0 && <Notice tone="warn">{w.addressesNone}</Notice>}
      </div>
    </div>
  );
}

/** Leads to the first field that has to be corrected, once it is marked. */
const showProblem = () =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>('dialog [aria-invalid="true"]')?.focus());

interface DialogProps {
  address: string | null;
  onChanged: () => void;
  onClose: () => void;
}

function CreateDialog({ address, onChanged, onClose }: DialogProps) {
  const form = useForm({ name: '', role: 'editor' as Role, addresses: '', end: '90' as End });
  const [password, setPassword] = useState('');
  const [tried, setTried] = useState(false);
  // The key lives only here, and goes with the dialog.
  const [made, setMade] = useState<NewApiKey | null>(null);
  const { busy, error, run } = useAction();
  const w = t.value.keys;
  const { name, role, addresses, end } = form.value;
  if (made) return <SecretDialog made={made} onClose={onClose} />;

  const days = end === 'none' ? null : Number(end);
  const close = async () => {
    if (!form.dirty || (await confirmDiscard())) onClose();
  };
  return (
    <Dialog title={w.createTitle} onClose={close}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (addressProblem(addresses)) return showProblem();
          run(async () => {
            const key = await api.createKey({
              name: name.trim(),
              role,
              allowedIps: readNetworks(addresses),
              days,
              password,
            });
            form.commit(form.value);
            setPassword('');
            setMade(key);
            onChanged();
          });
        }}
      >
        <TextField
          label={w.name}
          hint={w.nameHint}
          maxLength={MAX_NAME}
          autoComplete="off"
          autoFocus
          value={name}
          onInput={(value) => form.patch({ name: value })}
        />
        <RolePicker value={role} onChange={(next) => form.patch({ role: next })} notes={w.roleNotes} />
        <AddressesField
          value={addresses}
          onInput={(value) => form.patch({ addresses: value })}
          address={address}
          tried={tried}
        />
        <Choice
          label={w.ends}
          hint={days ? w.endsOn(formatDate(Date.now() + days * DAY_MS, lang.value)) : w.endsNever}
          value={end}
          options={w.endOptions}
          onChange={(next) => form.patch({ end: next })}
        />
        <OwnPassword value={password} onInput={setPassword} error={error} hint={w.passwordHint} />
        {isConflict(error) && <Notice tone="error">{w.tooMany}</Notice>}
        <ErrorNotice error={isConflict(error) || isWrongPassword(error) ? null : error} />
        <div class="dialog-actions">
          <Button onClick={close}>{t.value.common.cancel}</Button>
          <Button type="submit" tone="primary" busy={busy} disabled={!name.trim() || !password}>
            {w.run}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const closeQuestion = () => {
  const w = t.value.keys;
  return { title: w.closeTitle, body: w.closeBody, confirm: w.closeConfirm };
};

/** The only time that a key can be seen. */
function SecretDialog({ made: { key, secret }, onClose }: { made: NewApiKey; onClose: () => void }) {
  const w = t.value.keys;
  const id = useId();
  const base = me.value?.publicUrl || location.origin;
  // Also holds back whoever uses the back button or closes the tab.
  useDirty(true, closeQuestion);
  const close = async () => {
    if (await confirmDiscard()) onClose();
  };
  return (
    <Dialog title={w.madeTitle(key.name)} onClose={close}>
      <div class="stack">
        <Notice tone="warn">{w.once}</Notice>
        <Snippet code={secret} label={w.copyKey} primary />
        <section class="key-handover" aria-labelledby={id}>
          <h3 id={id}>{w.handover}</h3>
          <p class="hint">{w.handoverBody}</p>
          <CodeBlock code={w.handoverText(base, base + guidePath())} label={w.copyText} />
        </section>
        {isLocalhost(base) && <Notice tone="warn">{w.localOnly}</Notice>}
        <div class="dialog-actions">
          <Button onClick={onClose}>{w.saved}</Button>
        </div>
      </div>
    </Dialog>
  );
}

function KeyDialog({ item, address, onChanged, onClose }: DialogProps & { item: ApiKey }) {
  const form = useForm({ name: item.name, addresses: item.allowedIps.join('\n') });
  const [password, setPassword] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, error, run } = useAction();
  const w = t.value.keys;
  const c = t.value.common;
  const { name, addresses } = form.value;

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
  const revoke = async () => {
    const sure = await ask({
      title: w.revokeTitle(item.name),
      body:
        item.problem === 'expired'
          ? w.revokeExpired
          : w.revokeBody(item.lastUsedAt ? formatRelative(item.lastUsedAt, lang.value) : null),
      confirm: w.revoke,
      danger: true,
    });
    if (sure) act(() => api.deleteKey(item.id), w.revoked);
  };
  return (
    <Dialog title={w.manage(item.name)} onClose={close}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (addressProblem(addresses)) return showProblem();
          act(
            () =>
              api.updateKey(item.id, { name: name.trim(), allowedIps: readNetworks(addresses), password }),
            c.saved,
          );
        }}
      >
        {item.problem && (
          <Notice tone="warn">
            {item.problem === 'expired' ? w.expiredNote : w.creatorNote(creatorOf(item))}
          </Notice>
        )}
        <div class="key-facts">
          <p>
            {t.value.team.roles[item.role]} · {w.hint(item.hint)} ·{' '}
            {w.createdBy(creatorOf(item), formatDate(item.createdAt, lang.value))}
          </p>
          <p>{w.fixed}</p>
        </div>
        <TextField
          label={w.name}
          maxLength={MAX_NAME}
          autoComplete="off"
          value={name}
          onInput={(value) => form.patch({ name: value })}
        />
        <AddressesField
          value={addresses}
          onInput={(value) => form.patch({ addresses: value })}
          address={address}
          tried={tried}
        />
        <OwnPassword value={password} onInput={setPassword} error={error} hint={w.passwordHint} />
        <ErrorNotice error={isWrongPassword(error) ? null : error} />
        <div class="dialog-actions">
          <Button onClick={close}>{c.cancel}</Button>
          <Button
            type="submit"
            tone="primary"
            busy={busy}
            disabled={!form.dirty || !name.trim() || !password}
          >
            {c.save}
          </Button>
        </div>
        <div class="row person-more">
          <Button small tone="danger" icon="trash" onClick={revoke} disabled={busy}>
            {w.revoke}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
