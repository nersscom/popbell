import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { limitKey } from '../../../src/server/security/address.ts';
import { createGuard } from '../../../src/server/security/guard.ts';
import { SlidingWindow } from '../../../src/server/security/limiter.ts';
import { ProofOfWork } from '../../../src/server/security/pow.ts';
import { createUsage } from '../../../src/server/usage.ts';
import type { DeepPartial, SiteSettings } from '../../../src/shared/api.ts';
import { httpError, solve, testConfig, testServices } from './helpers.ts';

const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-05-01T10:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(limits: DeepPartial<SiteSettings['limits']> = {}) {
  const s = testServices();
  const site = s.sites.create({ name: 'A', baseUrl: 'https://a.com', settings: { limits } });
  const other = s.sites.create({ name: 'B', baseUrl: 'https://b.com', settings: { limits } });
  let n = 0;
  const session = () => ({ id: `ses_${n++}`, siteId: site.id });
  return { ...s, site, other, session, ip: s.guard.hashIp('9.9.9.9') };
}

describe('visitor tokens', () => {
  it('survive a restart with the same secret, and nothing else', () => {
    const { guard, usage, site, other } = setup();
    const token = guard.issueToken({ id: 'ses_x', siteId: site.id });
    const restarted = createGuard({ config: testConfig(), usage });
    expect(restarted.verifyToken(token, site.id)).toEqual({ id: 'ses_x', siteId: site.id });
    expect(restarted.verifyToken(token)).toEqual({ id: 'ses_x', siteId: site.id });
    expect(restarted.verifyToken(token, other.id)).toBeNull();
    const elsewhere = createGuard({ config: testConfig({ secret: new Uint8Array(32).fill(8) }), usage });
    expect(elsewhere.verifyToken(token)).toBeNull();
  });

  it('reject every kind of tampering', () => {
    const { guard, site, other } = setup();
    const token = guard.issueToken({ id: 'ses_x', siteId: site.id });
    const [id, siteId, expiry, signature] = token.split('.') as [string, string, string, string];
    const forged = [
      ['ses_y', siteId, expiry, signature],
      [id, other.id, expiry, signature],
      [id, siteId, 'zzzzzzzzzz', signature],
      [id, siteId, expiry, ''],
      [id, siteId, expiry],
      [id, siteId, expiry, `${signature}x`],
      [id, siteId, expiry, signature, 'x'],
    ].map((parts) => parts.join('.'));
    for (const value of [...forged, '', '.', '....', 'x'.repeat(100_000)]) {
      expect(guard.verifyToken(value)).toBeNull();
    }
    for (const value of [undefined, null, 5, {}, [token]]) {
      expect(guard.verifyToken(value as unknown as string)).toBeNull();
    }
  });

  it('expire after 30 days', () => {
    const { guard, site } = setup();
    const token = guard.issueToken({ id: 'ses_x', siteId: site.id });
    vi.setSystemTime(Date.now() + 29 * 24 * 60 * MINUTE);
    expect(guard.verifyToken(token)).not.toBeNull();
    vi.setSystemTime(Date.now() + 24 * 60 * MINUTE);
    expect(guard.verifyToken(token)).toBeNull();
  });
});

describe('hashIp', () => {
  it('is stable within a day and unlinkable across days', () => {
    const { guard } = setup();
    const today = guard.hashIp('9.9.9.9');
    expect(guard.hashIp('9.9.9.9')).toBe(today);
    expect(guard.hashIp('9.9.9.8')).not.toBe(today);
    expect(today).not.toContain('9.9.9');
    vi.advanceTimersByTime(24 * 60 * MINUTE);
    expect(guard.hashIp('9.9.9.9')).not.toBe(today);
  });
});

describe('proof of work', () => {
  it('accepts a solution once', () => {
    const { guard, site, ip } = setup();
    const solution = solve(guard.challenge(site, ip)!);
    guard.requirePow(site, ip, solution);
    const again = httpError(() => guard.requirePow(site, ip, solution));
    expect(again.code).toBe('challenge_required');
    // The refusal brings a new challenge that works.
    guard.requirePow(site, ip, solve(again.extra.challenge!));
  });

  it('is bound to the site, the address and two minutes', () => {
    const { guard, site, other, ip } = setup();
    const solution = solve(guard.challenge(site, ip)!);
    expect(httpError(() => guard.requirePow(other, ip, solution)).code).toBe('challenge_required');
    const stranger = guard.hashIp('8.8.8.8');
    expect(httpError(() => guard.requirePow(site, stranger, solution)).code).toBe('challenge_required');
    vi.advanceTimersByTime(2 * MINUTE + 1);
    expect(httpError(() => guard.requirePow(site, ip, solution)).code).toBe('challenge_required');
  });

  it('rejects wrong, forged and malformed solutions', () => {
    const { guard, site, ip } = setup();
    const challenge = guard.challenge(site, ip)!;
    const { c, n } = solve(challenge);
    const easier = c.replace(/^\d+/, '0');
    const later = c.replace(/^(\d+)\.\w+/, '$1.zzzzzzzzzz');
    const bad: unknown[] = [
      undefined,
      null,
      {},
      { c, n: n - 1 },
      { c, n: n + 0.5 },
      { c, n: -1 },
      { c, n: String(n) },
      { c, n: Number.NaN },
      { c: easier, n: 0 },
      { c: later, n },
      { c: `${c}.x`, n },
      { c: '0', n: 0 },
      { c: 'x'.repeat(1_000_000), n: 0 },
    ];
    for (const solution of bad) {
      const err = httpError(() => guard.requirePow(site, ip, solution as { c: string; n: number }));
      expect(err.code).toBe('challenge_required');
    }
    // None of that used up the real one.
    guard.requirePow(site, ip, { c, n });
  });

  it('does not accept a challenge from before a restart, because it may have been used', () => {
    const { guard, usage, site, ip } = setup();
    const solution = solve(guard.challenge(site, ip)!);
    const restarted = createGuard({ config: testConfig(), usage });
    expect(httpError(() => restarted.requirePow(site, ip, solution)).code).toBe('challenge_required');
  });

  it('is cheap for a normal visitor and grows with the rate of new sessions, up to a limit', () => {
    const { guard, site, ip } = setup();
    const bits = [];
    for (let i = 0; i < 12; i++) {
      bits.push(guard.challenge(site, ip)!.bits);
      guard.admit('session', site, ip);
    }
    expect(bits[0]).toBe(14);
    expect(bits.at(-1)).toBeGreaterThan(15);
    expect([...bits].sort((a, b) => a - b)).toEqual(bits);
    // Another visitor is not affected by one busy address.
    expect(guard.challenge(site, guard.hashIp('8.8.8.8'))!.bits).toBe(14);
    for (let i = 0; i < 5000; i++) guard.admit('session', site, `ip${i}`);
    expect(guard.challenge(site, ip)!.bits).toBe(20);
  });

  it('can be switched off', () => {
    const { guard, site, ip } = setup({ pow: 'off' });
    expect(guard.challenge(site, ip)).toBeNull();
    guard.requirePow(site, ip, undefined);
  });

  it('remembers a bounded number of used challenges', () => {
    const pow = new ProofOfWork(1000);
    const last = pow.issue('s', 'ip', 0).c;
    for (let i = 0; i < 5000; i++) pow.redeem('s', 'ip', { c: pow.issue('s', 'ip', 0).c, n: 0 });
    expect(pow.usedCount).toBeLessThanOrEqual(1000);
    expect(pow.redeem('s', 'ip', { c: last, n: 0 })).toBe(true);
    expect(pow.redeem('s', 'ip', { c: last, n: 0 })).toBe(false);
  });
});

describe('question limits', () => {
  it('limits a session, then lets it continue when the time in retryAfter has passed', () => {
    const { guard, usage, site, session, ip } = setup({ perSessionPerMinute: 3, pow: 'off' });
    const s = session();
    for (let i = 0; i < 3; i++) guard.admitQuestion(site, s, ip);
    const err = httpError(() => guard.admitQuestion(site, s, ip));
    expect(err).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(usage.today(site.id).questions).toBe(3);
    vi.advanceTimersByTime((err.extra.retryAfter! - 1) * 1000);
    expect(httpError(() => guard.admitQuestion(site, s, ip)).code).toBe('rate_limited');
    vi.advanceTimersByTime(1000);
    guard.admitQuestion(site, s, ip);
  });

  it('limits an address that opens many sessions, per minute and per day', () => {
    const { guard, site, session, ip } = setup({ perIpPerMinute: 5, perIpPerDay: 12, pow: 'off' });
    for (let i = 0; i < 5; i++) guard.admitQuestion(site, session(), ip);
    expect(httpError(() => guard.admitQuestion(site, session(), ip)).code).toBe('rate_limited');
    guard.admitQuestion(site, session(), guard.hashIp('8.8.8.8'));
    vi.advanceTimersByTime(2 * MINUTE);
    for (let i = 0; i < 5; i++) guard.admitQuestion(site, session(), ip);
    vi.advanceTimersByTime(2 * MINUTE);
    for (let i = 0; i < 2; i++) guard.admitQuestion(site, session(), ip);
    expect(httpError(() => guard.admitQuestion(site, session(), ip)).message).toMatch(/daily/i);
  });

  it('lets an address that has used up its day wait until midnight UTC and no longer', () => {
    const { guard, site, session } = setup({ perIpPerMinute: 60, perIpPerDay: 3, pow: 'off' });
    vi.setSystemTime(Date.parse('2026-12-23T23:59:00Z'));
    const ask = () => guard.admitQuestion(site, session(), guard.hashIp('9.9.9.9'));
    for (let i = 0; i < 3; i++) ask();
    const { retryAfter } = httpError(ask).extra;
    expect(retryAfter).toBe(60);
    vi.advanceTimersByTime(retryAfter! * 1000);
    ask();
  });

  it('counts one IPv6 customer with many /64 networks together, but leaves room for a mobile network', () => {
    const { guard, site, session } = setup({ perIpPerMinute: 10, perIpPerDay: 40, pow: 'off' });
    const from = (customer: string, i: number) =>
      guard.hashIp(limitKey(`2a01:4f8:${customer}:${i.toString(16)}::1`)!);
    let admitted = 0;
    const ask = (customer: string, i: number) => {
      try {
        guard.admitQuestion(site, session(), from(customer, i));
        admitted++;
      } catch {}
    };
    for (let i = 0; i < 256; i++) ask('1', i);
    expect(admitted).toBe(50);
    for (let minute = 0; minute < 30; minute++) {
      vi.advanceTimersByTime(2 * MINUTE);
      for (let i = 0; i < 256; i++) ask('1', i);
    }
    expect(admitted).toBe(200);
    // The neighbour and IPv4 visitors notice nothing.
    guard.admitQuestion(site, session(), from('2', 0));
    guard.admitQuestion(site, session(), guard.hashIp('9.9.9.9'));
  });

  it('also limits new sessions and raises the difficulty for a whole /48', () => {
    const { guard, site } = setup();
    let admitted = 0;
    for (let i = 0; i < 256; i++) {
      try {
        guard.admit('session', site, guard.hashIp(limitKey(`2a01:4f8:1:${i.toString(16)}::1`)!));
        admitted++;
      } catch {}
    }
    expect(admitted).toBe(60);
    expect(guard.challenge(site, guard.hashIp(limitKey('2a01:4f8:1:ffff::1')!))!.bits).toBeGreaterThan(16);
    expect(guard.challenge(site, guard.hashIp(limitKey('2a01:4f8:2:1::1')!))!.bits).toBeLessThanOrEqual(15);
  });

  it('asks a busy /48 for proof of work', () => {
    const { guard, site, session } = setup({ perIpPerMinute: 4 });
    const from = (i: number) => guard.hashIp(limitKey(`2a01:4f8:1:${i.toString(16)}::1`)!);
    for (let i = 0; i < 10; i++) guard.admitQuestion(site, session(), from(i));
    expect(httpError(() => guard.admitQuestion(site, session(), from(11))).code).toBe('challenge_required');
  });

  it('keeps answering past perSiteDailyQuestions, but without the LLM, until the next day', () => {
    const { db, guard, usage, site, session } = setup({ perSiteDailyQuestions: 2, pow: 'off' });
    const settle = [];
    for (let i = 0; i < 2; i++) {
      guard.admitQuestion(site, session(), `ip${i}`);
      settle.push(guard.reserveTokens(site, 10));
    }
    expect(settle.every(Boolean)).toBe(true);
    // The count survives a restart.
    const restarted = createGuard({ config: testConfig(), usage: createUsage(db) });
    restarted.admitQuestion(site, session(), 'ip3');
    expect(restarted.reserveTokens(site, 10)).toBeNull();
    expect(usage.today(site.id).questions).toBe(3);
    vi.advanceTimersByTime(14 * 60 * MINUTE);
    restarted.admitQuestion(site, session(), 'ip3');
    expect(restarted.reserveTokens(site, 10)).not.toBeNull();
  });

  it('refuses questions at ten times perSiteDailyQuestions, against filling the disk', () => {
    const { db, guard, usage, site, session } = setup({ perSiteDailyQuestions: 200, pow: 'off' });
    usage.add(site.id, { questions: 1999 });
    guard.admitQuestion(site, session(), 'ip1');
    const err = httpError(() => guard.admitQuestion(site, session(), 'ip2'));
    expect(err).toMatchObject({ code: 'rate_limited', extra: { retryAfter: 14 * 3600 } });
    const row = db.prepare('SELECT questions, blocked FROM usage_daily WHERE site_id = ?').get(site.id);
    expect(row).toEqual({ questions: 2000, blocked: 1 });
  });

  it('asks an address that looks automated for proof of work', () => {
    const { guard, usage, site, session, ip } = setup({ perIpPerMinute: 10 });
    for (let i = 0; i < 5; i++) guard.admitQuestion(site, session(), ip);
    const err = httpError(() => guard.admitQuestion(site, session(), ip));
    expect(err.code).toBe('challenge_required');
    expect(usage.today(site.id).questions).toBe(5);
    guard.admitQuestion(site, session(), ip, solve(err.extra.challenge!));
    expect(usage.today(site.id).questions).toBe(6);
  });

  it('asks everyone for proof of work while the whole site is flooded', () => {
    const { guard, site, session } = setup({ perSiteDailyQuestions: 2400 });
    for (let i = 0; i < 20; i++) guard.admitQuestion(site, session(), `ip${i}`);
    expect(httpError(() => guard.admitQuestion(site, session(), 'new')).code).toBe('challenge_required');
  });

  it('asks for proof of work on every question with pow "always"', () => {
    const { guard, site, session, ip } = setup({ pow: 'always' });
    const err = httpError(() => guard.admitQuestion(site, session(), ip));
    guard.admitQuestion(site, session(), ip, solve(err.extra.challenge!));
  });

  it('never lets parallel answers exceed the token budget together', () => {
    const { guard, usage, site, other } = setup({ dailyTokenBudget: 1000 });
    const open = Array.from({ length: 40 }, () => guard.reserveTokens(site, 300)).filter((s) => s !== null);
    expect(open).toHaveLength(3);
    expect(guard.reserveTokens(other, 300)).not.toBeNull();

    open[0]!(100);
    expect(usage.today(site.id).tokens).toBe(100);
    // Settling twice neither charges again nor frees what others have reserved.
    open[0]!(100);
    expect(usage.today(site.id).tokens).toBe(100);
    const next = guard.reserveTokens(site, 300);
    expect(next).not.toBeNull();
    expect(guard.reserveTokens(site, 1)).toBeNull();

    // A failed request gives everything back.
    for (const settle of [open[1]!, open[2]!, next!]) settle(0);
    expect(usage.today(site.id).tokens).toBe(100);
    guard.reserveTokens(site, 900)!(900);
    expect(guard.reserveTokens(site, 1)).toBeNull();
    vi.advanceTimersByTime(24 * 60 * MINUTE);
    expect(guard.reserveTokens(site, 1000)).not.toBeNull();
  });

  it('lets visitors write to a person faster than to the assistant, and counts both apart', () => {
    const { guard, site, usage } = setup();
    const session = { id: 'ses_live', siteId: site.id };
    let sent = 0;
    while (sent < 100) {
      try {
        guard.admitMessage(site, session, 'ip');
        sent++;
      } catch {
        break;
      }
    }
    expect(sent).toBeGreaterThan(site.settings.limits.perSessionPerMinute);
    expect(sent).toBeLessThanOrEqual(20);
    expect(usage.today(site.id).questions).toBe(0);
    guard.admitQuestion(site, session, 'ip');
    expect(usage.today(site.id).questions).toBe(1);
  });

  it('asks an address that floods staff for proof of work', () => {
    const { guard, site } = setup();
    const write = (i: number) => guard.admitMessage(site, { id: `ses_${i}`, siteId: site.id }, 'ip');
    for (let i = 0; i < 40; i++) write(i);
    expect(httpError(() => write(40)).code).toBe('challenge_required');
  });

  it('limits other calls per address', () => {
    const { guard, site, ip } = setup();
    for (let i = 0; i < 12; i++) guard.admit('session', site, ip);
    expect(httpError(() => guard.admit('session', site, ip)).code).toBe('rate_limited');
    guard.admit('boot', site, ip);
    guard.admit('session', site, 'someone else');
  });
});

describe('SlidingWindow', () => {
  it('never lets much more than the limit through in any window', () => {
    const window = new SlidingWindow(MINUTE);
    const passed: number[] = [];
    for (let i = 0; i < 3000; i++) {
      vi.advanceTimersByTime(137);
      if (window.retryAfter('k', 10) > 0) continue;
      window.hit('k');
      passed.push(Date.now());
    }
    const busiest = Math.max(...passed.map((t) => passed.filter((u) => u >= t && u < t + MINUTE).length));
    expect(busiest).toBeLessThanOrEqual(12);
    expect(passed.length).toBeGreaterThan(50);
  });

  it('keeps a bounded number of keys and drops the least recently used first', () => {
    const window = new SlidingWindow(MINUTE, 1000);
    window.hit('regular');
    for (let i = 0; i < 50_000; i++) {
      window.hit(`attacker-${i}`);
      if (i % 500 === 0) window.hit('regular');
    }
    expect(window.size).toBeLessThanOrEqual(1000);
    expect(window.count('regular')).toBeGreaterThan(100);
  });
});
