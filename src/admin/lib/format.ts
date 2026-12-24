import type { Lang } from '../../shared/api.ts';

const locale = (lang: Lang) => (lang === 'zh' ? 'zh-CN' : 'en-US');

export function formatNumber(n: number, lang: Lang): string {
  if (n < 10_000) return n.toLocaleString(locale(lang));
  return new Intl.NumberFormat(locale(lang), { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export function formatPercent(rate: number | null): string {
  if (rate === null) return '–';
  const percent = rate * 100;
  return `${percent > 99 && percent < 100 ? percent.toFixed(1) : Math.round(percent)}%`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '–';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function formatRelative(at: number, lang: Lang, now = Date.now()): string {
  // Everything shown this way has happened. The clock of this computer may be behind that of the server.
  const seconds = Math.min(0, Math.round((at - now) / 1000));
  const relative = new Intl.RelativeTimeFormat(locale(lang), { numeric: 'auto', style: 'short' });
  const abs = Math.abs(seconds);
  if (abs < 60) return lang === 'zh' ? '刚刚' : 'just now';
  // Chinese output has no space after the digits; the rest of the interface has one.
  const format = (n: number, unit: 'minute' | 'hour' | 'day') =>
    relative.format(Math.trunc(n), unit).replace(/(\d)(?=\p{Script=Han})/u, '$1 ');
  if (abs < 3600) return format(seconds / 60, 'minute');
  if (abs < 86_400) return format(seconds / 3600, 'hour');
  if (abs < 7 * 86_400) return format(seconds / 86_400, 'day');
  return formatDate(at, lang, now);
}

export function formatDate(at: number, lang: Lang, now = Date.now()): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(locale(lang), {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
  });
}

export function formatDateTime(at: number, lang: Lang): string {
  return new Date(at).toLocaleString(locale(lang), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The time alone for today, with the date for other days. */
export function formatMoment(at: number, lang: Lang, now = Date.now()): string {
  if (new Date(at).toDateString() !== new Date(now).toDateString()) return formatDateTime(at, lang);
  return new Date(at).toLocaleTimeString(locale(lang), { hour: '2-digit', minute: '2-digit' });
}

/** "2026-12-01" is a UTC day: showing it in local time would shift it. */
export function formatDay(day: string, lang: Lang): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(locale(lang), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Path and query, for lists where every row is on the same site. */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return decodeURI(u.pathname + u.search);
  } catch {
    return url;
  }
}
