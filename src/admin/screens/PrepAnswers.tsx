import { useState } from 'preact/hooks';
import type { AdminFaq, AdminSite, Page, PrepItem, PrepStatus } from '../../shared/api.ts';
import { describeError, t } from '../i18n/index.ts';
import { api } from '../lib/api.ts';
import { useDebounced, useLoad } from '../lib/hooks.ts';
import { usePages } from '../lib/pages.ts';
import { sitePath } from '../lib/router.ts';
import { toast } from '../lib/store.ts';
import { AnswerText } from '../ui/Answer.tsx';
import { Button, ErrorNotice, Skeleton } from '../ui/basics.tsx';
import { Quotes } from '../ui/Evidence.tsx';
import { Icon } from '../ui/Icon.tsx';
import { More } from '../ui/More.tsx';

const CHUNK = 100;
const MAX_CHUNKS = 20;

async function everything(load: (offset: number) => Promise<Page<PrepItem>>): Promise<PrepItem[]> {
  const items: PrepItem[] = [];
  for (let i = 0; i < MAX_CHUNKS; i += 1) {
    const page = await load(items.length);
    items.push(...page.items);
    if (!page.items.length || items.length >= page.total) break;
  }
  return items;
}

/** What visitors will ask, by topic, with the answers they get. */
export function PrepAnswers({
  site,
  status,
  onDecide,
  onChange,
}: {
  site: AdminSite;
  status: PrepStatus;
  /** Opens a question that still waits for the owner. */
  onDecide: (item: PrepItem) => void;
  onChange: () => void;
}) {
  const [wanted, setWanted] = useState(false);
  const { answered, total } = status.coverage;
  // While answers keep coming in, the list waits for a pause.
  const version = useDebounced(`${answered}/${total}`, 2000);
  const loaded = useLoad(
    async (signal) => {
      if (!wanted) return undefined;
      const all = (of: 'answered' | 'open') =>
        everything((offset) => api.prepItems(site.id, { status: of, offset, limit: CHUNK }, signal));
      const [done, open, faqs] = await Promise.all([all('answered'), all('open'), api.faqs(site.id, signal)]);
      return { items: [...open, ...done], faqs: new Map(faqs.map((faq) => [faq.id, faq])) };
    },
    [wanted, wanted && version],
  );
  const p = t.value.prep;

  return (
    <section class="answers">
      <h2>{p.answers}</h2>
      <ErrorNotice error={loaded.error} retry={loaded.reload} />
      <div class="topics">
        {status.topics.map((topic) => (
          <details key={topic.topic} class="topic" onToggle={(e) => e.currentTarget.open && setWanted(true)}>
            <summary>
              <Icon name="right" size={14} />
              <span class="topic-name">{topic.topic || p.otherTopic}</span>
              <span class="topic-count">
                {topic.answered} / {topic.total}
              </span>
              <Icon name="check" size={15} class={topic.answered < topic.total ? 'is-hidden' : 'is-ok'} />
            </summary>
            {loaded.data ? (
              <ul class="qas">
                {loaded.data.items
                  .filter((item) => item.topic === topic.topic)
                  .map((item) => (
                    <Qa
                      key={item.id}
                      site={site}
                      item={item}
                      faq={loaded.data!.faqs.get(item.faqId ?? '')}
                      onDecide={() => onDecide(item)}
                    />
                  ))}
              </ul>
            ) : (
              !loaded.error && <Skeleton rows={2} />
            )}
          </details>
        ))}
        <Skipped site={site} total={total} onChange={onChange} />
      </div>
    </section>
  );
}

function Qa({
  site,
  item,
  faq,
  onDecide,
}: {
  site: AdminSite;
  item: PrepItem;
  /** What visitors get. The owner may have changed it since. */
  faq: AdminFaq | undefined;
  onDecide: () => void;
}) {
  const p = t.value.prep;
  if (item.status !== 'answered') {
    return (
      <li class="qa qa-open">
        <h3>{item.question}</h3>
        <button type="button" class="link" onClick={onDecide}>
          {p.openHere}
        </button>
      </li>
    );
  }
  return (
    <li class="qa">
      <h3>{faq?.question ?? item.question}</h3>
      {faq && (
        <a class="out qa-edit" href={sitePath(site.id, 'knowledge', 'faq', faq.id)}>
          {p.editAnswer}
          <span class="sr">: {faq.question}</span>
        </a>
      )}
      <AnswerText text={faq?.answer ?? item.options[0]?.answer ?? ''} site={site} />
      <Quotes site={site} evidence={faq?.evidence ?? item.options[0]?.evidence ?? []} />
    </li>
  );
}

/** Questions the owner does not want answered, with a way back. Shown only when there are any. */
function Skipped({ site, total, onChange }: { site: AdminSite; total: number; onChange: () => void }) {
  const list = usePages(
    (offset, limit, signal) => api.prepItems(site.id, { status: 'ignored', offset, limit }, signal),
    // The total counts everything that is not ignored, so it moves whenever one is.
    [total],
  );
  const p = t.value.prep;
  if (!list.items?.length) return null;
  const restore = async (item: PrepItem) => {
    try {
      await api.ignorePrep(item.id, false);
      list.drop((other) => other.id === item.id);
      toast(p.restored);
      onChange();
    } catch (error) {
      toast(describeError(error), 'error');
    }
  };
  return (
    <details class="topic topic-skipped">
      <summary>
        <Icon name="right" size={14} />
        <span class="topic-name">{p.ignoredTitle}</span>
        <span class="topic-count">{list.total}</span>
        <Icon name="check" size={15} class="is-hidden" />
      </summary>
      <ul class="qas">
        {list.items.map((item) => (
          <li key={item.id} class="qa qa-open">
            <h3>{item.question}</h3>
            <Button small tone="ghost" onClick={() => restore(item)}>
              {p.restore}
            </Button>
          </li>
        ))}
      </ul>
      <More list={list} />
    </details>
  );
}
