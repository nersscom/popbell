import { useEffect, useRef, useState } from 'preact/hooks';
import type { DailyStat } from '../../shared/api.ts';
import { t } from '../i18n/index.ts';
import { columnPath, labelled, ticks } from '../lib/chart.ts';
import { formatDay, formatNumber } from '../lib/format.ts';
import { lang } from '../lib/store.ts';
import { Button } from '../ui/basics.tsx';

const HEIGHT = 208;
const TOP = 8;
const BOTTOM = 24;
const GAP = 2;

const unanswered = (d: DailyStat) => Math.max(0, d.questions - d.answered);

function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, width];
}

export function DailyChart({ days }: { days: DailyStat[] }) {
  const [table, setTable] = useState(false);
  const o = t.value.overview;
  const empty = days.every((d) => d.questions === 0);
  return (
    <section class="panel">
      <header class="panel-head">
        <h2>{o.chart}</h2>
        <div class="legend">
          <span>
            <i class="key key-1" />
            {o.chartAnswered}
          </span>
          <span>
            <i class="key key-2" />
            {o.chartUnanswered}
          </span>
        </div>
        <Button small tone="ghost" onClick={() => setTable(!table)}>
          {table ? o.chartGraph : o.chartTable}
        </Button>
      </header>
      {table ? (
        <DayTable days={days} />
      ) : empty ? (
        <p class="chart-empty">{o.chartEmpty}</p>
      ) : (
        <Columns days={days} />
      )}
    </section>
  );
}

function Columns({ days }: { days: DailyStat[] }) {
  const [box, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const o = t.value.overview;

  const scale = ticks(Math.max(...days.map((d) => d.questions)));
  const top = scale.at(-1)!;
  const left = 12 + String(formatNumber(top, lang.value)).length * 7;
  const plot = Math.max(0, width - left);
  const band = plot / days.length;
  const bar = Math.min(24, Math.max(2, band - Math.max(GAP, band * 0.3)));
  const base = HEIGHT - BOTTOM;
  const y = (value: number) => base - (value / top) * (base - TOP);
  // The newest label moves to the left, away from the edge, so the one before it needs more room than its own width.
  const labels = labelled(days.length, Math.floor(plot / 96));

  const pick = (clientX: number) => {
    const x = clientX - svg.current!.getBoundingClientRect().left - left;
    setActive(Math.min(days.length - 1, Math.max(0, Math.floor(x / band))));
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setActive((i) => Math.min(days.length - 1, Math.max(0, (i ?? days.length - 1) + step)));
  };
  const day = active === null ? null : days[active]!;
  const center = active === null ? 0 : left + band * (active + 0.5);

  return (
    <div class="chart" ref={box}>
      {width > 0 && (
        <svg
          ref={svg}
          width={width}
          height={HEIGHT}
          role="img"
          aria-label={o.chart}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: arrow keys read out one day at a time
          tabIndex={0}
          onPointerMove={(e) => pick(e.clientX)}
          onPointerDown={(e) => pick(e.clientX)}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((i) => i ?? days.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          {scale.map((value) => (
            <g key={value}>
              <line
                class={value ? 'grid' : 'axis'}
                x1={left}
                x2={width}
                y1={y(value) + 0.5}
                y2={y(value) + 0.5}
              />
              <text class="tick" x={left - 8} y={y(value) + 4} text-anchor="end">
                {formatNumber(value, lang.value)}
              </text>
            </g>
          ))}
          {active !== null && (
            <rect class="band" x={left + band * active} y={TOP} width={band} height={base - TOP} />
          )}
          {days.map((d, i) => {
            const x = left + band * i + (band - bar) / 2;
            const missing = unanswered(d);
            const low = base - y(d.answered);
            const high = base - y(missing);
            return (
              <g key={d.day}>
                {d.answered > 0 && (
                  <path class="mark-1" d={columnPath(x, base - low, bar, low, missing === 0)} />
                )}
                {missing > 0 && (
                  <path
                    class="mark-2"
                    d={columnPath(
                      x,
                      base - low - high,
                      bar,
                      Math.max(1, high - (d.answered > 0 ? GAP : 0)),
                      true,
                    )}
                  />
                )}
                {labels.has(i) && (
                  <text
                    class="tick"
                    x={Math.min(left + band * (i + 0.5), width - 32)}
                    y={HEIGHT - 6}
                    text-anchor="middle"
                  >
                    {formatDay(d.day, lang.value)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      <div class="sr" aria-live="polite">
        {day &&
          `${formatDay(day.day, lang.value)}: ${o.chartAnswered} ${day.answered}, ${o.chartUnanswered} ${unanswered(day)}`}
      </div>
      {day && (
        <div
          class={center > width / 2 ? 'tip tip-left' : 'tip'}
          style={{ transform: `translateX(${Math.round(center)}px)` }}
          aria-hidden="true"
        >
          <div>
            <p>{formatDay(day.day, lang.value)}</p>
            <dl>
              <dt>
                <i class="key key-1" />
                {o.chartAnswered}
              </dt>
              <dd>{formatNumber(day.answered, lang.value)}</dd>
              <dt>
                <i class="key key-2" />
                {o.chartUnanswered}
              </dt>
              <dd>{formatNumber(unanswered(day), lang.value)}</dd>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

function DayTable({ days }: { days: DailyStat[] }) {
  const o = t.value.overview;
  const n = (value: number) => formatNumber(value, lang.value);
  return (
    <div class="day-table">
      <table>
        <thead>
          <tr>
            <th>{o.day}</th>
            <th>{o.questions}</th>
            <th>{o.chartAnswered}</th>
            <th>{o.chartUnanswered}</th>
            <th>Token</th>
          </tr>
        </thead>
        <tbody>
          {[...days].reverse().map((d) => (
            <tr key={d.day}>
              <th scope="row">{formatDay(d.day, lang.value)}</th>
              <td>{n(d.questions)}</td>
              <td>{n(d.answered)}</td>
              <td>{n(unanswered(d))}</td>
              <td>{n(d.tokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
