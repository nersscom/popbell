import './browser.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { formatRelative } from '../../../src/admin/lib/format.ts';
import { browserZone, timeZones } from '../../../src/admin/lib/time-zones.ts';

afterEach(() => vi.restoreAllMocks());

const inZone = (timeZone: string | undefined) =>
  vi
    .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

it('offers the time zones of the browser and the one that is set', () => {
  expect(timeZones('')).toContain('America/New_York');
  expect(timeZones('').filter((zone) => zone === 'UTC')).toHaveLength(1);
  expect(timeZones('')).not.toContain('');
  expect(timeZones('Europe/Berlin')).toEqual(timeZones(''));
  // Another browser may have used the newer name of the same place.
  expect(timeZones('Asia/Kolkata')).toContain('Asia/Kolkata');
});

it('gives a new website the time zone of the browser, unless the browser does not know it', () => {
  inZone('Asia/Shanghai');
  expect(browserZone()).toBe('Asia/Shanghai');
  inZone('UTC');
  expect(browserZone()).toBe('UTC');
  for (const unknown of ['Etc/Unknown', undefined]) {
    inZone(unknown);
    // The server refuses a name that it does not know, and with it the new website.
    expect(browserZone()).toBe('');
  }
});

it('never says that something will happen in a minute because this clock is behind that of the server', () => {
  const now = Date.UTC(2026, 11, 23, 9);
  expect(formatRelative(now + 90_000, 'en', now)).toBe('just now');
  expect(formatRelative(now - 90_000, 'en', now)).toBe('1 min. ago');
});

it('tells when the weekly summary comes, with a space before the digits in Chinese', async () => {
  const { summaryTime } = await import('../../../src/admin/screens/Settings.tsx');
  expect(summaryTime('zh')).toMatch(/^星期[一日] \d\d:\d\d$/);
});
