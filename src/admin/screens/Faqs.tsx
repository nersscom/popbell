import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AdminFaq, AdminSite } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { csvText } from '../lib/csv.ts';
import { extension } from '../lib/extension.ts';
import { formatNumber } from '../lib/format.ts';
import { useAction, useDirty, useForm, useLoad } from '../lib/hooks.ts';
import { confirmDiscard } from '../lib/leave.ts';
import { ask, bumpStat, can, lang, refreshSites, toast } from '../lib/store.ts';
import { plainAnswer } from '../ui/Answer.tsx';
import { Button, Empty, ErrorNotice, Notice, Segmented, Skeleton } from '../ui/basics.tsx';
import { Quotes } from '../ui/Evidence.tsx';
import { FaqExportButton } from '../ui/Export.tsx';
import { AreaField, LinesField, SearchField, Switch, TextField } from '../ui/fields.tsx';
import { Dialog } from '../ui/overlays.tsx';

type FaqInput = Pick<AdminFaq, 'question' | 'variants' | 'answer'>;

const contains = (faq: AdminFaq, q: string) =>
  [faq.question, faq.answer, ...faq.variants].some((text) => text.toLowerCase().includes(q));

/** faq · faq/<id> opens that entry. */
export function Faqs({ site, rest }: { site: AdminSite; rest: string[] }) {
  const faqs = useLoad((signal) => api.faqs(site.id, signal), []);
  const [query, setQuery] = useState('');
  const [origin, setOrigin] = useState<'all' | AdminFaq['origin']>('all');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  /** Several may be open: closing one behind the owner's back could lose work. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const f = t.value.faq;
  const c = t.value.common;
  const p = t.value.prep;

  const q = query.trim().toLowerCase();
  const items = faqs.data ?? [];
  const shown = useMemo(
    () =>
      items.filter(
        (faq) =>
          open.has(faq.id) || ((origin === 'all' || faq.origin === origin) && (!q || contains(faq, q))),
      ),
    [items, q, origin, open],
  );

  const toggle = (id: string, show: boolean) =>
    setOpen((set) => {
      const next = new Set(set);
      if (show) next.add(id);
      else next.delete(id);
      return next;
    });
  // `rest` is another array each time an entry is chosen, even if it is the same entry again.
  useEffect(() => {
    const [, id] = rest;
    if (!id) return;
    toggle(id, true);
    document.getElementById(`faq-${id}`)?.scrollIntoView({ block: 'nearest' });
    // Written since this list was loaded.
    if (faqs.data?.every((faq) => faq.id !== id)) faqs.reload();
  }, [rest]);
  const replace = (faq: AdminFaq) =>
    faqs.set((list) => list.map((item) => (item.id === faq.id ? faq : item)));

  const setEnabled = async (faq: AdminFaq, enabled: boolean) => {
    replace({ ...faq, enabled });
    try {
      replace(await api.updateFaq(faq.id, { enabled }));
    } catch (error) {
      replace(faq);
      toast(describeError(error), 'error');
    }
  };

  const remove = async (faq: AdminFaq) => {
    if (!(await ask({ title: f.deleteTitle, body: faq.question, confirm: c.delete, danger: true }))) return;
    try {
      await api.deleteFaq(faq.id);
      faqs.set((list) => list.filter((item) => item.id !== faq.id));
      bumpStat(site.id, 'faqs', -1);
      toast(c.deleted);
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };

  const { faq: Below, faqs: Above } = extension.value;
  const actions = (
    <>
      <Button icon="upload" onClick={() => setImporting(true)}>
        {f.import}
      </Button>
      <Button icon="plus" tone="primary" onClick={() => setAdding(true)} disabled={adding}>
        {f.add}
      </Button>
    </>
  );

  return (
    <>
      <p class="lead">{f.intro}</p>
      <ErrorNotice error={faqs.error} retry={faqs.reload} />
      {!faqs.data && faqs.loading && <Skeleton />}
      {faqs.data && (items.length > 0 || adding) && (
        <div class="toolbar">
          <SearchField value={query} onInput={setQuery} placeholder={f.search} />
          <div class="row">
            {items.length > 0 && can('knowledge') && <FaqExportButton siteId={site.id} />}
            {actions}
          </div>
        </div>
      )}
      {Above && items.length > 0 && <Above site={site} faqs={items} />}
      {adding && (
        <div class="faq is-open">
          <FaqForm
            site={site}
            onCancel={() => setAdding(false)}
            onSave={async (input) => {
              const created = await api.createFaq(site.id, input);
              faqs.set((list) => [created, ...list]);
              bumpStat(site.id, 'faqs', 1);
              setAdding(false);
            }}
          />
        </div>
      )}
      {faqs.data && !items.length && !adding && (
        <Empty icon="bolt" title={f.empty} actions={actions}>
          {f.emptyBody}
        </Empty>
      )}
      {(origin !== 'all' || items.some((faq) => faq.origin === 'ai')) && (
        <div class="faq-origins">
          <Segmented
            label={p.origin}
            value={origin}
            onChange={setOrigin}
            options={(['all', 'person', 'ai'] as const).map((value) => ({ value, label: p.origins[value] }))}
          />
        </div>
      )}
      {items.length > 0 && !shown.length && (
        <p class="no-match">{q ? f.noMatch(query.trim()) : p.noneOfOrigin}</p>
      )}
      {shown.length > 0 && (
        <ul class="faqs">
          {shown.map((faq) =>
            open.has(faq.id) ? (
              <li key={faq.id} id={`faq-${faq.id}`} class="faq is-open">
                <FaqForm
                  site={site}
                  faq={faq}
                  onCancel={() => toggle(faq.id, false)}
                  onDelete={() => remove(faq)}
                  onSave={async (input) => {
                    replace(await api.updateFaq(faq.id, input));
                    toggle(faq.id, false);
                  }}
                />
                {Below && <Below site={site} faq={faq} />}
              </li>
            ) : (
              <li key={faq.id} class={faq.enabled ? 'faq' : 'faq is-off'}>
                <button type="button" class="faq-text" onClick={() => toggle(faq.id, true)}>
                  <strong>{faq.question}</strong>
                  <span class="faq-answer">{plainAnswer(faq.answer)}</span>
                  <span class="faq-meta">
                    {faq.origin === 'ai' && <span class="tag">{p.aiTag}</span>}
                    {!faq.enabled && <span>{f.disabled}</span>}
                    {faq.variants.length > 0 && <span>{f.variantsCount(faq.variants.length)}</span>}
                    <span>{f.hits(formatNumber(faq.hits, lang.value))}</span>
                  </span>
                </button>
                <Switch
                  bare
                  label={`${f.enabled}: ${faq.question}`}
                  checked={faq.enabled}
                  onChange={(enabled) => setEnabled(faq, enabled)}
                />
              </li>
            ),
          )}
        </ul>
      )}
      {importing && (
        <ImportDialog
          site={site}
          onClose={() => setImporting(false)}
          onDone={() => {
            faqs.reload();
            refreshSites().catch(() => {});
          }}
        />
      )}
    </>
  );
}

function FaqForm({
  site,
  faq,
  onSave,
  onCancel,
  onDelete,
}: {
  site: AdminSite;
  faq?: AdminFaq;
  onSave: (input: FaqInput) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const form = useForm<FaqInput>({
    question: faq?.question ?? '',
    variants: faq?.variants ?? [],
    answer: faq?.answer ?? '',
  });
  const [tried, setTried] = useState(false);
  const { busy, error, run } = useAction();
  const f = t.value.faq;
  const c = t.value.common;
  const { question, variants, answer } = form.value;
  const complete = question.trim() !== '' && answer.trim() !== '';
  const p = t.value.prep;

  const cancel = async () => {
    if (!form.dirty || (await confirmDiscard())) onCancel();
  };

  return (
    <form
      class="stack faq-form"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (complete) run(() => onSave({ question: question.trim(), variants, answer: answer.trim() }));
      }}
    >
      {faq?.origin === 'ai' && <Notice tone="info">{p.aiNote}</Notice>}
      <TextField
        label={f.question}
        placeholder={f.questionPlaceholder}
        value={question}
        onInput={(value) => form.patch({ question: value })}
        autoFocus
      />
      <AreaField
        label={f.answer}
        hint={f.answerHint}
        error={tried && !complete ? f.needBoth : null}
        rows={4}
        value={answer}
        onInput={(value) => form.patch({ answer: value })}
      />
      {faq && faq.evidence.length > 0 && (
        <div class="field">
          <span class="label">{p.evidence}</span>
          <Quotes site={site} evidence={faq.evidence} first={2} />
        </div>
      )}
      <LinesField
        label={f.variants}
        hint={f.variantsHint}
        optional
        rows={2}
        value={variants}
        onInput={(value) => form.patch({ variants: value })}
      />
      <ErrorNotice error={error} />
      <div class="row">
        <Button type="submit" tone="primary" busy={busy}>
          {busy ? c.saving : c.save}
        </Button>
        <Button tone="ghost" onClick={cancel} disabled={busy}>
          {c.cancel}
        </Button>
        {onDelete && (
          <Button tone="ghost" icon="trash" class="push" onClick={onDelete} disabled={busy}>
            {c.delete}
          </Button>
        )}
      </div>
    </form>
  );
}

function ImportDialog({
  site,
  onClose,
  onDone,
}: {
  site: AdminSite;
  onClose: () => void;
  onDone: () => void;
}) {
  const [csv, setCsv] = useState('');
  const { busy, error, run } = useAction();
  const f = t.value.faq;
  const typed = csv.trim() !== '' && csv !== f.importExample;
  useDirty(typed);
  const close = async () => {
    if (!typed || (await confirmDiscard())) onClose();
  };
  return (
    <Dialog title={f.importTitle} onClose={close}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const { imported, skipped } = await api.importFaqs(site.id, csv);
            toast(f.imported(imported) + (skipped ? f.importSkipped(skipped) : ''));
            onDone();
            onClose();
          });
        }}
      >
        <p class="dialog-text">{f.importBody}</p>
        <pre class="example">{f.importExample}</pre>
        <div class="row">
          <label class="btn btn-secondary btn-file">
            <input
              type="file"
              class="sr"
              accept=".csv,text/csv,text/plain"
              onChange={async (e) => {
                const file = e.currentTarget.files?.[0];
                if (file) setCsv(csvText(await file.arrayBuffer()));
              }}
            />
            <span>{f.importFile}</span>
          </label>
          <Button tone="ghost" onClick={() => setCsv(f.importExample)}>
            {f.useExample}
          </Button>
        </div>
        <AreaField label={f.importPaste} rows={6} class="mono" value={csv} onInput={setCsv} />
        <ErrorNotice error={error} />
        <div class="dialog-actions">
          <Button onClick={close}>{t.value.common.cancel}</Button>
          <Button type="submit" tone="primary" busy={busy} disabled={!csv.trim()}>
            {f.importRun}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
