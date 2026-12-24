import { useEffect, useState } from 'preact/hooks';
import type { AdminDocumentDetail, AdminSite } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { formatNumber } from '../lib/format.ts';
import { useAction, useForm, useLoad } from '../lib/hooks.ts';
import { navigate, sitePath } from '../lib/router.ts';
import { bumpStat, forgetChanges, lang, toast } from '../lib/store.ts';
import { Button, ErrorNotice, Notice, OutLink, PageHead, Segmented, Skeleton } from '../ui/basics.tsx';
import { AreaField, LinesField, TextField } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';
import { SaveBar } from '../ui/overlays.tsx';
import { DocumentReader } from './DocumentReader.tsx';
import { deleteDocument, READING_MS, readingText } from './Documents.tsx';

export function DocumentEditor({ site, id }: { site: AdminSite; id?: string }) {
  const doc = useLoad(async (signal) => (id ? api.document(id, signal) : null), [id]);
  const back = sitePath(site.id, 'knowledge');
  const isReading = doc.data?.state === 'reading';
  useEffect(() => {
    if (!isReading || doc.loading) return;
    const timer = setTimeout(doc.reload, READING_MS);
    return () => clearTimeout(timer);
  }, [isReading, doc.loading]);
  const isUnread = doc.data && doc.data.state !== 'ready';
  return (
    <>
      <a class="back" href={back}>
        <Icon name="left" size={16} />
        {t.value.nav.knowledge}
      </a>
      <ErrorNotice error={doc.error} retry={doc.reload} />
      {doc.data === undefined && doc.loading && <Skeleton />}
      {isUnread && <Unread site={site} doc={doc.data!} back={back} />}
      {doc.data !== undefined && !isUnread && (
        <Editor site={site} doc={doc.data} back={back} onSaved={doc.set} />
      )}
    </>
  );
}

function DeleteButton({ site, doc, back }: { site: AdminSite; doc: AdminDocumentDetail; back: string }) {
  return (
    <Button
      icon="trash"
      onClick={async () => {
        if (!(await deleteDocument(doc))) return;
        bumpStat(site.id, 'documents', -1);
        forgetChanges();
        navigate(back);
      }}
    >
      {t.value.common.delete}
    </Button>
  );
}

/** A file whose pictures are still being read, or could not be. */
function Unread(props: { site: AdminSite; doc: AdminDocumentDetail; back: string }) {
  const { doc } = props;
  const f = t.value.files;
  return (
    <>
      <PageHead title={doc.title}>
        <DeleteButton {...props} />
      </PageHead>
      {doc.state === 'reading' ? (
        <Notice tone="info">
          <strong role="status">{readingText(doc)}</strong>
          <p>{f.readingBody}</p>
        </Notice>
      ) : (
        <Notice tone="error">
          <strong>{f.failed(doc.problem ? f.problems[doc.problem] : t.value.errors.internal)}</strong>
          <p>{f.failedBody}</p>
        </Notice>
      )}
    </>
  );
}

function Editor({
  site,
  doc,
  back,
  onSaved,
}: {
  site: AdminSite;
  doc: AdminDocumentDetail | null;
  back: string;
  onSaved: (doc: AdminDocumentDetail) => void;
}) {
  const [mode, setMode] = useState<'read' | 'edit'>(doc ? 'read' : 'edit');
  const form = useForm({
    title: doc?.title ?? '',
    content: doc?.content ?? '',
    suggestions: doc?.suggestions ?? [],
  });
  const { busy, error, run } = useAction();
  const [tried, setTried] = useState(false);
  const k = t.value.knowledge;
  const r = t.value.shell.reader;
  const { title, content, suggestions } = form.value;
  const invalid = !title.trim() || !content.trim();

  const save = () => {
    setTried(true);
    if (invalid) return;
    run(async () => {
      if (doc) {
        onSaved(await api.updateDocument(doc.id, form.value));
        form.commit(form.value);
      } else {
        await api.addText(site.id, title.trim(), content);
        bumpStat(site.id, 'documents', 1);
        forgetChanges();
        navigate(back);
      }
      toast(t.value.common.saved);
    });
  };

  return (
    <>
      <PageHead
        title={doc ? doc.title : k.writeTitle}
        intro={
          doc && (
            <>
              {doc.url && (
                <>
                  <OutLink url={doc.url}>{pageName(doc.url, site.baseUrl)}</OutLink>
                  {' · '}
                </>
              )}
              {k.charsAndParts(formatNumber(doc.chars, lang.value), doc.chunks)}
              {doc.url && ` · ${doc.cited ? r.cited(formatNumber(doc.cited, lang.value)) : r.uncited}`}
              {doc.readBy === 'vision' && ` · ${t.value.files.byModel}`}
            </>
          )
        }
      >
        {doc && (
          <>
            <Segmented
              label={doc.title}
              value={mode}
              options={(['read', 'edit'] as const).map((value) => ({ value, label: r[value] }))}
              onChange={setMode}
            />
            <DeleteButton site={site} doc={doc} back={back} />
          </>
        )}
      </PageHead>
      {doc && mode === 'read' && <DocumentReader site={site} doc={doc} />}
      <div class="stack editor" hidden={mode === 'read'}>
        {doc?.problem && <Notice tone="warn">{t.value.files.problems[doc.problem]}</Notice>}
        {doc?.kind === 'page' && <Notice tone="info">{k.crawlOverwrite}</Notice>}
        <TextField
          label={k.title}
          placeholder={k.titlePlaceholder}
          value={title}
          error={tried && !title.trim() ? k.titleMissing : null}
          onInput={(value) => form.patch({ title: value })}
          autoFocus={!doc}
        />
        <AreaField
          label={k.content}
          hint={k.contentHint}
          rows={14}
          class="mono"
          value={content}
          error={tried && !content.trim() ? k.contentMissing : null}
          onInput={(value) => form.patch({ content: value })}
        />
        {doc && (
          <LinesField
            label={k.suggestions}
            hint={doc.kind === 'page' ? k.suggestionsHint : k.suggestionsHintText}
            value={suggestions}
            onInput={(value) => form.patch({ suggestions: value })}
          />
        )}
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
