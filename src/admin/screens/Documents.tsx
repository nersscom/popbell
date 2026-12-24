import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminDocument, AdminSite, DocKind } from '../../shared/api.ts';
import { FILE_EXTENSIONS, type FileProblem } from '../../shared/files.ts';
import { describeError, pageName, t } from '../i18n/index.ts';
import { api, RequestError } from '../lib/api.ts';
import { formatNumber, formatRelative } from '../lib/format.ts';
import { useDebounced } from '../lib/hooks.ts';
import { usePages } from '../lib/pages.ts';
import { sitePath } from '../lib/router.ts';
import { ask, bumpStat, lang, refreshSites, toast } from '../lib/store.ts';
import { Button, Empty, ErrorNotice, IconButton, LinkButton, Skeleton } from '../ui/basics.tsx';
import { CrawlDialog, CrawlStatus, useCrawl } from '../ui/Crawl.tsx';
import { SearchField } from '../ui/fields.tsx';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { More } from '../ui/More.tsx';

const KIND_ICON: Record<DocKind, IconName> = { page: 'external', text: 'pencil', file: 'file' };
const MAX_BYTES = 10 * 2 ** 20;
const ACCEPT = FILE_EXTENSIONS.map((extension) => `.${extension}`).join();
const SUPPORTED = new RegExp(`\\.(${FILE_EXTENSIONS.join('|')})$`, 'i');
const OLD_OFFICE = /\.(doc|xls|ppt)$/i;
/** How often to ask while a model reads pictures. */
export const READING_MS = 2000;

export function Documents({ site }: { site: AdminSite }) {
  const [query, setQuery] = useState('');
  const [crawling, setCrawling] = useState(false);
  const q = useDebounced(query.trim(), 250);
  const docs = usePages((offset, limit, signal) => api.documents(site.id, { q, offset, limit }, signal), [q]);
  const crawl = useCrawl(site.id, docs.reload);
  const uploads = useUploads(site.id, docs.reload);
  const picker = useRef<HTMLInputElement>(null);
  const k = t.value.knowledge;
  const running = crawl.data?.status === 'running';

  const isReading = docs.items?.some((doc) => doc.state === 'reading');
  useEffect(() => {
    if (!isReading || docs.loading) return;
    const timer = setTimeout(docs.reload, READING_MS);
    return () => clearTimeout(timer);
  }, [isReading, docs.loading]);

  const actions = (
    <>
      <Button icon="refresh" onClick={() => setCrawling(true)} disabled={running}>
        {crawl.data ? k.crawlAgain : k.crawl}
      </Button>
      <Button icon="upload" onClick={() => picker.current!.click()}>
        {k.upload}
      </Button>
      <LinkButton icon="pencil" href={sitePath(site.id, 'knowledge', 'new')}>
        {k.write}
      </LinkButton>
    </>
  );
  const nothing = docs.items?.length === 0 && !q;

  return (
    <DropZone onFiles={uploads.add}>
      <input
        ref={picker}
        type="file"
        class="sr"
        tabIndex={-1}
        aria-hidden="true"
        multiple
        accept={ACCEPT}
        onChange={(e) => {
          uploads.add([...(e.currentTarget.files ?? [])]);
          e.currentTarget.value = '';
        }}
      />
      {crawl.data && (
        <CrawlStatus
          job={crawl.data}
          onStop={() =>
            api
              .cancelCrawl(crawl.data!.id)
              .then(crawl.reload)
              .catch((e) => toast(describeError(e), 'error'))
          }
        />
      )}
      <UploadList uploads={uploads} />
      {nothing ? (
        !running && (
          <Empty icon="book" title={k.empty} actions={actions}>
            {k.emptyBody} {t.value.files.types}
          </Empty>
        )
      ) : (
        <>
          <div class="toolbar">
            <SearchField value={query} onInput={setQuery} placeholder={k.searchDocs} />
            <div class="row">{actions}</div>
          </div>
          <ErrorNotice error={docs.error} retry={docs.reload} />
          {!docs.items && docs.loading && <Skeleton />}
          {docs.items?.length === 0 && <p class="no-match">{k.noMatch(q)}</p>}
          {docs.items && docs.items.length > 0 && (
            <DocumentTable
              site={site}
              items={docs.items}
              faded={docs.loading}
              onDeleted={(doc) => {
                docs.drop((d) => d.id === doc.id);
                bumpStat(site.id, 'documents', -1);
              }}
            />
          )}
          <More list={docs} />
        </>
      )}
      {crawling && (
        <CrawlDialog
          site={site}
          onClose={() => setCrawling(false)}
          onStarted={(job) => {
            crawl.set(job);
            crawl.reload();
          }}
        />
      )}
    </DropZone>
  );
}

export async function deleteDocument(doc: Pick<AdminDocument, 'id' | 'title' | 'kind'>): Promise<boolean> {
  const k = t.value.knowledge;
  const note = doc.kind === 'page' ? ` ${k.deletePageNote}` : '';
  const sure = await ask({
    title: k.deleteTitle,
    body: k.deleteBody(doc.title) + note,
    confirm: t.value.common.delete,
    danger: true,
  });
  if (!sure) return false;
  try {
    await api.deleteDocument(doc.id);
    toast(t.value.common.deleted);
    return true;
  } catch (error) {
    toast(describeError(error), 'error');
    return false;
  }
}

function DocumentTable({
  site,
  items,
  faded,
  onDeleted,
}: {
  site: AdminSite;
  items: AdminDocument[];
  faded: boolean;
  onDeleted: (doc: AdminDocument) => void;
}) {
  const k = t.value.knowledge;
  return (
    <table class={faded ? 'table refetching' : 'table'}>
      <thead>
        <tr>
          <th>{k.colTitle}</th>
          <th>{k.colKind}</th>
          <th class="num">{k.colAnswers}</th>
          <th class="num">{k.colCited}</th>
          <th class="num">{k.colChars}</th>
          <th>{k.colUpdated}</th>
          <th>
            <span class="sr">{t.value.common.delete}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {items.map((doc) => (
          <tr key={doc.id}>
            <td class="cell-main">
              <a href={sitePath(site.id, 'knowledge', 'doc', doc.id)}>{doc.title}</a>
              {doc.url && <small>{pageName(doc.url, site.baseUrl)}</small>}
              <DocumentState doc={doc} />
            </td>
            <td>
              <span class="kind">
                <Icon name={KIND_ICON[doc.kind]} size={14} />
                {k.kinds[doc.kind]}
              </span>
            </td>
            <td class="num">
              <Amount value={doc.answers} phone={k.answers} />
            </td>
            <td class="num">
              <Amount value={doc.cited} phone={k.cited} />
            </td>
            <td class="num">
              {doc.state === 'ready' && (
                <>
                  <span class="wide-only">{formatNumber(doc.chars, lang.value)}</span>
                  <span class="phone-only">{k.chars(formatNumber(doc.chars, lang.value))}</span>
                </>
              )}
            </td>
            <td>{formatRelative(doc.updatedAt, lang.value)}</td>
            <td class="cell-actions">
              <IconButton
                icon="trash"
                label={`${t.value.common.delete}: ${doc.title}`}
                onClick={async () => {
                  if (await deleteDocument(doc)) onDeleted(doc);
                }}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Nothing is a dash: a column of zeros would hide the documents that matter. */
function Amount({ value, phone }: { value: number; phone: (n: string) => string }) {
  if (!value) return <span class="wide-only none">–</span>;
  const text = formatNumber(value, lang.value);
  return (
    <>
      <span class="wide-only">{text}</span>
      <span class="phone-only">{phone(text)}</span>
    </>
  );
}

/** What a model is doing with the pictures of a document. */
export function readingText({ progress }: Pick<AdminDocument, 'progress'>): string {
  const f = t.value.files;
  if (!progress) return f.waiting;
  const [done = 0, total = 0] = progress.split('/').map(Number);
  return f.reading(done, total);
}

function DocumentState({ doc }: { doc: AdminDocument }) {
  const f = t.value.files;
  if (doc.state === 'reading') {
    return (
      <small class="doc-reading">
        <span class="spinner" aria-hidden="true" />
        {readingText(doc)}
      </small>
    );
  }
  if (!doc.problem) return null;
  const reason = f.problems[doc.problem];
  return doc.state === 'failed' ? (
    <small class="doc-failed">{f.failed(reason)}</small>
  ) : (
    <small class="doc-note">{reason}</small>
  );
}

// ---------------------------------------------------------------- upload

interface Upload {
  id: number;
  file: File;
  state: 'waiting' | 'running' | 'reading' | 'done' | 'failed';
  /** Why it failed: refused by the server, or for a reason that is clear before it is sent. */
  error?: unknown;
  problem?: FileProblem | 'over_limit' | null;
  /** Once the server has it. */
  doc?: AdminDocument;
}

/** Sending the same file again can only help in these cases. */
const PASSING = new Set<Upload['problem']>([
  'reader',
  'no_vision',
  'no_tokens',
  'queue_full',
  'model',
  'nothing_seen',
  'interrupted',
]);

interface Uploads {
  items: Upload[];
  add: (files: File[]) => void;
  retry: (id: number) => void;
  clear: () => void;
}

const check = (file: File): Upload['problem'] => {
  if (OLD_OFFICE.test(file.name)) return 'old_office';
  if (!SUPPORTED.test(file.name)) return 'unsupported';
  return file.size > MAX_BYTES ? 'over_limit' : null;
};

/** The state of an upload whose document the server has. */
const after = (doc: AdminDocument): Partial<Upload> => ({
  state: doc.state === 'ready' ? 'done' : doc.state,
  problem: doc.problem,
  doc,
});

let uploadId = 0;

/** One file after another: the server reads one at a time as well. */
function useUploads(siteId: string, onAdded: () => void): Uploads {
  const [items, setItems] = useState<Upload[]>([]);
  const queue = useRef<Upload[]>([]);
  const working = useRef(false);
  const added = useRef(onAdded);
  added.current = onAdded;

  const mark = (id: number, change: Partial<Upload>) =>
    setItems((list) => list.map((u) => (u.id === id ? { ...u, ...change } : u)));

  const work = async () => {
    if (working.current) return;
    working.current = true;
    for (let next = queue.current.shift(); next; next = queue.current.shift()) {
      const { id, file } = next;
      mark(id, { state: 'running', error: undefined, problem: null });
      try {
        mark(id, after(await api.upload(siteId, file)));
        added.current();
      } catch (error) {
        const problem = error instanceof RequestError ? error.problem : null;
        mark(id, { state: 'failed', error, problem });
      }
    }
    working.current = false;
    refreshSites().catch(() => {});
  };

  // The server reads them in this order, so it is enough to watch the first.
  const reading = items.find((u) => u.state === 'reading');
  useEffect(() => {
    if (!reading?.doc) return;
    const { id, doc } = reading;
    const control = new AbortController();
    let timer = setTimeout(look, READING_MS);
    async function look() {
      try {
        const now = await api.document(doc!.id, control.signal);
        mark(id, after(now));
        if (now.state !== 'reading') return added.current();
      } catch (error) {
        if (control.signal.aborted) return;
        // Deleted in the meantime. Any other failure passes.
        if (error instanceof RequestError && error.code === 'not_found')
          return mark(id, { state: 'failed', error });
      }
      timer = setTimeout(look, READING_MS);
    }
    return () => {
      control.abort();
      clearTimeout(timer);
    };
  }, [reading?.id]);

  const enqueue = (uploads: Upload[]) => {
    queue.current.push(...uploads);
    work();
  };
  return {
    items,
    add: (files) => {
      const uploads = files.map((file): Upload => {
        uploadId += 1;
        const problem = check(file);
        return { id: uploadId, file, state: problem ? 'failed' : 'waiting', problem };
      });
      setItems((list) => [...list, ...uploads]);
      enqueue(uploads.filter((u) => u.state === 'waiting'));
    },
    retry: (id) => {
      const item = items.find((u) => u.id === id);
      if (item) enqueue([item]);
    },
    clear: () => setItems([]),
  };
}

function uploadText({ state, problem, error, doc }: Upload): string {
  const k = t.value.knowledge;
  const { problems, types } = t.value.files;
  switch (state) {
    case 'waiting':
      return '';
    case 'running':
      return k.uploading;
    case 'reading':
      return readingText(doc!);
    case 'done':
      return problem && problem !== 'over_limit' ? `${k.uploaded} · ${problems[problem]}` : k.uploaded;
    case 'failed':
      if (problem === 'over_limit') return k.fileTooLarge;
      if (!problem) return describeError(error);
      return problem === 'unsupported' ? `${problems[problem]} · ${types}` : problems[problem];
  }
}

function UploadList({ uploads }: { uploads: Uploads }) {
  const k = t.value.knowledge;
  const c = t.value.common;
  if (!uploads.items.length) return null;
  const finished = uploads.items.filter((u) => u.state === 'done' || u.state === 'failed').length;
  const complete = finished === uploads.items.length;
  return (
    <section class="uploads">
      <header>
        <strong role="status">{k.uploadProgress(finished, uploads.items.length)}</strong>
        {complete && <IconButton icon="close" label={c.close} onClick={uploads.clear} />}
      </header>
      <ul>
        {uploads.items.map((u) => (
          <li key={u.id}>
            {u.state === 'done' && <Icon name="check" size={16} class="is-ok" />}
            {u.state === 'failed' && <Icon name="alert" size={16} class="is-urgent" />}
            {u.state !== 'done' && u.state !== 'failed' && (
              <span class={u.state === 'waiting' ? 'spinner is-waiting' : 'spinner'} aria-hidden="true" />
            )}
            <span class="upload-text">
              <span class="upload-name">{u.file.name}</span>
              <span class="muted">{uploadText(u)}</span>
            </span>
            {u.state === 'failed' && (!u.problem || PASSING.has(u.problem)) && (
              <Button small tone="ghost" onClick={() => uploads.retry(u.id)}>
                {c.retry}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function DropZone({
  onFiles,
  children,
}: {
  onFiles: (files: File[]) => void;
  children: preact.ComponentChildren;
}) {
  const [over, setOver] = useState(false);
  // dragleave also fires when the pointer moves onto a child.
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the upload button
    <div
      class="drop"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        depth.current -= 1;
        if (depth.current <= 0) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        onFiles([...(e.dataTransfer?.files ?? [])]);
      }}
    >
      {children}
      {over && (
        <div class="drop-over">
          <Icon name="upload" size={28} />
          <strong>{t.value.knowledge.dropHere}</strong>
          <span>{t.value.files.types}</span>
        </div>
      )}
    </div>
  );
}
