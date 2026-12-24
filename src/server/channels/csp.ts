/** One Content-Security-Policy: sources by directive. */
export type Policy = Map<string, string[]>;

/** What a tag says about the script it loads. */
export interface ScriptTag {
  url: URL;
  nonce: string;
  integrity: string;
}

const HASH = /^'?(sha(?:256|384|512)-[\w+/=-]+)'?$/i;
const PORTS: Record<string, string> = { http: '80', https: '443' };

export function parsePolicy(text: string): Policy {
  const policy: Policy = new Map();
  for (const directive of text.split(';')) {
    const [name = '', ...sources] = directive.trim().split(/\s+/);
    // The first of two directives with the same name counts.
    if (name && !policy.has(name.toLowerCase())) policy.set(name.toLowerCase(), sources);
  }
  return policy;
}

/** Several headers arrive as one, with commas between them. */
export const parsePolicies = (header: string): Policy[] =>
  header
    .split(',')
    .map(parsePolicy)
    .filter((policy) => policy.size > 0);

/** The directive that keeps the browser from loading this script, or null. */
export function blocksScript(policy: Policy, script: ScriptTag, page: URL): string | null {
  const name = ['script-src-elem', 'script-src', 'default-src'].find((n) => policy.has(n));
  if (!name) return null;
  const sources = policy.get(name)!;
  if (script.nonce && sources.some((source) => /^'nonce-(.*)'$/i.exec(source)?.[1] === script.nonce))
    return null;
  const hashes = script.integrity.split(/\s+/).filter((hash) => HASH.test(hash));
  const listed = sources.flatMap((source) => HASH.exec(source)?.[1] ?? []);
  if (hashes.length > 0 && hashes.every((hash) => listed.includes(hash))) return null;
  // With it, addresses in the list count for nothing.
  if (sources.some((source) => source.toLowerCase() === "'strict-dynamic'")) return name;
  return matches(sources, script.url, page) ? null : name;
}

/** The directive that keeps the page from sending requests to this address, or null. */
export function blocksRequest(policy: Policy, url: URL, page: URL): string | null {
  const name = ['connect-src', 'default-src'].find((n) => policy.has(n));
  return !name || matches(policy.get(name)!, url, page) ? null : name;
}

const matches = (sources: string[], url: URL, page: URL) =>
  sources.some((source) => matchesSource(source.toLowerCase(), source, url, page));

/** The rules of https://www.w3.org/TR/CSP3/#match-url-to-source-expression, as far as addresses of ours need them. */
function matchesSource(source: string, original: string, url: URL, page: URL): boolean {
  const scheme = url.protocol.slice(0, -1);
  if (source === '*') return scheme === 'https' || scheme === 'http';
  if (source === "'self'") return isSafer(page.protocol.slice(0, -1), scheme) && page.host === url.host;
  const only = /^([a-z][a-z0-9+.-]*):$/.exec(source);
  if (only) return isSafer(only[1]!, scheme);
  const parts = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/:]+|\[[^\]]+\])(?::(\d+|\*))?(\/.*)?$/.exec(source);
  if (!parts) return false;
  const [, from, host = '', port] = parts;
  if (!isSafer(from ?? page.protocol.slice(0, -1), scheme)) return false;
  const { hostname } = url;
  if (host !== '*' && (host.startsWith('*.') ? !hostname.endsWith(host.slice(1)) : hostname !== host))
    return false;
  const actual = url.port || PORTS[scheme];
  const expected = port ?? PORTS[scheme];
  if (port !== '*' && actual !== expected && !(expected === '80' && actual === '443')) return false;
  // Paths, unlike hosts, are case-sensitive.
  const path = parts[4] && original.slice(-parts[4].length);
  if (!path || path === '/') return true;
  return path.endsWith('/') ? url.pathname.startsWith(path) : url.pathname === path;
}

/** "http:" in a policy also allows https. */
const isSafer = (listed: string, actual: string) =>
  listed === actual || (listed === 'http' && actual === 'https');
