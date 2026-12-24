import type { PageContext } from '../../shared/api.ts';
import { redactPath, redactPii } from '../../shared/redact.ts';
import type { KnownPage, Site } from '../contracts.ts';

/** The address to keep. Indexed pages are public; the path of any other may name a person: /u/john@example.com. */
export function recordedUrl(site: Site, known: KnownPage | null, url: string): string {
  return known || !url || !site.settings.privacy.redactPii ? url : redactPath(url);
}

/** The address a model may read. Whoever made a link chose its query, so that part is left out. */
export function plainUrl(known: KnownPage | null, url: string): string {
  if (known) return known.url;
  return URL.canParse(url) ? new URL(url).origin + new URL(url).pathname : '';
}

/** What the browser says about the page, without personal data. */
export function cleanPage(site: Site, known: KnownPage | null, page: PageContext): PageContext {
  const clean = site.settings.privacy.redactPii ? redactPii : (text: string) => text;
  return {
    url: recordedUrl(site, known, page.url),
    title: clean(page.title),
    headings: page.headings?.map(clean) ?? [],
    excerpt: clean(page.excerpt ?? ''),
    selection: clean(page.selection ?? ''),
    vars: Object.fromEntries(Object.entries(page.vars ?? {}).map(([key, value]) => [key, clean(value)])),
  };
}
