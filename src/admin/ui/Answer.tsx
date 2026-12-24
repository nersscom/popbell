import type { ComponentChildren } from 'preact';
import type { AdminSite, AnswerMode, ChatMessage, Source } from '../../shared/api.ts';
import { linkHosts } from '../../shared/hosts.ts';
import { type MdNode, parseMarkdown, safeLink, type Tag } from '../../widget/markdown.ts';
import { t } from '../i18n/index.ts';
import { extension, type Show } from '../lib/extension.ts';
import { formatDuration } from '../lib/format.ts';
import { OutLink } from './basics.tsx';
import { Icon } from './Icon.tsx';

function modeLabel(mode: AnswerMode | undefined): string {
  const o = t.value.overview;
  switch (mode) {
    case 'faq':
      return o.sourceFaq;
    case 'cache':
      return o.sourceCache;
    case 'llm':
      return o.sourceLlm;
    case 'extractive':
      return o.sourceExtractive;
    default:
      return o.sourceNone;
  }
}

function toView(node: MdNode, key: number): ComponentChildren {
  if (typeof node === 'string') return node;
  const children = node.children.map(toView);
  switch (node.tag) {
    case 'a':
      return (
        <a key={key} href={node.href} target="_blank" rel="noopener noreferrer nofollow">
          {children}
        </a>
      );
    case 'cite':
      return (
        <sup key={key} class="cite">
          {node.n}
        </sup>
      );
    case 'pre':
      return (
        <pre key={key}>
          <code>{children}</code>
        </pre>
      );
    case 'ol':
      return (
        <ol key={key} start={Number(node.info) || 1}>
          {children}
        </ol>
      );
    case 'table':
      return (
        <div key={key} class="md-table">
          <table>
            <tbody>{children}</tbody>
          </table>
        </div>
      );
    case 'br':
    case 'hr': {
      const Void = node.tag;
      return <Void key={key} />;
    }
    default: {
      const Tag = node.tag;
      return <Tag key={key}>{children}</Tag>;
    }
  }
}

/** The answer as visitors see it, built from parsed data and never from HTML. */
export function AnswerText({
  text,
  sources,
  site,
  live,
}: {
  text: string;
  sources?: Source[];
  site: AdminSite;
  live?: boolean;
}) {
  const hosts = linkHosts(site);
  const nodes = parseMarkdown(text, {
    link: (url) => safeLink(url, site.baseUrl, hosts),
    hasSource: (n) => Boolean(sources?.some((s) => s.n === n)),
    live,
  });
  return <div class="md">{nodes.map(toView)}</div>;
}

/** What somebody said: as it is, or as an add-on shows it. */
export function MessageText({
  site,
  message,
  show = (text) => text,
}: {
  site: AdminSite;
  message: ChatMessage;
  show?: Show;
}) {
  const { message: View } = extension.value;
  return View ? <View site={site} message={message} show={show} /> : show(message.text);
}

/** An answer in one line of a list, without the marks for bold text, lists and links. */
export function plainAnswer(text: string): string {
  const words = (node: MdNode): string =>
    typeof node === 'string'
      ? node
      : node.tag === 'cite'
        ? ''
        : node.children.map(words).join('') + (INLINE.has(node.tag) ? '' : ' ');
  // The addresses are left out, so it does not matter where they lead, and so are the numbers of the sources.
  const nodes = parseMarkdown(text, { link: (url) => url, hasSource: () => true });
  return nodes.map(words).join('').replace(/\s+/g, ' ').trim();
}
const INLINE: ReadonlySet<Tag> = new Set(['strong', 'em', 'del', 'code', 'a', 'cite']);

export function SourceList({ sources }: { sources: Source[] }) {
  if (!sources.length) return null;
  return (
    <details class="sources">
      <summary>
        {t.value.conversations.sources(sources.length)}
        <Icon name="down" size={14} />
      </summary>
      <SourceItems sources={sources} />
    </details>
  );
}

export function SourceItems({ sources }: { sources: Source[] }) {
  return (
    <ol>
      {sources.map((source) => (
        <li key={source.n} value={source.n}>
          {source.url ? <OutLink url={source.url}>{source.title}</OutLink> : <span>{source.title}</span>}
          {source.heading && <span class="muted"> · {source.heading}</span>}
          <p>{source.snippet}</p>
        </li>
      ))}
    </ol>
  );
}

/** The passages an answer rests on, each marked as on the visitor's page and with the way there. */
export function Passages({ sources }: { sources: Source[] }) {
  if (!sources.length) return null;
  // Two numbers in the answer may point at the same passage. It is shown once, under both.
  const passages: { numbers: number[]; source: Source }[] = [];
  for (const source of sources) {
    const same = passages.find((p) => p.source.url === source.url && p.source.snippet === source.snippet);
    if (same) same.numbers.push(source.n);
    else passages.push({ numbers: [source.n], source });
  }
  return (
    <ol class="passages" aria-label={t.value.conversations.sources(sources.length)}>
      {passages.map(({ numbers, source }) => (
        <li key={source.n}>
          <figure class="quote">
            <figcaption>
              {numbers.map((n) => (
                <span key={n} class="cite">
                  {n}
                </span>
              ))}
              {source.url ? (
                <OutLink url={source.url} passage={source.snippet}>
                  {source.title}
                  <Icon name="external" size={12} />
                </OutLink>
              ) : (
                <span>{source.title}</span>
              )}
              {source.heading && source.heading !== source.title && (
                <span class="quote-place">{source.heading}</span>
              )}
            </figcaption>
            <blockquote>
              <mark>{source.snippet}</mark>
            </blockquote>
          </figure>
        </li>
      ))}
    </ol>
  );
}

/** How the answer was made: useful to the owner, invisible to visitors. */
export function AnswerMeta({
  message,
  children,
}: {
  message: ChatMessage & { ratingReason?: string };
  children?: ComponentChildren;
}) {
  const c = t.value.conversations;
  const status = message.status === 'stopped' ? c.stopped : message.status === 'error' ? c.failed : null;
  const missing = message.answered === false;
  return (
    <div class="answer-meta">
      <span class={missing ? 'tag tag-warn' : 'tag'}>
        {missing ? t.value.overview.sourceNone : modeLabel(message.mode)}
      </span>
      {status && <span>{status}</span>}
      {message.firstTokenMs !== undefined && message.firstTokenMs !== null && (
        <span>{t.value.attempt.firstToken(formatDuration(message.firstTokenMs))}</span>
      )}
      {message.rating === 1 && (
        <span class="rating">
          <Icon name="up" size={14} />
          {c.helpful}
        </span>
      )}
      {message.rating === -1 && (
        <span class="rating rating-down">
          <Icon name="thumbDown" size={14} />
          {c.unhelpful}
          {message.ratingReason && <q>{message.ratingReason}</q>}
        </span>
      )}
      {children}
    </div>
  );
}
