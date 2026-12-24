import { type DeploymentFacts, STREAM_TEST } from '../../shared/api.ts';
import { request } from './api.ts';
import { API } from './base.ts';

/** One text each in i18n/sections/deployment.ts. */
export type FindingId =
  // Nothing to do.
  | 'https'
  | 'publicUrl'
  | 'proxy'
  | 'stream'
  | 'disk'
  // Something to fix.
  | 'noHttps'
  | 'localOnly'
  | 'publicUrlMissing'
  | 'publicUrlDiffers'
  | 'proxyUntrusted'
  | 'proxySilent'
  | 'proxyCount'
  | 'proxyHeaders'
  | 'sharedAddress'
  | 'streamBuffered'
  | 'streamFailed'
  | 'diskLow'
  | 'dataReadOnly';

/** What the texts mention. */
export interface FindingValues {
  /** The address that visitors use: POPBELL_PUBLIC_URL, or without it the one in the address bar. */
  address: string;
  /** The one in the address bar. */
  used: string;
  /** The host name of `address`, empty when it is an IP address or a name without a dot. */
  domain: string;
  /** Proxies on the way of this request, going by X-Forwarded-For. */
  entries: number;
  /** POPBELL_TRUST_PROXY. */
  trusted: number;
  freeMb: number;
}

export interface Finding {
  id: FindingId;
  level: 'ok' | 'warn' | 'problem';
  values: FindingValues;
}

const MB = 1024 * 1024;
const LEVELS = ['problem', 'warn', 'ok'];

/** Who can reach a host: this computer, its network, or everyone. */
export function reachOf(hostname: string): 'self' | 'network' | 'public' {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host))
    return 'self';
  const isPrivate =
    /^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host) ||
    /^(f[cd]|fe[89ab])[0-9a-f]*:/.test(host) ||
    /\.(local|lan|home|internal|intranet|test)$/.test(host) ||
    !/[.:]/.test(host);
  return isPrivate ? 'network' : 'public';
}

/**
 * Compares what the server saw with what the browser sees. `timing` holds the arrival of each frame of the stream test
 * in milliseconds, or null when the test failed. The worst comes first.
 */
export function judgeDeployment(
  facts: DeploymentFacts,
  timing: number[] | null,
  location: Pick<Location, 'origin' | 'protocol'>,
): Finding[] {
  const address = facts.publicUrl ?? location.origin;
  const { hostname, protocol } = new URL(address);
  const reach = reachOf(hostname);
  const values: FindingValues = {
    address,
    used: location.origin,
    domain: /^[\d.]+$|:|^[^.]*$/.test(hostname) ? '' : hostname,
    entries: facts.forwardedFor,
    trusted: facts.trustProxy,
    freeMb: Math.floor((facts.freeDisk ?? 0) / MB),
  };
  const findings: Finding[] = [];
  const add = (level: Finding['level'], id: FindingId) => findings.push({ id, level, values });

  if (reach !== 'public') add('warn', 'localOnly');
  if (protocol === 'https:') add('ok', 'https');
  // Browsers treat pages of their own machine as safe.
  else if (reach !== 'self') add(reach === 'public' ? 'problem' : 'warn', 'noHttps');

  const elsewhere = facts.publicUrl !== null && facts.publicUrl !== location.origin;
  if (elsewhere) add('warn', 'publicUrlDiffers');
  else if (facts.publicUrl) add('ok', 'publicUrl');
  else if (reach !== 'self') add('warn', 'publicUrlMissing');

  // This request did not come the way that visitors take, so it says nothing about their proxy.
  if (!elsewhere) for (const [level, id] of judgeProxy(facts, location, reach)) add(level, id);

  if (timing?.length !== STREAM_TEST.frames) add('warn', 'streamFailed');
  else {
    const spread = timing.at(-1)! - timing[0]!;
    const sent = (STREAM_TEST.frames - 1) * STREAM_TEST.everyMs;
    if (spread < sent / 2) add('problem', 'streamBuffered');
    else add('ok', 'stream');
  }

  if (!facts.dataWritable) add('problem', 'dataReadOnly');
  if (facts.freeDisk !== null) {
    if (values.freeMb >= 1024) add('ok', 'disk');
    else add(values.freeMb < 200 ? 'problem' : 'warn', 'diskLow');
  }
  return findings.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
}

type Verdict = [level: Finding['level'], id: FindingId];

function judgeProxy(
  { trustProxy, forwardedFor, client, origin }: DeploymentFacts,
  location: Pick<Location, 'origin' | 'protocol'>,
  reach: 'self' | 'network' | 'public',
): Verdict[] {
  const verdicts: Verdict[] = [];
  // The server itself speaks no HTTPS, so something in front of it does.
  const behindProxy = trustProxy > 0 || forwardedFor > 0 || location.protocol === 'https:';
  if (behindProxy) {
    if (!forwardedFor) return [['problem', 'proxySilent']];
    if (!trustProxy) return [['problem', 'proxyUntrusted']];
    if (forwardedFor !== trustProxy) return [['warn', 'proxyCount']];
    if (origin !== location.origin) verdicts.push(['warn', 'proxyHeaders']);
  }
  if (reach === 'public' && client === 'private') verdicts.push(['warn', 'sharedAddress']);
  else if (behindProxy) verdicts.push(['ok', 'proxy']);
  return verdicts;
}

/** When each frame of the stream test arrived, or null when it did not end as it should. */
export async function measureStream(signal?: AbortSignal): Promise<number[] | null> {
  try {
    const res = await fetch(`${API}system/stream-test`, { signal, credentials: 'same-origin' });
    if (!res.ok || !res.body) return null;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    const arrivals: number[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return arrivals;
      for (const _ of value.matchAll(/^data:/gm)) arrivals.push(performance.now());
    }
  } catch {
    return null;
  }
}

export async function checkDeployment(signal?: AbortSignal): Promise<Finding[]> {
  const [facts, timing] = await Promise.all([
    request<DeploymentFacts>('GET', 'system/deployment', undefined, signal),
    measureStream(signal),
  ]);
  return judgeDeployment(facts, timing, location);
}
