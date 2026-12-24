import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AdminSite, ChatMessage, LiveConversation, NoticeCode } from '../../shared/api.ts';
import { pageName, t } from '../i18n/index.ts';
import { extension } from '../lib/extension.ts';
import { formatDateTime, formatMoment } from '../lib/format.ts';
import { useFocused, useLoad } from '../lib/hooks.ts';
import {
  groups,
  isMine,
  isOffered,
  isRecent,
  live,
  livePath,
  markSeen,
  release,
  resumed,
  unread,
} from '../lib/live.ts';
import { lang, me, sites } from '../lib/store.ts';
import { dropOutgoing, loadTalk, type Outgoing, outbox, resend, talks, typing } from '../lib/talk.ts';
import { AnswerText, MessageText, SourceList } from '../ui/Answer.tsx';
import { Button, ErrorNotice, OutLink, Skeleton } from '../ui/basics.tsx';
import { Icon } from '../ui/Icon.tsx';
import { ClaimBar, Composer, EndedBar, OtherBar } from './LiveComposer.tsx';

/** One conversation: what was said, also by the assistant before, and the place to answer. */
export function LiveTalk({ site, id }: { site: AdminSite; id: string }) {
  const w = t.value.live;
  const now = live.value?.conversations.find((c) => c.id === id);
  // Once it has ended it is no longer in the list, but still on screen.
  const last = useRef<LiveConversation | undefined>(undefined);
  const held = useRef(false);
  const [released, setReleased] = useState(false);
  const mine = now !== undefined && isMine(now);
  if (now) last.current = now;
  if (mine) held.current = true;
  const c = last.current;

  const stage = now?.stage;
  const agent = now?.agentId;
  const history = useLoad((signal) => loadTalk(id, signal), [id, resumed.value, stage, agent]);
  const talk = talks.value.get(id);
  const focused = useFocused();
  const unanswered = now?.unanswered;
  useEffect(() => {
    if (now && focused) markSeen(now);
  }, [id, unanswered, focused]);
  useEffect(() => {
    if (mine) setReleased(false);
  }, [mine]);

  const others = [...groups.value.waiting, ...groups.value.mine.filter(unread)].filter((o) => o.id !== id);
  const visited = talk?.items.findLast((m) => m.role === 'user' && m.pageUrl);
  const url = c?.pageUrl ?? visited?.pageUrl;
  const title = c ? c.pageTitle : visited?.pageTitle;
  const home = sites.value.find((s) => s.id === c?.siteId) ?? site;
  const lastSaid = talk?.items.findLast((m) => m.role === 'user')?.createdAt ?? 0;

  return (
    <article class="live-talk">
      <header class="live-head">
        <a class="back split-back" href={livePath()}>
          <Icon name="left" size={16} />
          {t.value.nav.live}
          {others.length > 0 && <span class="count">{others.length}</span>}
        </a>
        <div>
          <h2>
            {url ? (
              <>
                <span>{w.onPage}</span>
                <OutLink url={url}>{title || pageName(url)}</OutLink>
              </>
            ) : (
              w.noPage
            )}
          </h2>
          <p class="muted">
            {[
              sites.value.length > 1 && home.name,
              c && languageOf(c.lang, talk?.items),
              talk?.startedAt && w.startedAt(formatMoment(talk.startedAt, lang.value)),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {mine && (
          <Button
            small
            title={w.releaseHint}
            onClick={async () => {
              setReleased(true);
              if (!(await release(id))) setReleased(false);
            }}
          >
            {w.release}
          </Button>
        )}
      </header>
      <ErrorNotice error={history.error} retry={history.reload} />
      {talk?.startedAt ? (
        <Log id={id} items={talk.items} isTyping={now !== undefined && typing.value.has(id)} site={home} />
      ) : (
        <div class="live-log">{history.loading && <Skeleton />}</div>
      )}
      {talk?.startedAt &&
        live.value &&
        (mine ? (
          <Composer id={id} site={home} />
        ) : now?.stage === 'waiting' ? (
          <ClaimBar id={id} since={now.since} />
        ) : now ? (
          <OtherBar id={id} name={now.agentName ?? ''} takenOver={held.current} />
        ) : (
          <EndedBar
            id={id}
            how={released ? 'released' : held.current ? 'left' : 'assistant'}
            open={isOffered(home) && isRecent(lastSaid)}
          />
        ))}
    </article>
  );
}

type Row =
  | { kind: 'time'; key: string; at: number }
  | { kind: 'page'; key: string; url: string; title: string | null }
  | { kind: 'notice'; key: string; message: ChatMessage }
  /** `first`: the speaker has changed. */
  | { kind: 'message'; key: string; message: ChatMessage; first: boolean };

/** After a pause this long the time is shown again. */
const PAUSE = 5 * 60_000;

export function talkRows(items: ChatMessage[]): Row[] {
  const rows: Row[] = [];
  let before = 0;
  let page: string | null = null;
  let speaker = '';
  for (const message of items) {
    const { id, role, mode, author, pageUrl, createdAt } = message;
    if (createdAt - before > PAUSE) {
      rows.push({ kind: 'time', key: `time-${id}`, at: createdAt });
      speaker = '';
    }
    before = createdAt;
    if (mode === 'notice') {
      rows.push({ kind: 'notice', key: id, message });
      speaker = '';
      continue;
    }
    if (role === 'user' && pageUrl && pageUrl !== page) {
      rows.push({ kind: 'page', key: `page-${id}`, url: pageUrl, title: message.pageTitle });
      page = pageUrl;
      speaker = '';
    }
    const now = role === 'user' ? 'visitor' : `${mode === 'human'}-${author}`;
    rows.push({ kind: 'message', key: id, message, first: now !== speaker });
    speaker = now;
  }
  return rows;
}

/** What the visitor writes in, where an add-on has found that out, and otherwise what their window is in. */
function languageOf(session: 'zh' | 'en', items: ChatMessage[] = []): string {
  const { langs } = t.value.live;
  const written = items.findLast((message) => message.role === 'user' && message.lang)?.lang;
  if (!written) return langs[session];
  const [code] = written.split('-');
  if (code === 'zh' || code === 'en') return langs[code];
  return new Intl.DisplayNames([lang.value], { type: 'language' }).of(written) ?? written;
}

function Log({
  id,
  items,
  isTyping,
  site,
}: {
  id: string;
  items: ChatMessage[];
  isTyping: boolean;
  site: AdminSite;
}) {
  const w = t.value.live;
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [below, setBelow] = useState(false);
  const sending = outbox.value.get(id) ?? [];
  const current = sending.find((entry) => !entry.failed);
  const newest = items.at(-1);

  const toEnd = () => box.current?.scrollTo({ top: box.current.scrollHeight });
  // Follows the conversation, unless the person has scrolled up to read
  useLayoutEffect(() => {
    if (atEnd.current) toEnd();
  }, [items, isTyping]);
  useLayoutEffect(() => {
    if (!atEnd.current && newest?.role === 'user') setBelow(true);
  }, [newest?.id]);
  useLayoutEffect(() => {
    if (sending.length) {
      atEnd.current = true;
      toEnd();
    }
    // A question before sending takes more room than the text.
  }, [sending.length, sending.some((entry) => entry.held)]);
  // The composer grows, the keyboard of a phone opens, and a question before sending gets its full height only after it is there.
  useEffect(() => {
    const observer = new ResizeObserver(() => atEnd.current && toEnd());
    observer.observe(box.current!);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <div class="live-frame">
      <div
        class="live-log"
        ref={box}
        role="log"
        aria-label={t.value.nav.conversations}
        onScroll={({ currentTarget: el }) => {
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          if (atEnd.current) setBelow(false);
        }}
      >
        <div ref={content}>
          {talkRows(items).map((row) => {
            switch (row.kind) {
              case 'time':
                return (
                  <p key={row.key} class="live-line">
                    {formatMoment(row.at, lang.value)}
                  </p>
                );
              case 'page':
                return (
                  <p key={row.key} class="live-line">
                    {t.value.conversations.onPage}{' '}
                    <OutLink url={row.url}>{row.title || pageName(row.url)}</OutLink>
                  </p>
                );
              case 'notice':
                return <NoticeLine key={row.key} message={row.message} />;
              default:
                return <Said key={row.key} message={row.message} first={row.first} site={site} />;
            }
          })}
          {sending.map((entry) => (
            <Unsent
              key={entry.clientId}
              id={id}
              entry={entry}
              site={site}
              // The others wait for this one.
              items={entry === current ? items : null}
            />
          ))}
          {isTyping && (
            <p class="live-typing">
              <span aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span class="sr">{w.typing}</span>
            </p>
          )}
        </div>
      </div>
      {below && (
        <button type="button" class="live-below" onClick={toEnd}>
          {w.newMessages}
          <Icon name="down" size={14} />
        </button>
      )}
    </div>
  );
}

/** An event such as "Li joined", in the reader's language. */
export function NoticeLine({ message }: { message: ChatMessage }) {
  const { notices } = t.value.live;
  if (!Object.hasOwn(notices, message.text)) return null;
  return <p class="live-line">{notices[message.text as NoticeCode](message.author ?? '')}</p>;
}

/** The visitor on the left; everyone who answers on the right. */
function Said({ message, first, site }: { message: ChatMessage; first: boolean; site: AdminSite }) {
  const c = t.value.conversations;
  const time = formatDateTime(message.createdAt, lang.value);
  const lead = first ? 'said is-first' : 'said';
  if (message.role === 'user') {
    return (
      <div class={`${lead} said-visitor`}>
        <p class="said-text" title={time}>
          <span class="sr">{c.visitor}: </span>
          <MessageText site={site} message={message} />
        </p>
      </div>
    );
  }
  if (message.mode === 'human') {
    const own = message.author === me.value?.user?.name;
    return (
      <div class={`${lead} said-staff`}>
        {first && <span class={own ? 'sr' : 'said-who'}>{message.author}</span>}
        <p class="said-text" title={time}>
          <MessageText site={site} message={message} />
        </p>
      </div>
    );
  }
  return (
    <div class={`${lead} said-assistant`}>
      {first && <span class="said-who">{c.assistant}</span>}
      <div class="said-text" title={time}>
        {message.status === 'streaming' && !message.text && <p class="muted">{c.streaming}</p>}
        <MessageText
          site={site}
          message={message}
          show={(text) => <AnswerText text={text} sources={message.sources} site={site} />}
        />
        <SourceList sources={message.sources ?? []} />
      </div>
      {message.answered === false && <span class="tag tag-warn">{t.value.overview.sourceNone}</span>}
    </div>
  );
}

function Unsent({
  id,
  entry,
  site,
  items,
}: {
  id: string;
  entry: Outgoing;
  site: AdminSite;
  /** Null while the message waits for one before it. */
  items: ChatMessage[] | null;
}) {
  const w = t.value.live;
  const { reply: Check, sending: Sending } = extension.value;
  if (entry.held && Check) {
    const { check, decide } = entry.held;
    return (
      <Check
        text={entry.text}
        check={check}
        send={(confirmed) => decide(confirmed === undefined ? {} : { confirmed })}
        takeBack={() => decide(null)}
      />
    );
  }
  return (
    <div class="said said-staff is-first">
      <p class={entry.failed ? 'said-text is-failed' : 'said-text is-sending'}>{entry.text}</p>
      {entry.failed ? (
        <span class="said-state is-urgent" role="alert">
          <Icon name="alert" size={14} />
          {w.notSent}
          <button type="button" class="link" onClick={() => resend(id, entry)}>
            {t.value.common.retry}
          </button>
          <button type="button" class="link" onClick={() => dropOutgoing(id, entry.clientId)}>
            {t.value.common.delete}
          </button>
        </span>
      ) : (
        <span class="said-state is-late">
          {Sending && items && !entry.confirmed ? (
            <Sending site={site} items={items}>
              {w.sending}
            </Sending>
          ) : (
            w.sending
          )}
        </span>
      )}
    </div>
  );
}
