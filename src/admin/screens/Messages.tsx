import { useState } from 'preact/hooks';
import type { AdminContact, AdminSite } from '../../shared/api.ts';
import { describeError, pageName, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { extension } from '../lib/extension.ts';
import { formatDateTime, formatNumber, formatRelative } from '../lib/format.ts';
import { useLoad } from '../lib/hooks.ts';
import { inboxChanges } from '../lib/live.ts';
import { sitePath } from '../lib/router.ts';
import { ask, bumpStat, can, lang, me, toast } from '../lib/store.ts';
import {
  Button,
  CopyButton,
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
import { LeadField } from '../ui/Schema.tsx';

/** Someone who may want to buy left a way to reach them. It stays marked until somebody has been in touch. */
export const Leads = ({ site }: { site: AdminSite }) => <Inbox site={site} kind="leads" />;
export const Messages = ({ site }: { site: AdminSite }) => <Inbox site={site} kind="messages" />;

function Inbox({ site, kind }: { site: AdminSite; kind: 'leads' | 'messages' }) {
  const contacts = useLoad((signal) => api.contacts(site.id, kind, signal), [inboxChanges.value]);
  const [filter, setFilter] = useState<'all' | 'open'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const isLeads = kind === 'leads';
  const stat = isLeads ? 'openLeads' : 'unreadContacts';
  const m = t.value.messages;
  const l = t.value.leads;
  const { leads, webhookUrl } = site.settings.behavior;
  const offersNotices = can('manage') && !webhookUrl;
  const items = contacts.data ?? [];
  const shown = filter === 'all' ? items : items.filter((item) => !item.read || item.id === open);

  const setRead = async (contact: AdminContact, read: boolean) => {
    if (contact.read === read) return;
    const apply = (value: boolean) => {
      contacts.set((list) => list.map((item) => (item.id === contact.id ? { ...item, read: value } : item)));
      bumpStat(site.id, stat, value ? -1 : 1);
    };
    apply(read);
    try {
      await api.markContact(contact.id, read);
    } catch (error) {
      apply(!read);
      toast(describeError(error), 'error');
    }
  };

  const remove = async (contact: AdminContact) => {
    const { deleteTitle: title, deleteBody: body } = isLeads ? l : m;
    if (!(await ask({ title, body, confirm: t.value.common.delete, danger: true }))) return;
    try {
      await api.deleteContact(contact.id);
      contacts.set((list) => list.filter((item) => item.id !== contact.id));
      if (!contact.read) bumpStat(site.id, stat, -1);
      toast(t.value.common.deleted);
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };

  return (
    <>
      <PageHead
        title={t.value.nav[kind]}
        headline={isLeads && <LeadStatement site={site} />}
        intro={isLeads ? items.length > 0 && l.intro(site.settings.privacy.retentionDays) : m.intro}
      >
        {items.length > 0 && (
          <Segmented
            label={t.value.conversations.filter}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: isLeads ? l.filterAll : m.filterAll },
              { value: 'open', label: isLeads ? l.filterOpen : m.filterUnread, count: site.stats[stat] },
            ]}
          />
        )}
        {items.length > 0 && can('knowledge') && (
          <Button tone="ghost" icon="download" onClick={() => setExporting(true)}>
            {t.value.export.button}
          </Button>
        )}
      </PageHead>
      {exporting && (
        <ExportDialog
          siteId={site.id}
          what="contacts"
          title={isLeads ? l.exportTitle : t.value.export.messagesTitle}
          format={format}
          onFormat={setFormat}
          query={{ kind }}
          onClose={() => setExporting(false)}
        />
      )}
      {isLeads && !leads.enabled && (
        <Notice
          tone="info"
          action={
            can('manage') && (
              <LinkButton small href={sitePath(site.id, 'settings', 'leads')}>
                {l.offAction}
              </LinkButton>
            )
          }
        >
          {l.off} {!can('manage') && t.value.team.ownerOnly}
        </Notice>
      )}
      <ErrorNotice error={contacts.error} retry={contacts.reload} />
      {!contacts.data && contacts.loading && <Skeleton />}
      {contacts.data && !items.length && (
        <Empty
          icon={isLeads ? 'tag' : 'inbox'}
          title={isLeads ? l.empty : m.empty}
          actions={
            offersNotices && (
              <LinkButton href={sitePath(site.id, 'settings', 'notify')}>
                {t.value.notify.offerAction}
              </LinkButton>
            )
          }
        >
          {[isLeads ? l.emptyBody : m.emptyBody, ...(offersNotices ? [t.value.notify.offer] : [])].join(
            lang.value === 'zh' ? '' : ' ',
          )}
        </Empty>
      )}
      <div class={isLeads && items.length > 0 ? 'beside' : undefined}>
        {items.length > 0 && !shown.length && <p class="no-match">{isLeads ? l.noneOpen : m.noUnread}</p>}
        {shown.length > 0 && (
          <ul class={isLeads ? 'inbox letters is-leads' : 'inbox letters'}>
            {shown.map((contact) => (
              <Row
                key={contact.id}
                site={site}
                contact={contact}
                open={open === contact.id}
                onToggle={() => {
                  const opening = open !== contact.id;
                  setOpen(opening ? contact.id : null);
                  // Reading about a lead is not the same as getting in touch.
                  // A guest of the trial only reads: an error for opening a message would make no sense.
                  if (opening && !isLeads && !me.value?.trial) setRead(contact, true);
                }}
                onRead={(read) => {
                  if (!isLeads) setOpen(null);
                  setRead(contact, read);
                }}
                onDelete={() => remove(contact)}
              />
            ))}
          </ul>
        )}
        {isLeads && items.length > 0 && (
          <LeadSide site={site} question={(items.find((item) => !item.read) ?? items[0]!).message} />
        )}
      </div>
    </>
  );
}

/** Beside the list: the field as visitors meet it, and how many of those who asked used it. */
function LeadSide({ site, question }: { site: AdminSite; question: string }) {
  const { data } = useLoad((signal) => api.overview(site.id, 30, signal), [inboxChanges.value]);
  const n = (value: number) => formatNumber(value, lang.value);
  const { interested = 0, leadVisitors: left = 0 } = data?.totals ?? {};
  return (
    <aside class="beside-aside">
      <LeadField
        question={question}
        prompt={site.settings.behavior.leads.text || t.value.leads.textPlaceholder}
        rate={
          interested > 0
            ? { asked: interested, left, text: t.value.schema.lead.rate(n(left), n(interested)) }
            : null
        }
      />
    </aside>
  );
}

function LeadStatement({ site }: { site: AdminSite }) {
  const { data } = useLoad((signal) => api.overview(site.id, 30, signal), [inboxChanges.value]);
  if (!data?.totals.interested) return t.value.nav.leads;
  const n = (value: number) => formatNumber(value, lang.value);
  const { interested, leads, leadVisitors } = data.totals;
  const [before, fact, after] = t.value.leads.statement(n(interested), n(leads), n(leadVisitors));
  return (
    <span class="statement">
      {before}
      <mark>{fact}</mark>
      {after}
    </span>
  );
}

const isEmail = (text: string) => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(text);
const isPhone = (text: string) => /^\+?[\d\s()-]{6,20}$/.test(text);

function Row({
  site,
  contact,
  open,
  onToggle,
  onRead,
  onDelete,
}: {
  site: AdminSite;
  contact: AdminContact;
  open: boolean;
  onToggle: () => void;
  onRead: (read: boolean) => void;
  onDelete: () => void;
}) {
  const m = t.value.messages;
  const l = t.value.leads;
  const { lead, read } = contact;
  const address = contact.contact.trim();
  const { contact: Text } = extension.value;
  const written = (brief: boolean) =>
    Text ? <Text site={site} contact={contact} brief={brief} show={(text) => text} /> : contact.message;
  return (
    <li class={contact.read ? 'letter' : 'letter is-unread'}>
      <button type="button" class="letter-head" aria-expanded={open} onClick={onToggle}>
        <span class="letter-dot">{!contact.read && <span class="sr">{lead ? l.open : m.unread}</span>}</span>
        <strong>{lead && contact.name ? `${contact.name} · ${address}` : contact.name || address}</strong>
        <span class="letter-text">{written(true)}</span>
        <time dateTime={new Date(contact.createdAt).toISOString()}>
          {formatRelative(contact.createdAt, lang.value)}
        </time>
      </button>
      {open && (
        <div class="letter-body">
          <p class="letter-message">
            {lead && <span class="muted">{l.asked} </span>}
            {written(false)}
          </p>
          <p class="muted">
            {!lead && `${contact.name || m.anonymous} · ${address} · `}
            {formatDateTime(contact.createdAt, lang.value)}
            {contact.pageUrl && (
              <>
                {' · '}
                <OutLink url={contact.pageUrl}>{m.from(pageName(contact.pageUrl))}</OutLink>
              </>
            )}
          </p>
          <div class="row">
            {isEmail(address) && (
              <LinkButton small tone="primary" href={`mailto:${encodeURIComponent(address)}`}>
                {m.reply}
              </LinkButton>
            )}
            {isPhone(address) && (
              <LinkButton small tone="primary" href={`tel:${address.replace(/[^\d+]/g, '')}`}>
                {m.call}
              </LinkButton>
            )}
            <CopyButton small text={address} />
            {contact.conversationId && (
              <LinkButton small href={sitePath(site.id, 'conversations', contact.conversationId)}>
                {m.conversation}
              </LinkButton>
            )}
            {lead ? (
              <Button
                small
                icon={read ? undefined : 'check'}
                tone={read ? 'ghost' : undefined}
                onClick={() => onRead(!read)}
              >
                {read ? l.markOpen : l.markDone}
              </Button>
            ) : (
              <Button small tone="ghost" onClick={() => onRead(false)}>
                {m.markUnread}
              </Button>
            )}
            <Button small tone="ghost" icon="trash" onClick={onDelete}>
              {t.value.common.delete}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
