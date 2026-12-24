import { useState } from 'preact/hooks';
import type { AdminSite, PinnedSuggestion, SiteSettings } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { isHexColor, toLongHex } from '../lib/color.ts';
import { useAction, useForm, useLoad } from '../lib/hooks.ts';
import { inRange } from '../lib/limits.ts';
import { lang, putSite, toast } from '../lib/store.ts';
import { Button, PageHead, Segmented } from '../ui/basics.tsx';
import { Choice, LinesField, NumberField, SwitchField, TextField } from '../ui/fields.tsx';
import { SaveBar } from '../ui/overlays.tsx';
import { WidgetPreview } from '../ui/WidgetPreview.tsx';
import { Section } from './Settings.tsx';

type Behavior = Pick<
  SiteSettings['behavior'],
  'proactive' | 'selectionAsk' | 'hideOn' | 'starters' | 'pinned'
>;
interface LookForm {
  appearance: SiteSettings['appearance'];
  behavior: Behavior;
}

const FIRST_COLOR = '#00756c';
const MAX_OFFSET = 400;

const toForm = ({ settings: { appearance, behavior } }: AdminSite): LookForm => ({
  appearance,
  behavior: {
    proactive: behavior.proactive,
    selectionAsk: behavior.selectionAsk,
    hideOn: behavior.hideOn,
    starters: behavior.starters,
    pinned: behavior.pinned,
  },
});

export function Appearance({ site }: { site: AdminSite }) {
  const form = useForm(toForm(site));
  const { busy, error, run } = useAction();
  const [tried, setTried] = useState(false);
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  const { appearance, behavior } = form.value;
  const a = t.value.appearance;
  const patch = (change: Partial<LookForm['appearance']>) =>
    form.patch({ appearance: { ...appearance, ...change } });
  const patchBehavior = (change: Partial<Behavior>) => form.patch({ behavior: { ...behavior, ...change } });

  const invalid =
    !(appearance.accent === 'auto' || isHexColor(appearance.accent)) ||
    ![appearance.offsetX, appearance.offsetY].every((n) => inRange(n, 0, MAX_OFFSET)) ||
    behavior.pinned.some(isIncomplete);

  const save = () => {
    if (invalid) {
      setTried(true);
      setView('edit');
      return;
    }
    run(async () => {
      const saved = await api.updateSite(site.id, { settings: form.value });
      putSite(saved);
      form.commit(toForm(saved));
      toast(t.value.common.saved);
    });
  };

  return (
    <>
      <PageHead title={t.value.nav.appearance}>
        <div class="look-switch">
          <Segmented
            label={a.preview}
            value={view}
            onChange={setView}
            options={[
              { value: 'edit', label: a.form },
              { value: 'preview', label: a.preview },
            ]}
          />
        </div>
      </PageHead>
      <div class="look" data-view={view}>
        <div class="look-form">
          <Section id="look" title={a.look}>
            <Accent value={appearance.accent} onChange={(accent) => patch({ accent })} />
            <Choice
              label={a.theme}
              value={appearance.theme}
              options={a.themes}
              onChange={(theme) => patch({ theme })}
            />
            <Choice
              label={a.view}
              hint={a.viewHint}
              value={appearance.view}
              options={a.views}
              onChange={(view) => patch({ view })}
            />
            <Choice
              label={a.position}
              value={appearance.position}
              options={a.positions}
              onChange={(position) => patch({ position })}
            />
            <Choice
              label={a.launcher}
              value={appearance.launcher}
              options={a.launchers}
              onChange={(launcher) => patch({ launcher })}
            />
            {appearance.launcher === 'bar' && (
              <TextField
                label={a.launcherLabel}
                optional
                placeholder={a.launcherLabelPlaceholder}
                maxLength={40}
                value={appearance.launcherLabel}
                onInput={(launcherLabel) => patch({ launcherLabel })}
              />
            )}
            <div class="pair">
              <Offset
                label={a.offsetX}
                value={appearance.offsetX}
                onInput={(offsetX) => patch({ offsetX })}
              />
              <Offset
                label={a.offsetY}
                value={appearance.offsetY}
                onInput={(offsetY) => patch({ offsetY })}
              />
            </div>
          </Section>

          <Section id="texts" title={a.texts} intro={a.emptyUsesDefault}>
            <Choice
              label={a.lang}
              value={appearance.lang}
              options={a.langs}
              onChange={(value) => patch({ lang: value })}
            />
            <TextField
              label={a.title}
              placeholder={site.name}
              maxLength={60}
              value={appearance.title}
              onInput={(title) => patch({ title })}
            />
            <TextField
              label={a.welcome}
              placeholder={a.welcomePlaceholder}
              maxLength={500}
              value={appearance.welcome}
              onInput={(welcome) => patch({ welcome })}
            />
            <TextField
              label={a.subtitle}
              placeholder={a.subtitlePlaceholder}
              maxLength={120}
              value={appearance.subtitle}
              onInput={(subtitle) => patch({ subtitle })}
            />
            <TextField
              label={a.disclosure}
              hint={a.disclosureHint}
              placeholder={a.disclosurePlaceholder}
              optional
              maxLength={120}
              value={appearance.disclosure}
              onInput={(disclosure) => patch({ disclosure })}
            />
            <SwitchField
              label={a.branding}
              checked={appearance.showBranding}
              onChange={(showBranding) => patch({ showBranding })}
            />
          </Section>

          <Section id="questions" title={a.questions}>
            <LinesField
              label={a.starters}
              hint={a.startersHint}
              placeholder={a.startersPlaceholder}
              value={behavior.starters}
              onInput={(starters) => patchBehavior({ starters })}
            />
            <Pinned tried={tried} value={behavior.pinned} onChange={(pinned) => patchBehavior({ pinned })} />
          </Section>

          <Section id="behavior" title={a.behavior}>
            <SwitchField
              label={a.proactive}
              hint={a.proactiveHint}
              checked={behavior.proactive}
              onChange={(proactive) => patchBehavior({ proactive })}
            />
            <SwitchField
              label={a.selection}
              hint={a.selectionHint}
              checked={behavior.selectionAsk}
              onChange={(selectionAsk) => patchBehavior({ selectionAsk })}
            />
            <LinesField
              label={a.hideOn}
              hint={a.hideOnHint}
              optional
              rows={2}
              class="mono"
              value={behavior.hideOn}
              onInput={(hideOn) => patchBehavior({ hideOn })}
            />
          </Section>
        </div>
        <Preview site={site} form={form.value} />
      </div>
      <SaveBar
        dirty={form.dirty}
        busy={busy}
        error={error}
        invalid={invalid}
        onSave={save}
        onReset={form.reset}
      />
    </>
  );
}

const isHome = (url: string, baseUrl: string) => url.replace(/\/$/, '') === baseUrl.replace(/\/$/, '');

function Preview({ site, form }: { site: AdminSite; form: LookForm }) {
  const [state, setState] = useState<'open' | 'closed'>('open');
  const a = t.value.appearance;
  // A real page with its own generated questions says more than an invented one.
  const pages = useLoad((signal) => api.documents(site.id, { limit: 30 }, signal), [site.id]);
  const usable = pages.data?.items.filter((d) => d.kind === 'page' && d.suggestions.length > 0) ?? [];
  const page = usable.find((d) => d.url && isHome(d.url, site.baseUrl)) ?? usable[0];
  const pinned = form.behavior.pinned.find((p) => p.questions.length > 0);
  return (
    <aside class="look-preview">
      <div class="preview-head">
        <h2>{a.preview}</h2>
        <Segmented
          label={a.preview}
          value={state}
          onChange={setState}
          options={[
            { value: 'open', label: a.previewOpen },
            { value: 'closed', label: a.previewClosed },
          ]}
        />
      </div>
      <WidgetPreview
        appearance={form.appearance}
        siteName={site.name}
        pageName={page?.title ?? site.name}
        pageQuestions={(pinned?.questions ?? page?.suggestions ?? []).slice(0, 3)}
        starters={form.behavior.starters.slice(0, 3)}
        proactive={form.behavior.proactive}
        open={state === 'open'}
        fallback={{ lang: lang.value, dark: document.documentElement.dataset.theme === 'dark' }}
      />
      <p class="hint">{a.previewNote}</p>
    </aside>
  );
}

function Accent({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const a = t.value.appearance;
  const auto = value === 'auto';
  const [custom, setCustom] = useState(auto ? FIRST_COLOR : value);
  const pick = (next: string) => {
    setCustom(next);
    onChange(next);
  };
  const valid = isHexColor(custom);
  return (
    <>
      <Choice
        label={a.accent}
        hint={auto ? a.accentAutoHint : undefined}
        value={auto ? 'auto' : 'custom'}
        options={{ auto: a.accentAuto, custom: a.accentCustom }}
        onChange={(mode) => onChange(mode === 'auto' ? 'auto' : custom)}
      />
      {!auto && (
        <div class={valid ? 'field' : 'field has-error'}>
          <div class="swatches">
            <input
              type="color"
              aria-label={a.accent}
              value={valid ? toLongHex(custom) : FIRST_COLOR}
              onInput={(e) => pick(e.currentTarget.value)}
            />
            <input
              type="text"
              class="mono"
              aria-label={a.accent}
              aria-invalid={!valid}
              maxLength={7}
              spellcheck={false}
              value={custom}
              onInput={(e) => pick(e.currentTarget.value.trim())}
            />
          </div>
          {!valid && <p class="hint hint-error">{a.accentInvalid}</p>}
        </div>
      )}
    </>
  );
}

function Offset({
  label,
  value,
  onInput,
}: {
  label: string;
  value: number;
  onInput: (value: number) => void;
}) {
  return (
    <NumberField
      label={label}
      suffix="px"
      min={0}
      max={MAX_OFFSET}
      value={value}
      onInput={onInput}
      error={inRange(value, 0, MAX_OFFSET) ? null : t.value.settings.range('0', String(MAX_OFFSET))}
    />
  );
}

const isIncomplete = (item: PinnedSuggestion) => !item.pattern.trim() || !item.questions.length;

function Pinned({
  tried,
  value,
  onChange,
}: {
  /** Saving was refused: name the empty fields. */
  tried: boolean;
  value: PinnedSuggestion[];
  onChange: (value: PinnedSuggestion[]) => void;
}) {
  const a = t.value.appearance;
  const update = (index: number, change: Partial<PinnedSuggestion>) =>
    onChange(value.map((item, i) => (i === index ? { ...item, ...change } : item)));
  return (
    <div class="field">
      <span class="label">{a.pinned}</span>
      <div class="stack">
        <p class="hint">{a.pinnedHint}</p>
        {value.map((item, i) => (
          // Entries have no identity and are never reordered
          <div key={i} class="pinned">
            <TextField
              label={a.pinnedPattern}
              placeholder="/pricing/**"
              value={item.pattern}
              error={tried && !item.pattern.trim() ? a.pinnedNoPattern : null}
              onInput={(pattern) => update(i, { pattern })}
            />
            <LinesField
              label={a.pinnedQuestions}
              rows={2}
              value={item.questions}
              error={tried && !item.questions.length ? a.pinnedNoQuestions : null}
              onInput={(questions) => update(i, { questions })}
            />
            <Button
              small
              tone="ghost"
              icon="trash"
              onClick={() => onChange(value.filter((_, at) => at !== i))}
            >
              {t.value.common.remove}
            </Button>
          </div>
        ))}
        <div>
          <Button small icon="plus" onClick={() => onChange([...value, { pattern: '', questions: [] }])}>
            {a.pinnedAdd}
          </Button>
        </div>
      </div>
    </div>
  );
}
