import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AdminDocumentDetail, AdminSite } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { formatNumber } from '../lib/format.ts';
import { paint, rangesOf, stackNotes } from '../lib/passages.ts';
import { partsOf, withTables } from '../lib/reading.ts';
import { sitePath } from '../lib/router.ts';
import { lang } from '../lib/store.ts';
import { AnswerText } from '../ui/Answer.tsx';
import { Icon } from '../ui/Icon.tsx';

const GAP = 8;

/** The text on the left as visitors' answers use it, and next to each marked passage the questions it answers. */
export function DocumentReader({ site, doc }: { site: AdminSite; doc: AdminDocumentDetail }) {
  const [active, setActive] = useState<string | null>(null);
  const text = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLOListElement>(null);
  /** Per question where its passages are, filled once the text is on screen. */
  const [found, setFound] = useState<Map<string, Range[]>>(new Map());
  const r = t.value.shell.reader;
  const n = (value: number) => formatNumber(value, lang.value);
  const { parts, cut } = useMemo(() => partsOf(withTables(doc.content)), [doc.content]);

  useLayoutEffect(() => {
    const ranges = rangesOf(
      text.current!,
      doc.answered.flatMap(({ quotes }) => quotes),
    );
    let i = 0;
    const byQuestion = new Map(
      doc.answered.map(({ faqId, quotes }) => {
        const own = ranges.slice(i, i + quotes.length).flat();
        i += quotes.length;
        return [faqId, own] as const;
      }),
    );
    setFound(byQuestion);
    paint('popbell-evidence', [...byQuestion.values()].flat());
    return () => paint('popbell-evidence', []);
  }, [doc.content, doc.answered]);

  const ordered = useMemo(() => {
    const topOf = ({ faqId }: { faqId: string }) =>
      found.get(faqId)?.[0]?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
    return [...doc.answered]
      .map((entry) => ({ entry, top: topOf(entry) }))
      .sort((a, b) => a.top - b.top || b.entry.hits - a.entry.hits)
      .map(({ entry }) => entry);
  }, [found, doc.answered]);

  // On wide screens every note stands beside its passage.
  useLayoutEffect(() => {
    const list = notes.current;
    if (!list || !ordered.length) return;
    const place = () => {
      const items = [...list.children] as HTMLElement[];
      const beside = getComputedStyle(list).position === 'relative';
      list.style.minHeight = '';
      if (!beside) {
        for (const item of items) item.style.removeProperty('transform');
        return;
      }
      const origin = list.getBoundingClientRect().top;
      const wanted = ordered.map(({ faqId }) => {
        const range = found.get(faqId)?.[0];
        return range ? range.getBoundingClientRect().top - origin - 6 : 0;
      });
      const heights = items.map((item) => item.offsetHeight);
      const tops = stackNotes(wanted, heights, GAP);
      items.forEach((item, i) => {
        item.style.transform = `translateY(${tops[i]}px)`;
      });
      list.style.minHeight = `${tops.at(-1)! + heights.at(-1)!}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(text.current!);
    return () => observer.disconnect();
  }, [ordered, found]);

  useEffect(() => {
    paint('popbell-active', active ? (found.get(active) ?? []) : []);
    return () => paint('popbell-active', []);
  }, [active, found]);

  /** A click on a marked passage points at its question. */
  const pointed = (e: MouseEvent) => {
    const hit = ordered.find(({ faqId }) =>
      found
        .get(faqId)
        ?.some((range) =>
          [...range.getClientRects()].some(
            (box) =>
              e.clientX >= box.left &&
              e.clientX <= box.right &&
              e.clientY >= box.top &&
              e.clientY <= box.bottom,
          ),
        ),
    );
    setActive(hit?.faqId ?? null);
  };
  const show = (faqId: string) => {
    setActive(faqId);
    const box = found.get(faqId)?.[0]?.getBoundingClientRect();
    if (box && (box.top < 60 || box.bottom > innerHeight - 40)) {
      scrollBy({ top: box.top - innerHeight / 3, behavior: 'smooth' });
    }
  };

  return (
    <div class="reader">
      <div class="reader-text">
        <div ref={text} onPointerMove={pointed} onPointerLeave={() => setActive(null)}>
          {parts.map((part, i) => (
            <AnswerText key={i} text={part} site={site} />
          ))}
        </div>
        {cut && <p class="hint">{r.cut}</p>}
      </div>
      <aside class="reader-side">
        <h2>
          {r.title}
          {doc.answered.length > 0 && <span class="muted">{n(doc.answered.length)}</span>}
        </h2>
        {doc.answered.length ? (
          <ol ref={notes} class="notes">
            {ordered.map(({ faqId, question, origin, hits }) => (
              <li key={faqId} class={active === faqId ? 'note is-active' : 'note'}>
                <button
                  type="button"
                  onPointerEnter={() => setActive(faqId)}
                  onPointerLeave={() => setActive(null)}
                  onClick={() => show(faqId)}
                >
                  <strong>{question}</strong>
                  <small>
                    {origin === 'ai' ? r.byAi : r.byPerson}
                    {hits > 0 && ` · ${r.hits(n(hits))}`}
                    {!found.get(faqId)?.length && ` · ${r.notFound}`}
                  </small>
                </button>
                <a class="icon-btn" href={sitePath(site.id, 'knowledge', 'faq', faqId)} title={r.open}>
                  <Icon name="right" size={15} />
                  <span class="sr">{r.open}</span>
                </a>
              </li>
            ))}
          </ol>
        ) : (
          <p class="hint">{r.none}</p>
        )}
      </aside>
    </div>
  );
}
