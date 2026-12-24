import type { ComponentChildren } from 'preact';
import { describeError, t } from '../i18n/index.ts';
import { download } from '../lib/download.ts';
import { useAction } from '../lib/hooks.ts';
import { toast } from '../lib/store.ts';
import { Button, ErrorNotice } from './basics.tsx';
import { Choice } from './fields.tsx';
import { Dialog } from './overlays.tsx';

export type ExportFormat = 'csv' | 'json';

/** Any cheap request of the same site tells whether the session still holds. */
const exportPath = (siteId: string, what: string, query: Record<string, string>) =>
  [
    `sites/${encodeURIComponent(siteId)}/${what}/export?${new URLSearchParams(query)}`,
    `sites/${encodeURIComponent(siteId)}`,
  ] as const;

export function ExportDialog({
  siteId,
  what,
  title,
  format,
  onFormat,
  query = {},
  children,
  onClose,
}: {
  siteId: string;
  what: 'conversations' | 'contacts';
  title: string;
  format: ExportFormat;
  onFormat: (format: ExportFormat) => void;
  query?: Record<string, string>;
  children?: ComponentChildren;
  onClose: () => void;
}) {
  const { busy, error, run } = useAction();
  const e = t.value.export;
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        class="stack"
        onSubmit={(event) => {
          event.preventDefault();
          run(async () => {
            await download(...exportPath(siteId, what, { ...query, format }));
            onClose();
          });
        }}
      >
        {children}
        <Choice
          label={e.format}
          hint={e.formatHint[format]}
          value={format}
          options={{ csv: 'CSV', json: 'JSON' }}
          onChange={onFormat}
        />
        <ErrorNotice error={error} />
        <div class="dialog-actions">
          <Button onClick={onClose}>{t.value.common.cancel}</Button>
          <Button type="submit" tone="primary" icon="download" busy={busy}>
            {e.download}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** FAQ entries only come as the CSV that the import reads, so there is nothing to ask. */
export function FaqExportButton({ siteId }: { siteId: string }) {
  const { busy, run } = useAction();
  return (
    <Button
      tone="ghost"
      icon="download"
      busy={busy}
      onClick={() =>
        run(async () => {
          try {
            await download(...exportPath(siteId, 'faqs', {}));
          } catch (error) {
            toast(describeError(error), 'error');
          }
        })
      }
    >
      {t.value.export.button}
    </Button>
  );
}
