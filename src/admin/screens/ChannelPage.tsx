import { useState } from 'preact/hooks';
import type { AdminSite, SiteSettings } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import type { channelsZh } from '../i18n/sections/channels.ts';
import { isLocalhost } from '../lib/address.ts';
import { api } from '../lib/api.ts';
import { useAction, useLoad } from '../lib/hooks.ts';
import { appSample, chatPageUrl, frameSnippet } from '../lib/samples.ts';
import { putSite } from '../lib/store.ts';
import { Button, CodeBlock, ErrorNotice, LinkButton, Snippet } from '../ui/basics.tsx';
import { Choice, SwitchField } from '../ui/fields.tsx';
import { QrCode, saveQrCode } from '../ui/QrCode.tsx';
import type { PlaceProps } from './Channels.tsx';

/** Switches a way in on or off right away. There is nothing to compare or to save together. */
export function useChannels(site: AdminSite) {
  const { busy, error, run } = useAction();
  const save = (channels: Partial<SiteSettings['channels']>) =>
    run(async () => putSite(await api.updateSite(site.id, { settings: { channels } })));
  return { busy, error, save };
}

function PageSwitch({ site }: { site: AdminSite }) {
  const { error, save } = useChannels(site);
  const p = t.value.channels.page;
  return (
    <>
      <SwitchField
        label={p.on}
        hint={p.onHint}
        checked={site.settings.channels.page}
        onChange={(page) => save({ page })}
      />
      <ErrorNotice error={error} />
    </>
  );
}

export function ChatPagePlace({ site, publicUrl }: PlaceProps) {
  const p = t.value.channels.page;
  const url = chatPageUrl(publicUrl, site.id);
  return (
    <>
      <section class="step">
        <h2>{p.title}</h2>
        <p class="step-intro">{p.body}</p>
        <PageSwitch site={site} />
        {site.settings.channels.page && (
          <div class="hand-out">
            <QrCode text={url} label={p.qr} />
            <div>
              <Snippet code={url} primary />
              <div class="row">
                <LinkButton small href={url} blank>
                  {p.open}
                </LinkButton>
                <Button small icon="download" onClick={() => saveQrCode(url, site.name)}>
                  {p.save}
                </Button>
              </div>
              {isLocalhost(publicUrl) && <p class="hint">{t.value.settings.publicUrlMissing}</p>}
            </div>
          </div>
        )}
      </section>
      {site.settings.channels.page && (
        <section class="step">
          <h2>{p.frame}</h2>
          <p class="step-intro">{p.frameHint}</p>
          <CodeBlock code={frameSnippet(publicUrl, site.id, site.name)} />
        </section>
      )}
    </>
  );
}

type Platform = keyof typeof channelsZh.app.platforms;

export function AppPlace({ site, publicUrl }: PlaceProps) {
  const [platform, setPlatform] = useState<Platform>('ios');
  const a = t.value.channels.app;
  const on = site.settings.channels.page;
  const sample = useLoad(
    (signal) => appSample(platform, publicUrl, site.id, signal),
    [platform, publicUrl, site.id],
  );
  return (
    <section class="step">
      <h2>{a.title}</h2>
      <p class="step-intro">{a.body}</p>
      {!on && (
        <>
          <p>{a.needsPage}</p>
          <PageSwitch site={site} />
        </>
      )}
      {on && (
        <>
          <Snippet code={chatPageUrl(publicUrl, site.id)} />
          <p>
            {a.context} <code>{`?title=${a.contextTitle}`}</code>
          </p>
          <Choice label={a.platform} value={platform} options={a.platforms} onChange={setPlatform} />
          <ErrorNotice error={sample.error} retry={sample.reload} />
          {sample.data && <CodeBlock code={sample.data} />}
        </>
      )}
    </section>
  );
}
