import type { AdminSite } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { useAction, useForm } from '../lib/hooks.ts';
import { confirmDiscard } from '../lib/leave.ts';
import { refreshSites, toast } from '../lib/store.ts';
import { Button, ErrorNotice } from '../ui/basics.tsx';
import { AreaField, TextField } from '../ui/fields.tsx';
import { Dialog } from '../ui/overlays.tsx';

/** Turns a question from a conversation into an FAQ entry without leaving the transcript. */
export function AnswerDialog({
  site,
  question,
  onClose,
}: {
  site: AdminSite;
  question: string;
  onClose: () => void;
}) {
  const form = useForm({ question, answer: '' });
  const { busy, error, run } = useAction();
  const g = t.value.gaps;
  const f = t.value.faq;
  const complete = form.value.question.trim() !== '' && form.value.answer.trim() !== '';
  const close = async () => {
    if (!form.dirty || (await confirmDiscard())) onClose();
  };
  return (
    <Dialog title={g.write} onClose={close}>
      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!complete) return;
          run(async () => {
            await api.createFaq(site.id, {
              question: form.value.question.trim(),
              answer: form.value.answer.trim(),
            });
            toast(g.savedAs);
            refreshSites().catch(() => {});
            onClose();
          });
        }}
      >
        <TextField
          label={f.question}
          value={form.value.question}
          onInput={(value) => form.patch({ question: value })}
        />
        <AreaField
          label={f.answer}
          hint={f.answerHint}
          rows={5}
          focus
          value={form.value.answer}
          onInput={(value) => form.patch({ answer: value })}
        />
        <ErrorNotice error={error} />
        <div class="dialog-actions">
          <Button onClick={close}>{t.value.common.cancel}</Button>
          <Button type="submit" tone="primary" busy={busy} disabled={!complete}>
            {g.save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
