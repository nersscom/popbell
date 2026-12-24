import { useState } from 'preact/hooks';
import type { AdminSite } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { useAction, useLoad } from '../lib/hooks.ts';
import { miniProgramSnippets } from '../lib/samples.ts';
import { toast } from '../lib/store.ts';
import { Button, CodeBlock, ErrorNotice, IconButton, LinkButton, Snippet } from '../ui/basics.tsx';
import { LinesField } from '../ui/fields.tsx';
import { useChannels } from './ChannelPage.tsx';
import type { PlaceProps } from './Channels.tsx';

const APP_ID = /^wx[0-9a-f]{16}$/;

export function WechatPlace({ site, publicUrl }: PlaceProps) {
  const w = t.value.channels.wechat;
  const [page, view] = miniProgramSnippets(publicUrl, site.id);
  return (
    <>
      <section class="step">
        <h2>{w.title}</h2>
        <p class="step-intro">{w.body}</p>
        <p class="hint">{w.category}</p>
      </section>
      <div class="in-order">
        <section class="step">
          <h2>{w.steps.allow[0]}</h2>
          <p class="step-intro">{w.steps.allow[1]}</p>
          <AppIds site={site} />
        </section>
        <section class="step">
          <h2>{w.steps.domain[0]}</h2>
          <p class="step-intro">{w.steps.domain[1]}</p>
          <Snippet code={publicUrl} />
          <VerifyFiles />
        </section>
        <section class="step">
          <h2>{w.steps.copy[0]}</h2>
          <p class="step-intro">{w.steps.copy[1]}</p>
          <LinkButton href="/admin/popbell-miniprogram.zip" icon="download">
            {w.download}
          </LinkButton>
        </section>
        <section class="step">
          <h2>{w.steps.use[0]}</h2>
          <p class="step-intro">{w.steps.use[1]}</p>
          <CodeBlock code={page} />
          <CodeBlock code={view} />
        </section>
      </div>
    </>
  );
}

function AppIds({ site }: { site: AdminSite }) {
  const { wechat } = site.settings.channels;
  const [ids, setIds] = useState(wechat);
  const { busy, error, save } = useChannels(site);
  const w = t.value.channels.wechat;
  const wrong = ids.find((id) => !APP_ID.test(id));
  const changed = ids.join() !== wechat.join();
  return (
    <>
      <LinesField
        label={w.ids}
        error={wrong === undefined ? null : w.idInvalid(wrong)}
        class="mono"
        rows={2}
        placeholder="wx0123456789abcdef"
        value={ids}
        onInput={setIds}
      />
      <ErrorNotice error={error} />
      {changed && (
        <Button
          tone="primary"
          busy={busy}
          disabled={wrong !== undefined}
          onClick={() => save({ wechat: ids })}
        >
          {w.save}
        </Button>
      )}
    </>
  );
}

function VerifyFiles() {
  const files = useLoad((signal) => api.verifyFiles(signal), []);
  const { busy, error, run } = useAction();
  const w = t.value.channels.wechat;
  const list = files.data?.files ?? [];
  const save = (next: typeof list) => run(async () => files.set(await api.saveVerifyFiles(next)));
  const add = async (file: File | undefined) => {
    if (!file) return;
    if (!/^[\w-]{1,64}\.txt$/.test(file.name) || file.size > 500) return toast(w.verifyBad, 'error');
    try {
      const content = await file.text();
      save([...list.filter(({ name }) => name !== file.name), { name: file.name, content }]);
    } catch (e) {
      toast(describeError(e), 'error');
    }
  };
  return (
    <div class="field">
      <span class="label">{w.verify}</span>
      <div class="field-body">
        {list.length > 0 && (
          <ul class="files-kept">
            {list.map(({ name }) => (
              <li key={name}>
                <a href={`/${name}`} target="_blank" rel="noopener noreferrer">
                  {name}
                </a>
                <IconButton
                  icon="trash"
                  label={t.value.common.remove}
                  onClick={() => save(list.filter((file) => file.name !== name))}
                />
              </li>
            ))}
          </ul>
        )}
        <label class={busy ? 'btn btn-secondary btn-small is-busy' : 'btn btn-secondary btn-small'}>
          <input
            type="file"
            class="sr"
            accept=".txt"
            disabled={busy}
            onChange={(e) => {
              add(e.currentTarget.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
          {w.verifyAdd}
        </label>
        <p class="hint">{w.verifyHint}</p>
        <ErrorNotice error={error ?? files.error} />
      </div>
    </div>
  );
}
