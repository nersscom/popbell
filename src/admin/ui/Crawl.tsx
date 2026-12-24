import { useEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite, CrawlJob } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { readAddress } from '../lib/address.ts';
import { api, PAGES_TO_READ } from '../lib/api.ts';
import { formatRelative } from '../lib/format.ts';
import { type Loaded, useAction, useLoad } from '../lib/hooks.ts';
import { pageReason } from '../lib/reasons.ts';
import { can, lang, refreshSites } from '../lib/store.ts';
import { Button, ErrorNotice, Notice, OutLink } from './basics.tsx';
import { NumberField, TextField } from './fields.tsx';
import { Icon } from './Icon.tsx';
import { Dialog } from './overlays.tsx';

/** The newest crawl of a website, refreshed every second while it runs. Without a website it stays null. */
export function useCrawl(siteId: string | null, onProgress?: () => void): Loaded<CrawlJob | null> {
  const job = useLoad(async (signal) => (siteId && (await api.crawls(siteId, signal))[0]) || null, [siteId]);
  const progress = useRef(onProgress);
  progress.current = onProgress;
  const running = job.data?.status === 'running';
  const wasRunning = useRef(false);

  useEffect(() => {
    if (running) wasRunning.current = true;
    if (!running && !wasRunning.current) return;
    refreshSites().catch(() => {});
    progress.current?.();
    if (!running) wasRunning.current = false;
  }, [running, job.data]);

  // Every answer or error schedules the next request
  useEffect(() => {
    if (!running || job.loading) return;
    const timer = setTimeout(job.reload, job.error ? 4000 : 1000);
    return () => clearTimeout(timer);
  }, [running, job.loading, job.data, job.error]);
  return job;
}

export function CrawlStatus({ job, onStop }: { job: CrawlJob; onStop?: () => void }) {
  const k = t.value.knowledge;
  const running = job.status === 'running';
  const title = {
    running: k.crawlRunning,
    done: k.crawlDone,
    failed: k.crawlFailed,
    cancelled: k.crawlCancelled,
  }[job.status];
  const share = job.found ? Math.min(1, (job.fetched + job.failed) / job.found) : 0;
  return (
    <section class={`crawl crawl-${job.status}`} aria-label={title}>
      <div class="crawl-head">
        {running ? (
          <span class="spinner" aria-hidden="true" />
        ) : (
          <Icon name={job.status === 'done' ? 'check' : 'alert'} size={16} />
        )}
        <strong>{title}</strong>
        <span class="muted">
          {running
            ? job.found
              ? k.crawlCounts(job.fetched, job.found)
              : k.crawlWaiting
            : `${k.crawlSummary(job.indexed, job.unchanged)} · ${formatRelative(job.finishedAt ?? job.startedAt, lang.value)}`}
        </span>
        {running && onStop && (
          <Button small tone="ghost" icon="stop" onClick={onStop}>
            {k.crawlStop}
          </Button>
        )}
      </div>
      {running && (
        <div
          class="progress"
          role="progressbar"
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={job.found}
          aria-valuenow={job.fetched}
        >
          <span style={{ transform: `scaleX(${share})` }} />
        </div>
      )}
      {job.needBrowser > 0 && <NeedBrowser pages={job.needBrowser} />}
      {job.kept > 0 && (
        <Notice tone="warn">
          <strong>{k.kept(job.kept)}</strong>
          <p>{k.keptWhy}</p>
        </Notice>
      )}
      {job.left > 0 && (
        <Notice tone="warn">
          <strong>{k.left(job.left)}</strong>
          <p>{k.leftWhy}</p>
        </Notice>
      )}
      {job.status === 'done' && job.indexed + job.unchanged === 0 && !job.needBrowser && (
        <p class="hint">{k.crawlNothing}</p>
      )}
      {job.errors.length > 0 && (
        // When nothing could be read, the reason is what matters.
        <details class="crawl-errors" open={job.status === 'failed'}>
          <summary>
            {k.crawlErrors(Math.max(job.failed, job.errors.length))}
            <Icon name="down" size={14} />
          </summary>
          <ul>
            {job.errors.map((e) => (
              <li key={e.url}>
                <OutLink url={e.url}>{pageName(e.url, job.startUrl)}</OutLink>
                <span class="muted">{pageReason(e.reason).text}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** What is missing on the server depends on its setup, so it is asked now and not when the job ran. */
function NeedBrowser({ pages }: { pages: number }) {
  const system = useLoad(api.system, []);
  const k = t.value.knowledge;
  return (
    <Notice tone="warn">
      <strong>{k.needBrowser(pages)}</strong>
      {system.data && (
        <p>
          {can('manage') || system.data.browser === 'ready'
            ? k.needBrowserFix[system.data.browser]
            : t.value.team.askServer}
        </p>
      )}
    </Notice>
  );
}

const MAX_PAGES = 5000;

export function CrawlDialog({
  site,
  onStarted,
  onClose,
}: {
  site: AdminSite;
  onStarted: (job: CrawlJob) => void;
  onClose: () => void;
}) {
  const [startUrl, setStartUrl] = useState(site.baseUrl);
  const [maxPages, setMaxPages] = useState(PAGES_TO_READ);
  const { busy, error, run } = useAction();
  const k = t.value.knowledge;
  const address = readAddress(startUrl);
  const validPages = Number.isInteger(maxPages) && maxPages >= 1 && maxPages <= MAX_PAGES;
  return (
    <Dialog title={k.crawlDialogTitle} onClose={onClose}>
      <form
        class="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!address || !validPages) return;
          run(async () => {
            // An address typed in full keeps its query, which some start pages need.
            const start = /^https?:/i.test(startUrl.trim()) ? startUrl.trim() : address;
            onStarted(await api.crawl(site.id, { startUrl: start, maxPages }));
            onClose();
          });
        }}
      >
        <p class="dialog-text">{k.crawlDialogBody}</p>
        <TextField
          label={k.startUrl}
          type="url"
          value={startUrl}
          onInput={setStartUrl}
          error={startUrl.trim() && !address ? t.value.setup.addressInvalid : null}
          autoFocus
        />
        <NumberField
          label={k.maxPages}
          value={maxPages}
          onInput={setMaxPages}
          min={1}
          max={MAX_PAGES}
          error={validPages ? null : t.value.settings.range('1', String(MAX_PAGES))}
        />
        <ErrorNotice error={error} />
        <div class="dialog-actions">
          <Button onClick={onClose}>{t.value.common.cancel}</Button>
          <Button type="submit" tone="primary" busy={busy} disabled={!address || !validPages}>
            {k.crawlStart}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
