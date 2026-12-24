import { BlockList, isIP } from 'node:net';

/** Everything that is not the public internet: private, reserved, link-local, CGNAT, multicast, documentation. */
const BLOCKED_V4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  // Public addresses that lead to a cloud provider's internal services from inside that cloud:
  // Azure's host agent, IBM Cloud service endpoints, Google Cloud private API access.
  '168.63.129.16/32',
  '161.26.0.0/16',
  '166.8.0.0/14',
  '199.36.153.0/24',
];

/**
 * IPv6 works the other way round: only global unicast (2000::/3) is public. That already excludes loopback, ULA,
 * link-local, multicast, IPv4-mapped and NAT64. These parts of 2000::/3 can still lead to an IPv4 or test address.
 */
const BLOCKED_V6 = ['2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20'];

const blocked = new BlockList();
for (const [ranges, family] of [
  [BLOCKED_V4, 'ipv4'],
  [BLOCKED_V6, 'ipv6'],
] as const) {
  for (const range of ranges) {
    const [net, bits] = range.split('/') as [string, string];
    blocked.addSubnet(net, Number(bits), family);
  }
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !blocked.check(address, 'ipv4');
    case 6:
      return !address.includes('%') && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
    default:
      return false;
  }
}

/** The eight 16-bit groups of an IPv6 address. */
function groups(address: string): number[] {
  // The URL parser gives the canonical form and turns an embedded dotted IPv4 into hex groups.
  const host = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1);
  const [head = '', tail] = host.split('::');
  const parse = (part: string) => (part ? part.split(':').map((g) => Number.parseInt(g, 16)) : []);
  const left = parse(head);
  if (tail === undefined) return left;
  const right = parse(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * The unit that rate limits count. One IPv6 customer usually holds a whole /64, so the last 64 bits say nothing.
 * IPv4-mapped addresses (dual-stack sockets) become plain IPv4. Returns null for anything that is not an IP.
 */
export function limitKey(address: string): string | null {
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return null;
  const g = groups(address);
  return (
    mappedV4(g) ??
    `${g
      .slice(0, 4)
      .map((x) => x.toString(16))
      .join(':')}::/64`
  );
}

/** One spelling for each address: lower case, the short form of IPv6, and IPv4-mapped addresses as IPv4. */
export function exactAddress(address: string): string | null {
  const version = isIP(address);
  if (version === 0) return null;
  return version === 4 ? address : (mappedV4(groups(address)) ?? written(groups(address)));
}

/**
 * An address or a network such as "203.0.113.0/24" in one spelling, without the bits that the prefix leaves open.
 * Null for anything else, so nobody believes that a host name or half an address protects something.
 */
export function cleanNetwork(text: string): string | null {
  const [base = '', prefix, ...rest] = text.trim().split('/');
  if (rest.length > 0 || base.includes('%')) return null;
  const version = isIP(base);
  if (version === 0) return null;
  let length = version === 4 ? 32 : 128;
  if (prefix !== undefined) {
    if (!/^(0|[1-9]\d{0,2})$/.test(prefix) || Number(prefix) > length) return null;
    length = Number(prefix);
  }
  let parts = groupsOf(base);
  if (version === 6 && mappedV4(parts)) {
    // Fewer bits would reach beyond the IPv4 addresses.
    if (length < 96) return null;
    parts = parts.slice(6);
    length -= 96;
  }
  const full = parts.length * 16;
  parts = parts.map((group, i) => group & maskOf(length - i * 16));
  const network = parts.length === 2 ? dotted(parts) : written(parts);
  return length === full ? network : `${network}/${length}`;
}

/** `address` comes from exactAddress(), `network` from cleanNetwork(). */
export function isInNetwork(address: string, network: string): boolean {
  const [base = '', prefix] = network.split('/');
  const [a, b] = [groupsOf(address), groupsOf(base)];
  if (a.length !== b.length) return false;
  const length = prefix === undefined ? a.length * 16 : Number(prefix);
  return a.every((group, i) => ((group ^ b[i]!) & maskOf(length - i * 16)) === 0);
}

/** Two 16-bit groups for IPv4, eight for IPv6. */
function groupsOf(address: string): number[] {
  if (isIP(address) !== 4) return groups(address);
  const [a, b, c, d] = address.split('.').map(Number) as [number, number, number, number];
  return [(a << 8) | b, (c << 8) | d];
}

/** For a 16-bit group of which the first `bits` count. */
const maskOf = (bits: number) => (0xffff << (16 - Math.min(16, Math.max(0, bits)))) & 0xffff;

const dotted = (pair: number[]) => pair.flatMap((x) => [x >> 8, x & 255]).join('.');

const mappedV4 = (g: number[]): string | null =>
  g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff ? dotted(g.slice(6)) : null;

/** The URL parser shortens IPv6 the way everybody does. */
const written = (g: number[]) =>
  new URL(`http://[${g.map((x) => x.toString(16)).join(':')}]`).hostname.slice(1, -1);

/**
 * The /48 around the /64 of a limit key, or null for IPv4. Many providers hand out a /56 or /48, which is up to
 * 65,536 separate /64 networks for one customer.
 */
export function networkOf(key: string): string | null {
  const prefix = /^([0-9a-f]+:[0-9a-f]+:[0-9a-f]+):[0-9a-f]+::\/64$/.exec(key)?.[1];
  return prefix ? `${prefix}::/48` : null;
}
