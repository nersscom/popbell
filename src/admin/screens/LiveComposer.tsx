import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import type { AdminSite } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { extension } from '../lib/extension.ts';
import { useAction } from '../lib/hooks.ts';
import { take } from '../lib/live.ts';
import { me, toast } from '../lib/store.ts';
import { draftOf, propose, send, talks, type, undoProposal } from '../lib/talk.ts';
import { SourceItems } from '../ui/Answer.tsx';
import { Button } from '../ui/basics.tsx';
import { AutoArea } from '../ui/fields.tsx';
import { Icon } from '../ui/Icon.tsx';
import { useWait } from './LiveStatus.tsx';

const MAX_CHARS = 4000;

/** The place to write. Text and proposal belong to the conversation and stay while others are open. */
export function Composer({ id, site }: { id: string; site: AdminSite }) {
  const w = t.value.live;
  const { text, busy, proposal } = draftOf(id);
  const { composer: Above } = extension.value;
  const form = useRef<HTMLFormElement>(null);
  // Opening the keyboard of a phone would hide what the visitor wrote.
  const hasKeyboard = matchMedia('(pointer: fine)').matches;

  const draft = async () => {
    try {
      if (!(await propose(id))) toast(w.draftNone, 'error');
      else if (hasKeyboard) form.current?.querySelector('textarea')?.focus();
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };

  return (
    <form
      ref={form}
      class="composer"
      onSubmit={(e) => {
        e.preventDefault();
        send(id);
      }}
    >
      {proposal && (
        <div class="proposal">
          <p>
            <Icon name="prep" size={15} />
            <span>
              {proposal.replaced === undefined
                ? w.draftNearest
                : proposal.sources.length
                  ? w.draftCheck
                  : w.draftNoSource}
            </span>
            <button type="button" class="link" onClick={() => undoProposal(id)}>
              {proposal.replaced === undefined ? t.value.common.close : w.draftUndo}
            </button>
          </p>
          {proposal.sources.length > 0 && (
            <div class="sources">
              <SourceItems sources={proposal.sources} />
            </div>
          )}
        </div>
      )}
      {Above && <Above site={site} items={talks.value.get(id)?.items ?? []} />}
      <div class="composer-box">
        <AutoArea
          value={text}
          onInput={(value) => type(id, value)}
          focus={hasKeyboard}
          rows={2}
          maxLength={MAX_CHARS}
          placeholder={w.write}
          aria-label={w.write}
          enterkeyhint="send"
          onKeyDown={(e) => {
            // Enter also confirms a word in Chinese input. Safari reports that only by the key code.
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            send(id);
          }}
        />
        <div class="composer-bar">
          <Button small tone="ghost" icon="prep" busy={busy} onClick={draft}>
            {busy ? w.drafting : w.draft}
          </Button>
          <span class="composer-hint">{w.sendHint}</span>
          <button type="submit" class="send" aria-label={w.send} title={w.send} disabled={!text.trim()}>
            <Icon name="send" />
          </button>
        </div>
      </div>
    </form>
  );
}

/** Stands in for the composer while this person cannot write. Text that was not sent stays readable. */
function Bar({
  id,
  children,
  action,
}: {
  id: string;
  children: ComponentChildren;
  action?: ComponentChildren;
}) {
  const w = t.value.live;
  const { text } = draftOf(id);
  return (
    <div class="composer">
      <div class="live-bar">
        <p>
          {children}
          {text && <span>{w.kept}</span>}
        </p>
        {action}
      </div>
      {text && <AutoArea value={text} onInput={() => {}} readOnly rows={1} aria-label={w.kept} />}
    </div>
  );
}

function TakeButton({
  id,
  label,
  tone = 'primary',
}: {
  id: string;
  label: string;
  tone?: 'primary' | 'secondary';
}) {
  const { busy, run } = useAction();
  return (
    <Button tone={tone} busy={busy} onClick={() => run(() => take(id))}>
      {label}
    </Button>
  );
}

export function ClaimBar({ id, since }: { id: string; since: number }) {
  const w = t.value.live;
  return (
    <Bar id={id} action={<TakeButton id={id} label={w.take} />}>
      <Waited since={since} />
    </Bar>
  );
}

/** On its own, so that only this line changes every second. */
const Waited = ({ since }: { since: number }) => <>{t.value.live.waitingNote(useWait(since))}</>;

export function OtherBar({ id, name, takenOver }: { id: string; name: string; takenOver: boolean }) {
  const w = t.value.live;
  // The server lets nobody else take a conversation from a colleague.
  const mayTake = me.value?.user?.role === 'owner';
  return (
    <Bar id={id} action={mayTake && <TakeButton id={id} label={w.takeFrom} tone="secondary" />}>
      {takenOver ? w.takenOver(name) : w.otherNote(name)}
    </Bar>
  );
}

export function EndedBar({
  id,
  how,
  open,
}: {
  id: string;
  how: 'released' | 'left' | 'assistant';
  /** The visitor is probably still there and can be taken over. */
  open: boolean;
}) {
  const w = t.value.live;
  const note = { released: w.releasedNote, left: w.leftNote, assistant: w.assistantNote }[how];
  return (
    <Bar id={id} action={open && <TakeButton id={id} label={how === 'assistant' ? w.take : w.again} />}>
      {how === 'assistant' && !open ? w.overNote : note}
    </Bar>
  );
}
