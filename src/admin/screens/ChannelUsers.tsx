import { useState } from 'preact/hooks';
import { t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { PASS_IDENTITY, SIGNING } from '../lib/samples.ts';
import { ask, toast } from '../lib/store.ts';
import { Button, CodeBlock, CopyButton, ErrorNotice } from '../ui/basics.tsx';
import { Choice } from '../ui/fields.tsx';
import type { PlaceProps } from './Channels.tsx';

const LANGUAGES = { node: 'Node.js', python: 'Python', php: 'PHP' } satisfies Record<
  keyof typeof SIGNING,
  string
>;

export function UsersPlace({ site }: PlaceProps) {
  const [language, setLanguage] = useState<keyof typeof SIGNING>('node');
  const u = t.value.channels.users;
  return (
    <>
      <section class="step">
        <h2>{u.title}</h2>
        <p class="step-intro">{u.body}</p>
        <Secret siteId={site.id} />
      </section>
      <section class="step">
        <h2>{u.sign}</h2>
        <p class="step-intro">{u.signHint}</p>
        <Choice label={u.language} value={language} options={LANGUAGES} onChange={setLanguage} />
        <CodeBlock code={SIGNING[language]} />
      </section>
      <section class="step">
        <h2>{u.pass}</h2>
        <p class="step-intro">{u.passHint}</p>
        <CodeBlock code={PASS_IDENTITY} />
      </section>
    </>
  );
}

function Secret({ siteId }: { siteId: string }) {
  const [shown, setShown] = useState(false);
  /** Fetched when it is asked for: the activity log records everybody who has looked at it. */
  const [value, setValue] = useState<string | null>(null);
  const looking = useAction();
  const rotating = useAction();
  const u = t.value.channels.users;
  const toggle = () =>
    looking.run(async () => {
      if (value === null) setValue((await api.identity(siteId)).secret);
      setShown(!shown);
    });
  const rotate = async () => {
    if (!(await ask({ title: u.rotateTitle, body: u.rotateBody, confirm: u.rotate, danger: true }))) return;
    rotating.run(async () => {
      setValue((await api.rotateIdentity(siteId)).secret);
      toast(u.rotated);
    });
  };
  return (
    <div class="field">
      <span class="label">{u.secret}</span>
      <div class="field-body">
        <ErrorNotice error={looking.error ?? rotating.error} />
        <div class="snippet">
          <code>{shown && value ? value : '•'.repeat(24)}</code>
          <Button small tone="ghost" busy={looking.busy} onClick={toggle}>
            {shown ? u.hide : u.show}
          </Button>
          {value !== null && <CopyButton small text={value} />}
        </div>
        <p class="hint">{u.secretHint}</p>
        <Button small busy={rotating.busy} onClick={rotate}>
          {u.rotate}
        </Button>
      </div>
    </div>
  );
}
