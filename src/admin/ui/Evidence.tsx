import type { AdminSite, Evidence } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { sitePath } from '../lib/router.ts';
import { OutLink } from './basics.tsx';
import { Icon } from './Icon.tsx';

/**
 * The passages behind an answer, word for word and marked as on the visitor's page, each under the name of its page
 * and with the way there.
 */
export function Quotes({
  site,
  evidence,
  first = 1,
}: {
  site: AdminSite;
  evidence: Evidence[];
  first?: number;
}) {
  if (!evidence.length) return null;
  const rest = evidence.slice(first);
  const row = (item: Evidence, i: number) => <Quote key={i} site={site} evidence={item} />;
  return (
    <div class="quotes">
      {evidence.slice(0, first).map(row)}
      {rest.length > 0 && (
        <details>
          <summary>
            {t.value.prep.moreEvidence(rest.length)}
            <Icon name="down" size={14} />
          </summary>
          {rest.map(row)}
        </details>
      )}
    </div>
  );
}

function Quote({ site, evidence }: { site: AdminSite; evidence: Evidence }) {
  const { url, docId, quote, heading } = evidence;
  const title = evidence.title || (url ? pageName(url) : '');
  return (
    <figure class="quote">
      <figcaption>
        <Icon name="file" size={14} />
        {url ? (
          <OutLink url={url} passage={quote}>
            {title}
            <Icon name="external" size={12} />
          </OutLink>
        ) : docId ? (
          <a href={sitePath(site.id, 'knowledge', 'doc', docId)}>{title}</a>
        ) : (
          <span>{title}</span>
        )}
        {heading && heading !== title && <span class="quote-place">{heading}</span>}
      </figcaption>
      <blockquote>
        <mark>{quote}</mark>
      </blockquote>
    </figure>
  );
}
