import { t } from '../i18n/index.ts';
import type { Paged } from '../lib/pages.ts';
import { Button } from './basics.tsx';

export function More<T>({ list }: { list: Paged<T> }) {
  if (!list.items?.length || (!list.more && list.total <= 30)) return null;
  const c = t.value.common;
  return (
    <div class="more">
      <span class="muted">{c.shown(list.items.length, list.total)}</span>
      {list.more && (
        <Button small onClick={list.more} busy={list.loading}>
          {c.more}
        </Button>
      )}
    </div>
  );
}
