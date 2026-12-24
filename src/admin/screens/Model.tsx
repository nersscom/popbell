import type { ComponentChildren } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import {
  type AdminLlm,
  type LlmFailure,
  type LlmInput,
  type LlmTestInput,
  type LlmTestResult,
  MAX_BACKUPS,
} from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { isLocalhost } from '../lib/address.ts';
import { api } from '../lib/api.ts';
import { invites } from '../lib/attention.ts';
import { formatDuration, formatMoment } from '../lib/format.ts';
import { type Form, useAction, useForm, useLoad } from '../lib/hooks.ts';
import {
  originOf,
  PREP_PRESETS,
  PRESETS,
  type Preset,
  type PresetId,
  presetById,
  presetOf,
} from '../lib/providers.ts';
import { modelReason } from '../lib/reasons.ts';
import { sitePath } from '../lib/router.ts';
import { currentSite, lang, toast } from '../lib/store.ts';
import { Button, ErrorNotice, LinkButton, Notice, PageHead, Skeleton } from '../ui/basics.tsx';
import { SwitchField, TextField } from '../ui/fields.tsx';

/** Above this, visitors notice the pause before the first word. */
const SLOW_MS = 2500;

/** `null` keeps the stored key, '' removes it. */
type Key = string | null;

interface ServiceForm {
  preset: PresetId;
  baseUrl: string;
  model: string;
  key: Key;
}
interface AnswersForm extends ServiceForm {
  embedding: { enabled: boolean; baseUrl: string; model: string; key: Key };
}

type SavedService = Pick<AdminLlm, 'provider' | 'baseUrl' | 'model' | 'hasApiKey'>;
type OnSaved = (update: AdminLlm | ((now: AdminLlm) => AdminLlm)) => void;

const toService = (saved: SavedService): ServiceForm => ({
  preset: presetOf(saved),
  baseUrl: saved.baseUrl,
  model: saved.model,
  key: null,
});

const toAnswers = (llm: AdminLlm): AnswersForm => ({
  ...toService(llm),
  embedding: {
    enabled: llm.embedding.enabled,
    baseUrl: llm.embedding.baseUrl,
    model: llm.embedding.model,
    key: null,
  },
});

const toBackup =
  (index: number) =>
  ({ backups }: AdminLlm): ServiceForm => {
    const backup = backups[index];
    return backup ? toService(backup) : { preset: 'none', baseUrl: '', model: '', key: null };
  };

const toPrep = ({ prep }: AdminLlm): ServiceForm =>
  prep.separate ? toService(prep) : { preset: 'same', baseUrl: '', model: '', key: null };

const serviceInput = ({ preset, baseUrl, model, key }: ServiceForm) => ({
  provider: presetById(preset).provider,
  baseUrl: baseUrl.trim(),
  model: model.trim(),
  apiKey: key ?? undefined,
});

export function Model() {
  const llm = useLoad(api.llm, []);
  const [adding, setAdding] = useState(false);
  const count = llm.data?.backups.length ?? 0;
  // One backup is usually enough, so the place for another one waits until somebody asks for it.
  const slots = count === 0 ? 1 : Math.min(MAX_BACKUPS, adding ? count + 1 : count);
  return (
    <>
      <PageHead title={t.value.nav.model} intro={t.value.model.intro} />
      <ErrorNotice error={llm.error} retry={llm.reload} />
      {!llm.data && llm.loading && <Skeleton />}
      {llm.data && (
        <>
          <AnswersModel saved={llm.data} onSaved={llm.set} />
          {llm.data.provider !== 'none' &&
            Array.from({ length: slots }, (_, index) => (
              <BackupModel key={index} index={index} saved={llm.data!} onSaved={llm.set} />
            ))}
          {llm.data.provider !== 'none' && count > 0 && slots < MAX_BACKUPS && (
            <p class="add-backup">
              <Button icon="plus" onClick={() => setAdding(true)}>
                {t.value.model.addBackup}
              </Button>
            </p>
          )}
          <PrepModel saved={llm.data} onSaved={llm.set} />
        </>
      )}
    </>
  );
}

function AnswersModel({ saved, onSaved }: { saved: AdminLlm; onSaved: OnSaved }) {
  const editor = useEditor({ use: 'answers' }, saved, toAnswers, onSaved);
  const { form } = editor;
  const m = t.value.model;
  const { baseUrl, embedding } = form.value;
  const preset = presetById(form.value.preset);
  const patchEmbedding = (change: Partial<AnswersForm['embedding']>) =>
    form.patch({ embedding: { ...embedding, ...change } });

  const keyKept = saved.hasApiKey && originOf(baseUrl) === originOf(saved.baseUrl);
  const embeddingUrl = embedding.baseUrl || (preset.provider === 'openai' ? baseUrl : '');
  const embeddingKept =
    saved.embedding.hasApiKey &&
    originOf(embeddingUrl) === originOf(saved.embedding.baseUrl || saved.baseUrl);
  const problems = {
    ...findProblems(form.value, saved, keyKept),
    embeddingModel: embedding.enabled && !embedding.model.trim() ? m.modelMissing : null,
    embeddingUrl:
      embedding.enabled && embedding.baseUrl && !originOf(embedding.baseUrl)
        ? t.value.settings.urlInvalid
        : null,
  };
  const show = (problem: string | null) => (editor.tried ? problem : null);
  const input = (): LlmInput => ({
    ...serviceInput(form.value),
    embedding: {
      enabled: embedding.enabled,
      baseUrl: embedding.baseUrl.trim(),
      model: embedding.model.trim(),
      apiKey: embedding.key ?? undefined,
    },
  });

  return (
    <EditorForm
      editor={editor}
      title={m.answers}
      note={m.answersNote}
      input={input}
      valid={Object.values(problems).every((p) => p === null)}
      testable={preset.provider !== 'none' || embedding.enabled}
      outcome={aboutPace}
      next={preset.provider !== 'none' && <ToPrep />}
    >
      {saved.source === 'env' && <Notice tone="info">{m.fromEnv}</Notice>}
      <LastFailure failure={saved.failure} baseUrl={saved.baseUrl}>
        {saved.backups.some(({ failure }) => !failure) ? m.backupAnswers : m.quotesAnswer}
      </LastFailure>
      <Presets presets={PRESETS} editor={editor} restore={toService(saved)} />
      {preset.provider === 'none' ? (
        <p class="lead">{m.noneBody}</p>
      ) : (
        <ServiceFields
          models={preset.models}
          form={form}
          problems={editor.tried ? problems : null}
          keyStored={keyKept}
          keyHint={preset.needsKey ? undefined : m.keyOptional}
        />
      )}

      <section class="panel fields">
        <SwitchField
          label={m.embeddingEnable}
          hint={m.embeddingHint}
          checked={embedding.enabled}
          onChange={(enabled) =>
            patchEmbedding({ enabled, model: embedding.model || (enabled ? (preset.embedding ?? '') : '') })
          }
        />
        {embedding.enabled && (
          <>
            <TextField
              label={m.baseUrl}
              hint={preset.provider === 'openai' ? m.embeddingUrlHint : m.embeddingUrlOpenAi}
              type="url"
              placeholder={(preset.provider === 'openai' && baseUrl) || 'https://api.openai.com/v1'}
              value={embedding.baseUrl}
              error={show(problems.embeddingUrl)}
              onInput={(value) => patchEmbedding({ baseUrl: value })}
            />
            <TextField
              label={m.model}
              hint={m.embeddingReindex}
              value={embedding.model}
              error={show(problems.embeddingModel)}
              onInput={(value) => patchEmbedding({ model: value })}
            />
            <KeyField
              stored={embeddingKept}
              hint={m.embeddingKeyHint}
              value={embedding.key}
              onInput={(value) => patchEmbedding({ key: value })}
            />
          </>
        )}
      </section>
    </EditorForm>
  );
}

/** Connecting a model is what Prep waited for, so the way there stands next to the good news. */
function ToPrep() {
  const site = currentSite.value;
  const prep = useLoad(async (signal) => (site ? api.prep(site.id, signal) : null), [site?.id]);
  if (!site || !prep.data || !invites(prep.data)) return null;
  return (
    <LinkButton small href={sitePath(site.id, 'prep')}>
      {t.value.prep.inviteAction}
    </LinkButton>
  );
}

const aboutPace = ({ firstTokenMs = 0 }: LlmTestResult) =>
  firstTokenMs > SLOW_MS ? t.value.model.firstTokenSlow : t.value.model.firstTokenFast;

function LastFailure({
  failure,
  baseUrl,
  children,
}: {
  failure: LlmFailure | null;
  baseUrl: string;
  children?: ComponentChildren;
}) {
  if (!failure) return null;
  return (
    <Notice tone="warn">
      <strong>{t.value.model.failedAt(formatMoment(Date.parse(failure.at), lang.value))}</strong>
      <WhyFailed error={failure.error} baseUrl={baseUrl} />
      {children && <p>{children}</p>}
    </Notice>
  );
}

/** One of the models that answer while the one above does not. */
function BackupModel({ index, saved, onSaved }: { index: number; saved: AdminLlm; onSaved: OnSaved }) {
  const toForm = toBackup(index);
  const editor = useEditor({ backup: index }, saved, toForm, onSaved);
  const { form } = editor;
  const m = t.value.model;
  const preset = presetById(form.value.preset);
  const isFirst = index === 0;
  const backup = saved.backups[index];

  // The second one moves up when the first one is removed.
  const stored = JSON.stringify(toForm(saved));
  useEffect(() => {
    if (!form.dirty) form.commit(toForm(saved));
  }, [stored]);

  const isAt = ({ baseUrl }: SavedService) => originOf(form.value.baseUrl) === originOf(baseUrl);
  // The server uses the key of the answering model for the same service.
  const keyShared = saved.hasApiKey && isAt(saved);
  // The same choice as on the server: the two backups may have changed places.
  const atHost = saved.backups.filter(isAt);
  const hasModel = ({ model }: SavedService) => model === form.value.model.trim();
  const own = backup && isAt(backup) ? backup : undefined;
  const before = own && hasModel(own) ? own : (atHost.find(hasModel) ?? own ?? atHost[0]);
  const keyKept = before?.hasApiKey === true;
  const problems = findProblems(form.value, backup ?? { ...saved, hasApiKey: false }, keyShared || keyKept);
  const input = (): LlmInput => {
    const kept = saved.backups.map(({ provider, baseUrl, model }) => ({ provider, baseUrl, model }));
    const changed = preset.provider === 'none' ? [] : [serviceInput(form.value)];
    return { provider: saved.provider, backups: kept.toSpliced(index, 1, ...changed) };
  };

  return (
    <EditorForm
      editor={editor}
      title={isFirst ? m.backup : m.secondBackup}
      note={isFirst ? m.backupNote : m.secondBackupNote}
      input={input}
      valid={Object.values(problems).every((p) => p === null)}
      testable={preset.provider !== 'none'}
      outcome={aboutPace}
    >
      <LastFailure failure={backup?.failure ?? null} baseUrl={backup?.baseUrl ?? ''} />
      <Presets presets={PRESETS} none={m.noBackup} editor={editor} restore={toForm(saved)} />
      {preset.provider === 'none' ? (
        isFirst && <p class="lead">{m.noBackupBody}</p>
      ) : (
        <ServiceFields
          models={preset.models}
          form={form}
          problems={editor.tried ? problems : null}
          keyStored={keyKept && !keyShared}
          keyHint={keyShared ? m.prepKeyHint : preset.needsKey ? undefined : m.keyOptional}
        />
      )}
    </EditorForm>
  );
}

function PrepModel({ saved, onSaved }: { saved: AdminLlm; onSaved: OnSaved }) {
  const editor = useEditor({ use: 'prep' }, saved, toPrep, onSaved);
  const { form } = editor;
  const m = t.value.model;
  const { baseUrl } = form.value;
  const preset = presetById(form.value.preset);
  const separate = preset.id !== 'same';

  // The server uses the key of the answering model for the same service.
  const keyShared = saved.hasApiKey && originOf(baseUrl) === originOf(saved.baseUrl);
  const keyKept =
    saved.prep.separate && saved.prep.hasApiKey && originOf(baseUrl) === originOf(saved.prep.baseUrl);
  const problems = findProblems(form.value, saved.prep, keyShared || keyKept);
  const aboutImages = (images: boolean | null | undefined) =>
    images ? m.imagesYes : images === false ? m.imagesNo : m.imagesUnknown;

  return (
    <EditorForm
      editor={editor}
      title={m.prep}
      note={m.prepNote}
      input={() => ({
        provider: saved.provider,
        prep: separate ? { separate, ...serviceInput(form.value) } : { separate },
      })}
      valid={Object.values(problems).every((p) => p === null)}
      testable={separate || saved.provider !== 'none'}
      outcome={(result) => aboutImages(result.images)}
      known={saved.prep.images === null ? undefined : aboutImages(saved.prep.images)}
    >
      <Presets presets={PREP_PRESETS} editor={editor} restore={toPrep(saved)} />
      {separate ? (
        <ServiceFields
          models={preset.prepModels}
          form={form}
          problems={editor.tried ? problems : null}
          keyStored={keyKept && !keyShared}
          keyHint={keyShared ? m.prepKeyHint : preset.needsKey ? undefined : m.keyOptional}
        />
      ) : (
        <p class="lead">{saved.provider === 'none' ? m.prepNothing : m.prepSame(saved.model)}</p>
      )}
    </EditorForm>
  );
}

/** One of the models: what was typed, saving it and testing it. */
function useEditor<F extends ServiceForm>(
  which: LlmTestInput,
  saved: AdminLlm,
  toForm: (llm: AdminLlm) => F,
  onSaved: OnSaved,
) {
  const form = useForm(toForm(saved));
  const [tried, setTried] = useState(false);
  const [result, setResult] = useState<LlmTestResult | null>(null);
  const saving = useAction();
  const testing = useAction();

  const test = () =>
    testing.run(async () => {
      const next = await api.testLlm(which);
      setResult(next);
      const { images } = next;
      if (images !== undefined) onSaved((now) => ({ ...now, prep: { ...now.prep, images } }));
      // It works again, which the server has noticed as well.
      else if (next.ok) onSaved(await api.llm());
    });
  const save = (input: LlmInput) =>
    saving.run(async () => {
      const next = await api.saveLlm(input);
      onSaved(next);
      form.commit(toForm(next));
      setTried(false);
    });
  /** Old complaints and results say nothing about a new choice. */
  const restart = (attempt = false) => {
    setTried(attempt);
    setResult(null);
  };
  return { form, tried, result, saving, testing, test, save, restart };
}

type Editor<F extends ServiceForm> = ReturnType<typeof useEditor<F>>;

function EditorForm<F extends ServiceForm>({
  editor,
  title,
  note,
  input,
  valid,
  testable,
  outcome,
  next,
  known,
  children,
}: {
  editor: Editor<F>;
  title: string;
  note: string;
  input: () => LlmInput;
  valid: boolean;
  testable: boolean;
  /** What a successful test means for this model. */
  outcome: (result: LlmTestResult) => string;
  /** Where to go once it works. */
  next?: ComponentChildren;
  /** What an earlier test has shown. */
  known?: string;
  children: ComponentChildren;
}) {
  const { form, result, saving, testing, test, restart } = editor;
  const id = useId();
  const m = t.value.model;
  const save = async () => {
    restart(true);
    if (!valid || !(await editor.save(input()))) return;
    if (testable) await test();
    else toast(t.value.common.saved);
  };
  return (
    <form
      class="settings"
      aria-labelledby={id}
      // The browser would stop the form with a message in its own language and words.
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (form.dirty) save();
        else if (testable) test();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <p>{note}</p>
      </header>
      {children}
      <ErrorNotice error={saving.error ?? testing.error} />
      {result && !testing.busy && (
        <TestResult result={result} baseUrl={form.value.baseUrl} outcome={outcome(result)} next={next} />
      )}
      <div class="row">
        {form.dirty ? (
          <>
            <Button type="submit" tone="primary" busy={saving.busy}>
              {testable ? m.saveAndTest : t.value.common.save}
            </Button>
            <Button
              tone="ghost"
              disabled={saving.busy}
              onClick={() => {
                form.reset();
                restart();
              }}
            >
              {t.value.common.discard}
            </Button>
          </>
        ) : (
          testable && (
            <>
              <Button type="submit" icon="bolt" busy={testing.busy}>
                {testing.busy ? m.testing : m.test}
              </Button>
              {known && !result && !testing.busy && <span class="hint">{known}</span>}
            </>
          )
        )}
      </div>
    </form>
  );
}

function Presets<F extends ServiceForm>({
  presets,
  none,
  editor: { form, restart },
  restore,
}: {
  presets: Preset[];
  /** What it means here to choose none. */
  none?: { name: string; note: string };
  editor: Editor<F>;
  /** The saved service, for when it is chosen again. */
  restore: ServiceForm;
}) {
  const m = t.value.model;
  const group = useId();
  const choose = (id: PresetId) => {
    restart();
    const { baseUrl, ...preset } = presetById(id);
    const model = (presets === PREP_PRESETS ? preset.prepModels : preset.models)[0]?.name ?? '';
    const change: ServiceForm = id === restore.preset ? restore : { preset: id, baseUrl, model, key: null };
    form.patch(change as Partial<F>);
  };
  return (
    <fieldset class="presets">
      <legend class="sr">{m.choose}</legend>
      {presets.map(({ id }) => {
        const { name, note } = (id === 'none' && none) || m.presets[id];
        return (
          <label key={id}>
            <input type="radio" name={group} checked={id === form.value.preset} onChange={() => choose(id)} />
            <strong>{name}</strong>
            <span>{note}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

interface Problems {
  baseUrl: string | null;
  model: string | null;
  key: string | null;
}

/** `keyKept`: the server has a key for this address and may go on using it. */
function findProblems(form: ServiceForm, saved: SavedService, keyKept: boolean): Problems {
  const m = t.value.model;
  const { provider, needsKey } = presetById(form.preset);
  const { key } = form;
  const hasMoved = saved.hasApiKey && key === null && provider === saved.provider;
  return {
    baseUrl: provider === 'openai' && !originOf(form.baseUrl) ? t.value.settings.urlInvalid : null,
    model: provider !== 'none' && !form.model.trim() ? m.modelMissing : null,
    key: needsKey && !key && !(keyKept && key === null) ? (hasMoved ? m.keyMoved : m.keyMissing) : null,
  };
}

function ServiceFields<F extends ServiceForm>({
  models,
  form,
  problems,
  keyStored,
  keyHint,
}: {
  /** Suggestions. */
  models: Preset['models'];
  form: Form<F>;
  problems: Problems | null;
  keyStored: boolean;
  keyHint?: string;
}) {
  const m = t.value.model;
  const { preset, baseUrl, model, key } = form.value;
  const patch = (change: Partial<ServiceForm>) => form.patch(change as Partial<F>);
  return (
    <section class="panel fields">
      <TextField
        label={m.baseUrl}
        hint={
          preset === 'ollama' ? (
            <>
              {m.baseUrlHint}
              <br />
              {m.ollamaInDocker}
            </>
          ) : presetById(preset).provider === 'openai' ? (
            m.baseUrlHint
          ) : (
            m.baseUrlOptional
          )
        }
        type="url"
        placeholder="https://api.example.com/v1"
        value={baseUrl}
        error={problems?.baseUrl}
        onInput={(value) => patch({ baseUrl: value })}
      />
      <TextField
        label={m.model}
        hint={
          <>
            {models.length > 0 && (
              <span class="models">
                {models.map(({ name, note }) => (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={name === model}
                    onClick={() => patch({ model: name })}
                  >
                    <code>{name}</code>
                    {note && <span>{m.modelNotes[note]}</span>}
                  </button>
                ))}
              </span>
            )}
            {m.modelHint}
          </>
        }
        value={model}
        error={problems?.model}
        onInput={(value) => patch({ model: value })}
      />
      <KeyField
        stored={keyStored}
        hint={keyHint}
        value={key}
        error={problems?.key}
        onInput={(value) => patch({ key: value })}
      />
    </section>
  );
}

function WhyFailed({ error, baseUrl }: { error: string; baseUrl: string }) {
  const { text, detail, noConnection } = modelReason(error);
  return (
    <>
      <p>{text}</p>
      {noConnection && isLocalhost(baseUrl) && <p>{t.value.model.localhostInDocker}</p>}
      {detail && <p class="muted">{t.value.reasons.original(detail)}</p>}
    </>
  );
}

function TestResult({
  result,
  baseUrl,
  outcome,
  next,
}: {
  result: LlmTestResult;
  baseUrl: string;
  outcome: string;
  next?: ComponentChildren;
}) {
  const m = t.value.model;
  if (!result.ok) {
    return (
      <Notice tone="error">
        <strong>{m.testFailed}</strong>
        {result.error && <WhyFailed error={result.error} baseUrl={baseUrl} />}
      </Notice>
    );
  }
  if (result.firstTokenMs === undefined) return <Notice tone="ok">{m.testOkPlain}</Notice>;
  return (
    <Notice tone="ok" action={next}>
      <strong>{m.testOk(formatDuration(result.firstTokenMs))}</strong>
      <p>{outcome}</p>
    </Notice>
  );
}

/** Write-only: a stored key is never sent to the browser. */
function KeyField({
  stored,
  value,
  hint,
  error,
  onInput,
}: {
  stored: boolean;
  value: Key;
  hint?: string;
  error?: string | null;
  onInput: (value: Key) => void;
}) {
  const m = t.value.model;
  const removing = stored && value === '';
  return (
    <TextField
      label={m.key}
      type="password"
      autoComplete="off"
      placeholder={stored && !removing ? m.keySaved : m.keyNone}
      value={value ?? ''}
      error={error}
      // Emptying the field again means "keep"; removing is a separate, visible step.
      onInput={(text) => onInput(text || null)}
      hint={
        <>
          {removing ? m.keyWillClear : hint}
          {stored && !value && (
            <button type="button" class="link" onClick={() => onInput(removing ? null : '')}>
              {removing ? m.keyKeep : m.keyClear}
            </button>
          )}
        </>
      }
    />
  );
}
