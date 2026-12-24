import type { Site } from './contracts.ts';

/** The day as the models are told it: "Wednesday, 2026-12-23 (America/New_York)". */
export function todayOf(site: Site, now = new Date()): string {
  const { timeZone } = site.settings.behavior;
  const format = new Intl.DateTimeFormat('en-US', {
    // Without one it is that of the server process.
    timeZone: timeZone || undefined,
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const part = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]));
  const zone = timeZone || format.resolvedOptions().timeZone;
  return `${part.weekday}, ${part.year}-${part.month}-${part.day} (${zone})`;
}
