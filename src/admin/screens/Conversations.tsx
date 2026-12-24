import { useState } from 'preact/hooks';
import type { AdminConversation, AdminSite, ChatMessage } from '../../shared/api.ts';
import { describeError, pageName, t } from '../i18n/index.ts';
import { api, type ConversationFilter } from '../lib/api.ts';
import { extension, inBrief } from '../lib/extension.ts';
import { formatDateTime, formatRelative } from '../lib/format.ts';
import { useAction, useDebounced, useLoad } from '../lib/hooks.ts';
import { isMine, isOffered, isRecent, live, livePath, take } from '../lib/live.ts';
import { usePages } from '../lib/pages.ts';
import { navigate, sitePath } from '../lib/router.ts';
import { ask, can, lang, toast } from '../lib/store.ts';
import { AnswerMeta, AnswerText, MessageText, Passages } from '../ui/Answer.tsx';
import {
  Button,
  Empty,
  ErrorNotice,
  LinkButton,
  Notice,
  OutLink,
  PageHead,
  Segmented,
  Skeleton,
} from '../ui/basics.tsx';
import { ExportDialog, type ExportFormat } from '../ui/Export.tsx';
import { Choice, SearchField } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';
import { More } from '../ui/More.tsx';
import { AnswerDialog } from './AnswerDialog.tsx';
import { NoticeLine } from './LiveTalk.tsx';

/** conversations · conversations/<id> */
export function Conversations({ site, rest }: { site: AdminSite; rest: string[] }) {
  const [filter, setFilter] = useState<ConversationFilter>('all');
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 250);
  const [exporting, setExporting] = useState(false);
  const list = usePages(
    (offset, limit, signal) => api.conversations(site.id, { q, filter, offset, limit }, signal),
    [q, filter],
  );
  const c = t.value.conversations;
  // On a phone the list and one conversation are two screens; everywhere else the newest one is open already.
  const selected = rest[0];
  const shown = selected ?? list.items?.[0]?.id;
  const nothing = list.items?.length === 0 && !q && filter === 'all';

  return (
    <div class={selected ? 'talks has-selection' : 'talks'}>
      <PageHead title={t.value.nav.conversations}>
        {!nothing && (
          <Segmented
            label={c.filter}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: c.all },
              { value: 'unanswered', label: c.unanswered },
              { value: 'negative', label: c.negative },
              { value: 'interested', label: t.value.leads.interested },
            ]}
          />
        )}
        {!nothing && can('knowledge') && (
          <Button tone="ghost" icon="download" onClick={() => setExporting(true)}>
            {t.value.export.button}
          </Button>
        )}
      </PageHead>
      {exporting && (
        <ExportConversations
          site={site}
          filter={filter}
          searching={q !== ''}
          onClose={() => setExporting(false)}
        />
      )}
      {nothing && !selected ? (
        <Empty icon="chat" title={c.empty}>
          {c.emptyBody}
        </Empty>
      ) : (
        <div class="split">
          <div class="split-list">
            <SearchField value={query} onInput={setQuery} placeholder={c.search} />
            {filter === 'interested' && <p class="hint">{t.value.leads.interestedHint}</p>}
            <ErrorNotice error={list.error} retry={list.reload} />
            {!list.items && list.loading && <Skeleton />}
            {list.items?.length === 0 && <p class="no-match">{c.noMatch}</p>}
            <ul class={list.loading ? 'talk-list refetching' : 'talk-list'}>
              {list.items?.map((item) => (
                <li key={item.id}>
                  <TalkLink site={site} item={item} active={item.id === shown} />
                </li>
              ))}
            </ul>
            <More list={list} />
          </div>
          <div class="split-detail">
            {shown ? (
              <Transcript
                key={shown}
                site={site}
                id={shown}
                onChanged={(change) => list.update((item) => item.id === shown, change)}
                onDeleted={() => {
                  list.drop((item) => item.id === shown);
                  navigate(sitePath(site.id, 'conversations'));
                }}
              />
            ) : (
              !list.loading && <p class="split-pick">{c.pick}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const RANGES = ['7', '30', '90', 'all'] as const;

function ExportConversations(props: {
  site: AdminSite;
  filter: ConversationFilter;
  searching: boolean;
  onClose: () => void;
}) {
  const [range, setRange] = useState<(typeof RANGES)[number]>('30');
  const [filter, setFilter] = useState(props.filter);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const c = t.value.conversations;
  const e = t.value.export;
  // Days are UTC on the server. Only whole presets are offered, so no date has to be shown or converted.
  const from =
    range === 'all'
      ? null
      : new Date(Date.now() - (Number(range) - 1) * 86_400_000).toISOString().slice(0, 10);
  return (
    <ExportDialog
      siteId={props.site.id}
      what="conversations"
      title={e.conversationsTitle}
      format={format}
      onFormat={setFormat}
      query={{ filter, ...(from && { from }) }}
      onClose={props.onClose}
    >
      <Choice
        label={e.range}
        hint={e.rangeHint}
        value={range}
        options={Object.fromEntries(RANGES.map((key) => [key, e.ranges[key]])) as typeof e.ranges}
        onChange={(value) => setRange(value as typeof range)}
      />
      <Choice
        label={e.filter}
        hint={
          props.searching
            ? e.searchIgnored
            : filter === 'interested'
              ? t.value.leads.interestedHint
              : undefined
        }
        value={filter}
        options={{
          all: c.all,
          unanswered: c.unanswered,
          negative: c.negative,
          interested: t.value.leads.interested,
        }}
        onChange={setFilter}
      />
    </ExportDialog>
  );
}

function TalkLink({ site, item, active }: { site: AdminSite; item: AdminConversation; active: boolean }) {
  const c = t.value.conversations;
  return (
    <a
      class="talk"
      href={sitePath(site.id, 'conversations', item.id)}
      aria-current={active ? 'true' : undefined}
    >
      <strong>{inBrief(item.firstQuestion, item.translation) || '–'}</strong>
      <span class="talk-meta">
        <span>{formatRelative(item.lastActiveAt, lang.value)}</span>
        {item.user && <span class="talk-user">{item.user.name || item.user.id}</span>}
        {item.channel !== 'web' && <span>{t.value.shell.channel[item.channel]}</span>}
        <span>{c.count(item.messages)}</span>
        {item.interested && <span title={t.value.leads.interestedHint}>{t.value.leads.interested}</span>}
        {item.unanswered > 0 && <span class="is-warn">{c.unansweredBadge(item.unanswered)}</span>}
        {item.negative > 0 && <span class="is-warn">{c.negativeBadge(item.negative)}</span>}
        {item.blocked && <span class="is-urgent">{c.blocked}</span>}
        {item.staff.length > 0 && (
          <span class="talk-staff">
            <Icon name="headset" size={14} />
            {t.value.live.staff(item.staff)}
          </span>
        )}
      </span>
    </a>
  );
}

function Transcript({
  site,
  id,
  onChanged,
  onDeleted,
}: {
  site: AdminSite;
  id: string;
  onChanged: (change: Partial<AdminConversation>) => void;
  onDeleted: () => void;
}) {
  const talk = useLoad((signal) => api.conversation(id, signal), [id]);
  const [answering, setAnswering] = useState<string | null>(null);
  const c = t.value.conversations;
  const back = (
    <a class="back split-back" href={sitePath(site.id, 'conversations')}>
      <Icon name="left" size={16} />
      {t.value.nav.conversations}
    </a>
  );
  if (!talk.data) {
    return (
      <>
        {back}
        <ErrorNotice error={talk.error} retry={talk.reload} />
        {talk.loading && <Skeleton />}
      </>
    );
  }
  const { data } = talk;
  const { conversation: Above } = extension.value;

  const setBlocked = async (blocked: boolean) => {
    if (blocked && !(await ask({ title: c.blockTitle, body: c.blockBody, confirm: c.block, danger: true })))
      return;
    try {
      await api.blockConversation(id, blocked);
      talk.set((current) => ({ ...current, blocked }));
      onChanged({ blocked });
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };
  const remove = async () => {
    const confirm = t.value.common.delete;
    if (!(await ask({ title: c.deleteTitle, body: c.deleteBody, confirm, danger: true }))) return;
    try {
      await api.deleteConversation(id);
      toast(t.value.common.deleted);
      onDeleted();
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };

  let page: string | null = null;
  return (
    <article>
      {back}
      <header class="talk-head">
        <div>
          <h2>{data.user ? data.user.name || data.user.id : formatDateTime(data.startedAt, lang.value)}</h2>
          <p class="muted">
            {data.user && (
              <>
                {data.user.name && `${data.user.id} · `}
                {formatDateTime(data.startedAt, lang.value)}
                {' · '}
              </>
            )}
            {data.channel !== 'web' && `${t.value.shell.channel[data.channel]} · `}
            {c.count(data.messages)}
            {data.firstPageUrl && (
              <>
                {' · '}
                <OutLink url={data.firstPageUrl}>{c.startedOn(pageName(data.firstPageUrl))}</OutLink>
              </>
            )}
          </p>
        </div>
        <div class="row">
          <Button small icon="ban" onClick={() => setBlocked(!data.blocked)}>
            {data.blocked ? c.unblock : c.block}
          </Button>
          {can('knowledge') && (
            <Button small icon="trash" onClick={remove}>
              {t.value.common.delete}
            </Button>
          )}
        </div>
      </header>
      <StepIn site={site} conversation={data} />
      {Above && <Above site={site} id={id} items={data.items} reload={talk.reload} />}
      <ol class="transcript">
        {data.items.map((message, i) => {
          // The page is shown once, when the visitor arrives there.
          const moved = message.role === 'user' && message.pageUrl !== null && message.pageUrl !== page;
          if (moved) page = message.pageUrl;
          const asked = data.items[i - 1];
          return (
            <li key={message.id}>
              {moved && message.pageUrl && (
                <p class="moved">
                  {c.onPage}
                  <OutLink url={message.pageUrl}>{message.pageTitle || pageName(message.pageUrl)}</OutLink>
                </p>
              )}
              {message.mode === 'notice' ? (
                <NoticeLine message={message} />
              ) : message.role === 'user' ? (
                <p class="bubble">
                  <span class="sr">{c.visitor}: </span>
                  <MessageText site={site} message={message} />
                </p>
              ) : message.mode === 'human' ? (
                <div class="staff-said">
                  <span>{message.author}</span>
                  <p>
                    <MessageText site={site} message={message} />
                  </p>
                </div>
              ) : (
                <Reply
                  message={message}
                  site={site}
                  onAnswer={
                    can('knowledge') && asked?.role === 'user' ? () => setAnswering(asked.text) : undefined
                  }
                />
              )}
            </li>
          );
        })}
      </ol>
      {answering !== null && (
        <AnswerDialog site={site} question={answering} onClose={() => setAnswering(null)} />
      )}
    </article>
  );
}

/** For a visitor who is still there: somebody else is talking to them, or this person can. */
function StepIn({
  site,
  conversation: { id, lastActiveAt, blocked },
}: {
  site: AdminSite;
  conversation: AdminConversation;
}) {
  const w = t.value.live;
  const { busy, run } = useAction();
  const now = live.value?.conversations.find((c) => c.id === id);
  const open = (
    <LinkButton small href={livePath(id)}>
      {w.openLive}
    </LinkButton>
  );
  if (now?.stage === 'active') {
    const note = isMine(now) ? w.mineNote : w.otherNote(now.agentName ?? '');
    return (
      <Notice tone="info" action={open}>
        {note}
      </Notice>
    );
  }
  if (!live.value || (!now && (blocked || !isOffered(site) || !isRecent(lastActiveAt)))) return null;
  const stepIn = () =>
    run(async () => {
      if (await take(id)) navigate(livePath(id));
    });
  return (
    <Notice
      tone="info"
      action={
        <Button small tone="primary" busy={busy} onClick={stepIn}>
          {now ? w.take : w.stepIn}
        </Button>
      }
    >
      {now ? w.waitingHere : w.stepInHint}
    </Notice>
  );
}

function Reply({
  message,
  site,
  onAnswer,
}: {
  message: ChatMessage;
  site: AdminSite;
  onAnswer?: () => void;
}) {
  const c = t.value.conversations;
  const improvable = message.answered === false || message.rating === -1;
  const sources = message.sources ?? [];
  // The answer and what it rests on stand side by side, as the visitor has them: the text and the marked page.
  return (
    <div class={sources.length ? 'answer has-passages' : 'answer'}>
      <div>
        <span class="sr">{c.assistant}: </span>
        {message.status === 'streaming' && !message.text && <p class="muted">{c.streaming}</p>}
        <MessageText
          site={site}
          message={message}
          show={(text) => <AnswerText text={text} sources={message.sources} site={site} />}
        />
        <AnswerMeta message={message}>
          {improvable && onAnswer && (
            <button type="button" class="link" onClick={onAnswer}>
              {c.addAnswer}
            </button>
          )}
        </AnswerMeta>
      </div>
      <Passages sources={sources} />
    </div>
  );
}
