import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  type AdminSite,
  DEFAULT_SETTINGS,
  type Lang,
  type NotifyTestResult,
  type SiteSettings,
} from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { isOrigin, readAddress } from '../lib/address.ts';
import { api } from '../lib/api.ts';
import { extension, type FormPart } from '../lib/extension.ts';
import { formatNumber } from '../lib/format.ts';
import { useAction, useForm } from '../lib/hooks.ts';
import { inRange, LIMIT_FIELDS } from '../lib/limits.ts';
import { navigate } from '../lib/router.ts';
import { ask, dropSite, forgetChanges, lang, putSite, toast } from '../lib/store.ts';
import { timeZones } from '../lib/time-zones.ts';
import { Button, ErrorNotice, Notice, PageHead } from '../ui/basics.tsx';
import {
  AreaField,
  Choice,
  LinesField,
  NumberField,
  SelectField,
  SwitchField,
  TextField,
} from '../ui/fields.tsx';
import { SaveBar } from '../ui/overlays.tsx';

const toForm = (site: AdminSite) => {
  const { behavior, limits, privacy } = site.settings;
  return {
    name: site.name,
    baseUrl: site.baseUrl,
    allowedOrigins: site.allowedOrigins,
    behavior: {
      autoLearn: behavior.autoLearn,
      instructions: behavior.instructions,
      timeZone: behavior.timeZone,
      handoff: behavior.handoff,
      leads: behavior.leads,
      webhookUrl: behavior.webhookUrl,
      weekly: behavior.weekly,
    },
    limits,
    privacy,
  };
};

/** Monday, 01:00 UTC, as the clock of this computer shows it. */
export function summaryTime(language: Lang, now = new Date()): string {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 1));
  monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7));
  const text = monday.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-GB', {
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
  // Chinese output has no space before the digits; the rest of the interface has one.
  return text.replace(/(\p{Script=Han})(?=\d)/u, '$1 ');
}

/** Only an address that was reached has said something. */
function notSent({ problem, detail }: Extract<NotifyTestResult, { ok: false }>): string {
  const w = t.value.notify;
  return problem === 'refused' && detail ? `${w.refused} ${w.detail(detail)}` : w[problem];
}

/** Sends a summary at once: shows what arrives, and finds out whether anything does. */
function NotifyTest({ site, saved }: { site: AdminSite; saved: boolean }) {
  const { busy, error, run } = useAction();
  const [result, setResult] = useState<NotifyTestResult | null>(null);
  const w = t.value.notify;
  const send = () => run(async () => setResult(await api.testNotify(site.id)));
  return (
    <div class="field">
      <div class="row">
        <Button busy={busy} disabled={!saved} onClick={send}>
          {w.test}
        </Button>
        {!saved && <span class="hint">{w.saveFirst}</span>}
      </div>
      {error !== null && !busy && <ErrorNotice error={error} />}
      {result && saved && !busy && (
        <Notice tone={result.ok ? 'ok' : 'warn'}>{result.ok ? w.sent : notSent(result)}</Notice>
      )}
    </div>
  );
}

const isHttpUrl = (text: string) => /^https?:\/\//i.test(text.trim()) && URL.canParse(text.trim());

/** settings · settings/<section> scrolls there. */
export function Settings({ site, rest }: { site: AdminSite; rest: string[] }) {
  const form = useForm(toForm(site));
  const { busy, error, run } = useAction();
  const s = t.value.settings;
  const { name, baseUrl, allowedOrigins, behavior, limits, privacy } = form.value;
  const section = rest[0];
  const place = extension.value.settings;
  const part = useRef<FormPart | null>(null);
  const [partState, setPartState] = useState({ dirty: false, invalid: false });
  const takePart = (next: FormPart) => {
    part.current = next;
    const { dirty, invalid } = next;
    if (dirty !== partState.dirty || invalid !== partState.invalid) setPartState({ dirty, invalid });
  };
  // `rest` is another array each time the section is chosen, even if it is the same one again.
  useEffect(() => {
    if (section) document.getElementById(`settings-${section}`)?.scrollIntoView();
    // The part of an add-on may arrive later than the page.
  }, [rest, place?.id === section]);

  const patchBehavior = (change: Partial<typeof behavior>) =>
    form.patch({ behavior: { ...behavior, ...change } });
  const patchHandoff = (change: Partial<typeof behavior.handoff>) =>
    patchBehavior({ handoff: { ...behavior.handoff, ...change } });
  const patchLimits = (change: Partial<SiteSettings['limits']>) =>
    form.patch({ limits: { ...limits, ...change } });
  const patchPrivacy = (change: Partial<SiteSettings['privacy']>) =>
    form.patch({ privacy: { ...privacy, ...change } });

  const badOrigin = allowedOrigins.find((origin) => !isOrigin(origin));
  const n = (value: number) => value.toLocaleString(lang.value === 'zh' ? 'zh-CN' : 'en-US');
  const rangeError = (value: number, min: number, max: number) =>
    inRange(value, min, max) ? null : s.range(n(min), n(max));
  const problems = {
    name: name.trim() ? null : s.nameMissing,
    baseUrl: readAddress(baseUrl) ? null : t.value.setup.addressInvalid,
    origins: badOrigin === undefined ? null : s.originInvalid(badOrigin),
    handoffUrl: !behavior.handoff.url || isHttpUrl(behavior.handoff.url) ? null : s.urlInvalid,
    webhook: !behavior.webhookUrl || isHttpUrl(behavior.webhookUrl) ? null : s.urlInvalid,
    retention: rangeError(privacy.retentionDays, 1, 3650),
  };
  const invalid =
    partState.invalid ||
    Object.values(problems).some(Boolean) ||
    LIMIT_FIELDS.some((f) => !inRange(limits[f.key], f.min, f.max));

  const save = () => {
    if (invalid) return;
    run(async () => {
      if (form.dirty) {
        const { name, baseUrl, allowedOrigins, ...settings } = form.value;
        const saved = await api.updateSite(site.id, {
          name,
          baseUrl: readAddress(baseUrl)!,
          // Left out when untouched: the server then adds the new address by itself.
          allowedOrigins: same(allowedOrigins, site.allowedOrigins) ? undefined : allowedOrigins,
          settings,
        });
        putSite(saved);
        form.commit(toForm(saved));
      }
      if (partState.dirty) await part.current!.save();
      toast(t.value.common.saved);
    });
  };

  const remove = async () => {
    const sure = await ask({
      title: s.dangerTitle(site.name),
      body: s.dangerBody,
      confirm: t.value.common.delete,
      danger: true,
      typed: site.name,
    });
    if (!sure) return;
    try {
      await api.deleteSite(site.id);
      forgetChanges();
      dropSite(site.id);
      navigate('#/');
      toast(s.deletedSite);
    } catch (e) {
      toast(describeError(e), 'error');
    }
  };

  return (
    <>
      <PageHead title={t.value.nav.settings} />
      <div class="settings">
        <Section id="site" found={section === 'site'} title={s.site}>
          <TextField
            label={s.name}
            hint={s.nameHint}
            error={problems.name}
            value={name}
            maxLength={80}
            onInput={(v) => form.patch({ name: v })}
          />
          <TextField
            label={s.address}
            hint={s.addressHint}
            error={problems.baseUrl}
            value={baseUrl}
            onInput={(v) => form.patch({ baseUrl: v })}
          />
          <LinesField
            label={s.origins}
            hint={s.originsHint}
            error={problems.origins}
            class="mono"
            value={allowedOrigins}
            onInput={(v) => form.patch({ allowedOrigins: v })}
          />
          <SwitchField
            label={s.autoLearn}
            hint={s.autoLearnHint}
            checked={behavior.autoLearn}
            onChange={(autoLearn) => patchBehavior({ autoLearn })}
          />
        </Section>

        <Section id="answers" found={section === 'answers'} title={s.assistant}>
          <AreaField
            label={s.instructions}
            hint={s.instructionsHint}
            placeholder={s.instructionsPlaceholder}
            rows={5}
            maxLength={4000}
            value={behavior.instructions}
            onInput={(instructions) => patchBehavior({ instructions })}
          />
          <SelectField
            label={s.timeZone}
            hint={s.timeZoneHint}
            value={behavior.timeZone}
            options={[
              { value: '', label: s.serverTimeZone },
              ...timeZones(site.settings.behavior.timeZone).map((zone) => ({
                value: zone,
                label: zone.replaceAll('_', ' '),
              })),
            ]}
            onChange={(timeZone) => patchBehavior({ timeZone })}
          />
        </Section>
        {place && (
          <Section
            id={place.id}
            found={section === place.id}
            title={place.title[lang.value]}
            intro={place.intro?.[lang.value]}
          >
            <place.view site={site} form={takePart} />
          </Section>
        )}

        <Section id="handoff" found={section === 'handoff'} title={s.handoff}>
          <SwitchField
            label={s.handoffEnabled}
            hint={s.handoffHint}
            checked={behavior.handoff.enabled}
            onChange={(enabled) => patchHandoff({ enabled })}
          />
          {behavior.handoff.enabled && (
            <>
              <SwitchField
                label={s.handoffLive}
                hint={s.handoffLiveHint}
                checked={behavior.handoff.live}
                onChange={(live) => patchHandoff({ live })}
              />
              <TextField
                label={s.handoffText}
                optional
                placeholder={s.handoffTextPlaceholder}
                maxLength={200}
                value={behavior.handoff.text}
                onInput={(text) => patchHandoff({ text })}
              />
              <TextField
                label={s.handoffUrl}
                hint={s.handoffUrlHint}
                error={problems.handoffUrl}
                optional
                type="url"
                placeholder="https://"
                value={behavior.handoff.url}
                onInput={(url) => patchHandoff({ url })}
              />
            </>
          )}
        </Section>

        <Section id="leads" found={section === 'leads'} title={t.value.leads.settings}>
          <SwitchField
            label={t.value.leads.enabled}
            hint={t.value.leads.enabledHint}
            checked={behavior.leads.enabled}
            onChange={(enabled) => patchBehavior({ leads: { ...behavior.leads, enabled } })}
          />
          {behavior.leads.enabled && (
            <TextField
              label={t.value.leads.text}
              optional
              placeholder={t.value.leads.textPlaceholder}
              maxLength={200}
              value={behavior.leads.text}
              onInput={(text) => patchBehavior({ leads: { ...behavior.leads, text } })}
            />
          )}
        </Section>

        <Section id="notify" found={section === 'notify'} title={t.value.notify.title}>
          <TextField
            label={s.webhook}
            hint={s.webhookHint}
            error={problems.webhook}
            optional
            type="url"
            placeholder="https://"
            value={behavior.webhookUrl}
            onInput={(webhookUrl) => patchBehavior({ webhookUrl })}
          />
          {behavior.webhookUrl && !problems.webhook && (
            <>
              <SwitchField
                label={t.value.notify.weekly}
                hint={t.value.notify.weeklyHint(summaryTime(lang.value))}
                checked={behavior.weekly}
                onChange={(weekly) => patchBehavior({ weekly })}
              />
              <NotifyTest site={site} saved={behavior.webhookUrl === site.settings.behavior.webhookUrl} />
            </>
          )}
        </Section>

        <Section id="limits" found={section === 'limits'} title={s.limits} intro={s.limitsBody}>
          <div class="pair">
            {LIMIT_FIELDS.map((f) => {
              const standard = DEFAULT_SETTINGS.limits[f.key];
              const value = limits[f.key];
              return (
                <NumberField
                  key={f.key}
                  label={s[f.text]}
                  hint={`${s[`${f.text}Hint`]}${value === standard ? '' : ` ${s.defaultValue(n(standard))}`}`}
                  error={rangeError(value, f.min, f.max)}
                  suffix={value >= 10_000 ? `= ${formatNumber(value, lang.value)}` : undefined}
                  min={f.min}
                  max={f.max}
                  value={value}
                  onInput={(next) => patchLimits({ [f.key]: next })}
                />
              );
            })}
          </div>
          <Choice
            label={s.pow}
            hint={limits.pow === 'off' ? s.powOffWarning : s.powHint}
            value={limits.pow}
            options={s.pows}
            onChange={(pow) => patchLimits({ pow })}
          />
          {!same(limits, DEFAULT_SETTINGS.limits) && (
            <Button small icon="refresh" onClick={() => form.patch({ limits: DEFAULT_SETTINGS.limits })}>
              {s.resetDefaults}
            </Button>
          )}
        </Section>

        <Section id="privacy" found={section === 'privacy'} title={s.privacy}>
          <SwitchField
            label={s.redact}
            hint={s.redactHint}
            checked={privacy.redactPii}
            onChange={(redactPii) => patchPrivacy({ redactPii })}
          />
          <NumberField
            label={s.retention}
            hint={s.retentionHint}
            error={problems.retention}
            min={1}
            max={3650}
            value={privacy.retentionDays}
            onInput={(retentionDays) => patchPrivacy({ retentionDays })}
          />
        </Section>

        <Section id="danger" found={section === 'danger'} title={s.danger} intro={s.dangerBody}>
          <Button tone="danger" icon="trash" onClick={remove}>
            {s.dangerAction}
          </Button>
        </Section>
      </div>
      <SaveBar
        dirty={form.dirty || partState.dirty}
        busy={busy}
        error={error}
        invalid={invalid}
        onSave={save}
        onReset={() => {
          form.reset();
          part.current?.reset();
        }}
      />
    </>
  );
}

export function Section({
  id,
  title,
  intro,
  found,
  children,
}: {
  id: string;
  title: string;
  intro?: string;
  /** Somebody was led here. At the end of the page it cannot come to the top, so it is marked. */
  found?: boolean;
  children: ComponentChildren;
}) {
  return (
    <section class="section" id={`settings-${id}`}>
      <header>
        <h2>{found ? <mark>{title}</mark> : title}</h2>
        {intro && <p>{intro}</p>}
      </header>
      <div class="section-body">{children}</div>
    </section>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
