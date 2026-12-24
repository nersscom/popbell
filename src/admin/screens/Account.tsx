import { useState } from 'preact/hooks';
import type { BackupCheck } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { api, RequestError } from '../lib/api.ts';
import { download } from '../lib/download.ts';
import { useAction, useForm } from '../lib/hooks.ts';
import { signOut } from '../lib/session.ts';
import { can, lang, me, setLang, setMe, setTheme, theme, toast } from '../lib/store.ts';
import { Button, ErrorNotice, PageHead } from '../ui/basics.tsx';
import { Choice, TextField } from '../ui/fields.tsx';
import { Section } from './Settings.tsx';
import { MIN_PASSWORD } from './Start.tsx';

export function Account() {
  const a = t.value.account;
  const user = me.value?.user;
  return (
    <>
      <PageHead title={t.value.nav.account}>
        <Button onClick={signOut}>{a.logout}</Button>
      </PageHead>
      <div class="settings">
        <Section id="display" title={a.preferences}>
          <Choice
            label={a.language}
            value={lang.value}
            options={{ zh: '中文', en: 'English' }}
            onChange={setLang}
          />
          <Choice label={a.theme} value={theme.value} options={a.themes} onChange={setTheme} />
        </Section>
        {user && (
          <Section id="me" title={t.value.team.me}>
            <NameForm name={user.name} />
            <dl class="facts">
              <div>
                <dt>{t.value.team.login}</dt>
                <dd>{user.login}</dd>
              </div>
              <div>
                <dt>{t.value.team.role}</dt>
                <dd>
                  {t.value.team.roles[user.role]}
                  <p class="hint">{t.value.team.roleNotes[user.role]}</p>
                </dd>
              </div>
            </dl>
          </Section>
        )}
        <Section id="password" title={a.password}>
          <PasswordForm />
        </Section>
        {can('manage') && (
          <Section id="backup" title={t.value.export.backup}>
            <Backup />
          </Section>
        )}
      </div>
      <p class="hint version">Popbell · {a.version(me.value?.version ?? '')}</p>
    </>
  );
}

function Backup() {
  const { busy, error, run } = useAction();
  const e = t.value.export;
  return (
    <>
      <div class="stack">
        <p>{e.backupBody}</p>
        <p class="hint">{e.backupRestore}</p>
      </div>
      <ErrorNotice error={error} />
      <Button
        icon="download"
        busy={busy}
        onClick={() =>
          run(async () => {
            const { problem } = (await download('backup', 'backup?check=1')) as BackupCheck;
            if (problem) toast(problem === 'busy' ? e.backupBusy : e.backupDisk, 'error');
            else toast(e.backupStarted);
          })
        }
      >
        {e.backupDownload}
      </Button>
    </>
  );
}

function NameForm({ name }: { name: string }) {
  const form = useForm({ name });
  const { busy, error, run } = useAction();
  const w = t.value.team;
  const c = t.value.common;
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const now = await api.rename(form.value.name);
          setMe(now);
          form.commit({ name: now.user!.name });
          toast(c.saved);
        });
      }}
    >
      <TextField
        label={w.name}
        hint={w.myNameHint}
        optional
        maxLength={40}
        autoComplete="name"
        value={form.value.name}
        onInput={(value) => form.patch({ name: value })}
      />
      <ErrorNotice error={error} />
      {form.dirty && (
        <div>
          <Button type="submit" tone="primary" busy={busy}>
            {c.save}
          </Button>
        </div>
      )}
    </form>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const { busy, error, run } = useAction();
  const a = t.value.account;
  const s = t.value.setup;
  const code = error instanceof RequestError ? error.code : null;
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await api.changePassword(current, next);
          setCurrent('');
          setNext('');
          toast(a.changed);
        });
      }}
    >
      <TextField
        label={a.current}
        type="password"
        autoComplete="current-password"
        value={current}
        onInput={setCurrent}
        error={code === 'unauthorized' ? t.value.errors.unauthorized : null}
      />
      <TextField
        label={a.next}
        type="password"
        autoComplete="new-password"
        value={next}
        onInput={setNext}
        hint={next && next.length < MIN_PASSWORD ? s.passwordShort : s.passwordHint}
      />
      {/* 409: the password comes from the environment and cannot be changed here. */}
      {code === 'conflict' ? (
        <p class="hint hint-error">{a.fromEnv}</p>
      ) : (
        code !== 'unauthorized' && <ErrorNotice error={error} />
      )}
      <div>
        <Button type="submit" tone="primary" busy={busy} disabled={!current || next.length < MIN_PASSWORD}>
          {a.change}
        </Button>
      </div>
    </form>
  );
}
