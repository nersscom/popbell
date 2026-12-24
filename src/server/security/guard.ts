import type { PowSolution, SiteSettings } from '../../shared/api.ts';
import type { Config, Guard, Site, Usage, VisitorSession } from '../contracts.ts';
import { HttpError } from '../contracts.ts';
import { utcDay } from '../usage.ts';
import { networkOf } from './address.ts';
import { deriveKey, hmac, safeEqual } from './crypto.ts';
import { SlidingWindow } from './limiter.ts';
import { ProofOfWork } from './pow.ts';

const TOKEN_TTL_MS = 30 * 86_400_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** About a tenth of a second on a phone. */
const BASE_BITS = 14;
/** A few seconds on a phone; painful for a bot that needs thousands. */
const MAX_BITS = 20;

/** Per address and site. A whole office or mobile network can share one address, so these are generous. */
const ADMIT_LIMITS = {
  boot: { perMinute: 120, perHour: 3000 },
  session: { perMinute: 12, perHour: 120 },
  action: { perMinute: 60, perHour: 1000 },
  live: { perMinute: 240, perHour: 6000 },
};
/** An IPv6 /48 may do this many times what one address may: it can be one customer or thousands of phones. */
const NETWORK_FACTOR = 5;
/** How fast visitors may write, to the assistant or to a person. */
interface Pace {
  kind: 'question' | 'message';
  perSessionPerMinute: number;
  perIpPerMinute: number;
  perIpPerDay: number;
  /** Beyond it the whole site is probably under attack. */
  perSitePerMinute: number;
}
const questionPace = ({ limits }: SiteSettings): Pace => ({
  kind: 'question',
  perSessionPerMinute: limits.perSessionPerMinute,
  perIpPerMinute: limits.perIpPerMinute,
  perIpPerDay: limits.perIpPerDay,
  // At this pace the whole site's daily allowance is gone within two hours, whoever is asking.
  perSitePerMinute: Math.max(20, limits.perSiteDailyQuestions / 120),
});
/** People send a person several short lines in a row. */
const MESSAGE_PACE: Pace = {
  kind: 'message',
  perSessionPerMinute: 20,
  perIpPerMinute: 80,
  perIpPerDay: 3000,
  perSitePerMinute: 300,
};
/** Only against filling the disk. Beyond perSiteDailyQuestions, answers merely stop using the LLM. */
const hardStop = (perSiteDailyQuestions: number) => Math.max(1000, perSiteDailyQuestions * 10);

const secondsLeftToday = () => Math.ceil((DAY - (Date.now() % DAY)) / 1000);

/** hashIp() of an IPv6 address holds two hashes, "<address>.<network>", and both are counted. */
function countersOf(ipHash: string): { id: string; factor: number }[] {
  const network = ipHash.split('.')[1];
  const own = { id: ipHash, factor: 1 };
  return network ? [own, { id: network, factor: NETWORK_FACTOR }] : [own];
}

export function createGuard({
  config,
  usage,
  limitReached = () => {},
}: {
  config: Pick<Config, 'secret'>;
  usage: Usage;
  /** From now on nothing is answered by the model today. Called again and again. */
  limitReached?: (siteId: string, limit: 'dailyTokenBudget' | 'perSiteDailyQuestions') => void;
}): Guard {
  const tokenKey = deriveKey(config.secret, 'visitor-token');
  const ipKey = deriveKey(config.secret, 'ip-hash');
  const pow = new ProofOfWork();
  const minute = new SlidingWindow(MINUTE);
  const hour = new SlidingWindow(HOUR);
  const day = new SlidingWindow(DAY);
  /** Tokens of running LLM requests per site. */
  const reserved = new Map<string, number>();

  const hash = (text: string) => hmac(ipKey, `${utcDay()}|${text}`).toString('hex').slice(0, 32);

  function refuse(site: Site, retryAfter: number, message: string): never {
    usage.add(site.id, { blocked: 1 });
    throw new HttpError(429, 'rate_limited', message, { retryAfter });
  }

  function check(site: Site, window: SlidingWindow, key: string, limit: number, message: string): void {
    const wait = window.retryAfter(key, limit);
    // An address gets another hash at midnight, and its counters start again.
    if (wait > 0) refuse(site, Math.min(wait, secondsLeftToday()), message);
  }

  /** Each doubling of the recent rate doubles the work. */
  function difficulty(site: Site, ipHash: string): number {
    const steps = (rate: number, normal: number) =>
      rate < normal ? 0 : 1 + Math.floor(Math.log2(rate / normal));
    const rates = countersOf(ipHash).map(
      ({ id, factor }) =>
        (minute.count(`session:${site.id}:${id}`) * 2 + minute.count(`question:${site.id}:${id}`)) / factor,
    );
    const byIp = Math.max(...rates);
    const bySite = minute.count(`site-sessions:${site.id}`) + minute.count(`site-questions:${site.id}`);
    return Math.min(MAX_BITS, BASE_BITS + steps(byIp, 4) + steps(bySite, 60));
  }

  function requirePow(site: Site, ipHash: string, solution: PowSolution | undefined): void {
    if (site.settings.limits.pow === 'off' || pow.redeem(site.id, ipHash, solution)) return;
    throw new HttpError(403, 'challenge_required', 'Solve the challenge and send the request again', {
      challenge: pow.issue(site.id, ipHash, difficulty(site, ipHash)),
    });
  }

  function looksAutomated(site: Site, ipHash: string, pace: Pace): boolean {
    return (
      countersOf(ipHash).some(({ id, factor }) => {
        const key = `${pace.kind}:${site.id}:${id}`;
        return (
          minute.count(key) + 1 > (pace.perIpPerMinute * factor) / 2 ||
          day.count(key) + 1 > (pace.perIpPerDay * factor) / 2
        );
      }) || minute.count(`site-${pace.kind}s:${site.id}`) + 1 > pace.perSitePerMinute
    );
  }

  /** Checks everything before it counts anything, so that a refused attempt costs the visitor nothing. */
  function admitPaced(
    site: Site,
    session: VisitorSession,
    ipHash: string,
    solution: PowSolution | undefined,
    pace: Pace,
    checkSite = () => {},
  ): void {
    const { pow: mode } = site.settings.limits;
    const bySession = `${pace.kind}-session:${session.id}`;
    const byIp = countersOf(ipHash).map(({ id, factor }) => ({
      key: `${pace.kind}:${site.id}:${id}`,
      factor,
    }));
    const tooMany = `Too many ${pace.kind}s`;
    check(site, minute, bySession, pace.perSessionPerMinute, `${tooMany} in a short time`);
    for (const { key, factor } of byIp) {
      check(site, minute, key, pace.perIpPerMinute * factor, `${tooMany} from this network`);
      check(site, day, key, pace.perIpPerDay * factor, 'Daily limit reached for this network');
    }
    checkSite();
    if (mode === 'always' || (mode === 'auto' && looksAutomated(site, ipHash, pace))) {
      requirePow(site, ipHash, solution);
    }
    minute.hit(bySession);
    for (const { key } of byIp) {
      minute.hit(key);
      day.hit(key);
    }
    minute.hit(`site-${pace.kind}s:${site.id}`);
  }

  return {
    hashIp(ip) {
      const network = networkOf(ip);
      return network ? `${hash(ip)}.${hash(network)}` : hash(ip);
    },

    challenge: (site, ipHash) =>
      site.settings.limits.pow === 'off' ? null : pow.issue(site.id, ipHash, difficulty(site, ipHash)),

    requirePow,

    issueToken({ id, siteId, user }) {
      const expiry = (Date.now() + TOKEN_TTL_MS).toString(36);
      const payload = [id, siteId, expiry, ...(user ? [user] : [])].join('.');
      return `${payload}.${hmac(tokenKey, payload).toString('base64url')}`;
    },

    userMark: (userId) =>
      userId === null ? undefined : hmac(tokenKey, `user|${userId}`).toString('base64url').slice(0, 22),

    verifyToken(token, siteId) {
      if (typeof token !== 'string' || token.length > 300) return null;
      const cut = token.lastIndexOf('.');
      if (cut < 0) return null;
      const payload = token.slice(0, cut);
      if (!safeEqual(token.slice(cut + 1), hmac(tokenKey, payload).toString('base64url'))) return null;
      const [id = '', site = '', expiry = '', user] = payload.split('.');
      if (Number.parseInt(expiry, 36) <= Date.now()) return null;
      if (siteId !== undefined && site !== siteId) return null;
      return { id, siteId: site, ...(user && { user }) };
    },

    admit(kind, site, ipHash) {
      const limits = ADMIT_LIMITS[kind];
      const message = 'Too many requests from this network';
      const counters = countersOf(ipHash).map(({ id, factor }) => ({
        key: `${kind}:${site.id}:${id}`,
        factor,
      }));
      for (const { key, factor } of counters) {
        check(site, minute, key, limits.perMinute * factor, message);
        check(site, hour, key, limits.perHour * factor, message);
      }
      for (const { key } of counters) {
        minute.hit(key);
        hour.hit(key);
      }
      if (kind === 'session') minute.hit(`site-sessions:${site.id}`);
    },

    admitQuestion(site, session, ipHash, solution) {
      admitPaced(site, session, ipHash, solution, questionPace(site.settings), () => {
        if (usage.today(site.id).questions >= hardStop(site.settings.limits.perSiteDailyQuestions)) {
          refuse(site, secondsLeftToday(), 'Daily limit reached for this site');
        }
      });
      usage.add(site.id, { questions: 1 });
    },

    admitMessage: (site, session, ipHash, solution) =>
      admitPaced(site, session, ipHash, solution, MESSAGE_PACE),

    reserveTokens(site, estimate, pot = 'answers') {
      const { dailyTokenBudget, dailyPrepTokens, perSiteDailyQuestions } = site.settings.limits;
      const { questions, tokens, prepTokens } = usage.today(site.id);
      const key = `${pot} ${site.id}`;
      const running = reserved.get(key) ?? 0;
      const [spent, budget] = pot === 'prep' ? [prepTokens, dailyPrepTokens] : [tokens, dailyTokenBudget];
      // The question being answered is already counted, so the last allowed one still passes.
      if (pot === 'answers' && questions > perSiteDailyQuestions) {
        limitReached(site.id, 'perSiteDailyQuestions');
        return null;
      }
      if (spent + running + estimate > budget) {
        // What only the running requests are in the way of has room again in a moment.
        if (pot === 'answers' && spent + estimate > budget) limitReached(site.id, 'dailyTokenBudget');
        return null;
      }
      reserved.set(key, running + estimate);
      let open = true;
      return (used) => {
        if (!open) return;
        open = false;
        const left = reserved.get(key)! - estimate;
        if (left > 0) reserved.set(key, left);
        else reserved.delete(key);
        usage.add(site.id, { [pot === 'prep' ? 'prep_tokens' : 'tokens']: Math.max(0, used) });
      };
    },
  };
}
