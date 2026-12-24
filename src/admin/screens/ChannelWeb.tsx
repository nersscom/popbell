import { useEffect, useRef, useState } from 'preact/hooks';
import type { InstallCheck } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { isLocalhost, readAddress, snippetFor } from '../lib/address.ts';
import { api } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { tagManagerSnippet } from '../lib/samples.ts';
import { putSite, toast } from '../lib/store.ts';
import { Button, CodeBlock, CopyButton, ErrorNotice, Snippet } from '../ui/basics.tsx';
import { Choice, TextField } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';
import type { PlaceProps } from './Channels.tsx';

type Way = 'html' | 'wordpress' | 'gtm';

export function WebPlace({ site, publicUrl, rest }: PlaceProps) {
  const [way, setWay] = useState<Way>('html');
  const w = t.value.channels.web;
  const code = way === 'gtm' ? tagManagerSnippet(publicUrl, site.id) : snippetFor(publicUrl, site.id);
  return (
    <>
      <section class="step">
        <h2>{w.title}</h2>
        <p class="step-intro">{w.body}</p>
        <Choice label={w.how} value={way} options={w.ways} onChange={setWay} />
        {way === 'gtm' ? <CodeBlock code={code} /> : <Snippet code={code} primary />}
        <p>{w.steps[way]}</p>
        {isLocalhost(publicUrl) && <p class="hint">{t.value.settings.publicUrlMissing}</p>}
        <CopyButton small text={w.colleagueText(site.name, code)} label={w.colleague} />
      </section>
      <Check site={site} publicUrl={publicUrl} rest={rest} />
    </>
  );
}

/** channels/web/check scrolls here. */
function Check({ site, publicUrl, rest }: PlaceProps) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (rest[1] === 'check') box.current?.scrollIntoView();
  }, [rest]);
  const [url, setUrl] = useState(site.baseUrl);
  const [found, setFound] = useState<InstallCheck | null>(null);
  const { busy, error, run } = useAction();
  const c = t.value.channels.check;
  const address = readAddress(url);
  const check = () => run(async () => setFound(await api.checkInstall(site.id, address!)));
  const allow = (origin: string) =>
    run(async () => {
      putSite(await api.updateSite(site.id, { allowedOrigins: [...site.allowedOrigins, origin] }));
      toast(c.allowed);
      setFound(await api.checkInstall(site.id, found!.url));
    });
  return (
    <section class="step" ref={box}>
      <h2>{c.title}</h2>
      <p class="step-intro">{c.body}</p>
      <form
        class="ask-line"
        onSubmit={(e) => {
          e.preventDefault();
          if (address) check();
        }}
      >
        <TextField label={c.address} value={url} onInput={setUrl} />
        <Button type="submit" busy={busy} disabled={!address}>
          {found ? c.again : c.action}
        </Button>
      </form>
      <ErrorNotice error={error} />
      {found && <Verdict found={found} publicUrl={publicUrl} busy={busy} onAllow={allow} />}
    </section>
  );
}

function Verdict({
  found: { result, url, detail },
  publicUrl,
  busy,
  onAllow,
}: {
  found: InstallCheck;
  publicUrl: string;
  busy: boolean;
  onAllow: (origin: string) => void;
}) {
  const c = t.value.channels.check;
  const [title, body] = c.results[result];
  const ok = result === 'ok';
  const { origin } = new URL(url);
  return (
    <div class={ok ? 'verdict is-ok' : 'verdict'} role="status">
      <Icon name={ok ? 'check' : 'alert'} size={18} />
      <div>
        <strong>{title}</strong>
        <p>{body}</p>
        {result === 'csp' && <Snippet code={publicUrl} />}
        {result === 'origin' && (
          <Button small busy={busy} onClick={() => onAllow(origin)}>
            {c.allow(origin)}
          </Button>
        )}
        {!ok && detail && (
          <details>
            <summary>{c.detail}</summary>
            <code>{detail}</code>
          </details>
        )}
      </div>
    </div>
  );
}
