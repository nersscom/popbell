import { useState } from 'preact/hooks';
import type { AdminSite, PrepMap } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { formatNumber } from '../lib/format.ts';
import { heat } from '../lib/heat.ts';
import { navigate, sitePath } from '../lib/router.ts';
import { lang } from '../lib/store.ts';

type Question = PrepMap['topics'][number]['questions'][number];

/** The knowledge base at a glance: every question one square, by topic. */
export function KnowledgeMap({
  site,
  map,
  aside,
}: {
  site: AdminSite;
  map: PrepMap;
  /** Narrow and without a frame, beside something else. */
  aside?: boolean;
}) {
  const [shown, setShown] = useState<{ question: Question; topic: string } | null>(null);
  const m = t.value.shell.map;
  const n = (value: number) => formatNumber(value, lang.value);
  const all = map.topics.flatMap((topic) => topic.questions);
  if (!all.length) return null;
  const most = Math.max(...all.map((q) => q.hits));
  const hrefOf = (q: Question) =>
    q.answered && q.faqId ? sitePath(site.id, 'knowledge', 'faq', q.faqId) : sitePath(site.id, 'prep', q.id);
  const stateOf = (q: Question) => (q.answered ? (q.hits ? m.asked(n(q.hits)) : m.unasked) : m.waiting);
  return (
    <section class={`map ${aside ? 'map-aside' : 'panel'} ${aside || all.length > 240 ? 'is-dense' : ''}`}>
      <header class="panel-head">
        <h2>{m.title}</h2>
        <p class="map-now" aria-hidden="true">
          {shown ? (
            <>
              <strong>{shown.question.question}</strong> {stateOf(shown.question)}
            </>
          ) : (
            m.body
          )}
        </p>
        <div class="legend">
          <span>
            {m.never}
            <span class="map-ramp">
              {[0, 1, 2, 3].map((step) => (
                <i key={step} class={`cell heat-${step}`} />
              ))}
            </span>
            {m.often}
          </span>
          <span>
            <i class="cell cell-open" />
            {m.open}
          </span>
        </div>
      </header>
      <div class="map-topics" onPointerLeave={() => setShown(null)}>
        {map.topics.map(({ topic, questions }) => (
          <div key={topic} class="map-topic">
            <h3>
              {topic || m.other}
              <small>
                {n(questions.filter((q) => q.answered).length)} / {n(questions.length)}
              </small>
            </h3>
            <div class="map-cells">
              {questions.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  class={q.answered ? `cell heat-${heat(q.hits, most)}` : 'cell cell-open'}
                  aria-label={`${q.question} ${stateOf(q)}`}
                  onPointerEnter={() => setShown({ question: q, topic })}
                  onFocus={() => setShown({ question: q, topic })}
                  onClick={() => navigate(hrefOf(q))}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
