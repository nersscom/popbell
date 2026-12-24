import { describe, expect, it } from 'vitest';
import {
  cleanNetwork,
  exactAddress,
  isInNetwork,
  isPublicAddress,
  limitKey,
} from '../../../src/server/security/address.ts';
import { pickClientAddress, pickClientIp } from '../../../src/server/security/client-ip.ts';

describe('isPublicAddress', () => {
  it.each([
    ['this network', '0.0.0.0'],
    ['private', '10.1.2.3'],
    ['private', '172.31.255.255'],
    ['private', '192.168.1.1'],
    ['CGNAT', '100.64.0.1'],
    ['loopback', '127.8.8.8'],
    ['link-local, cloud metadata', '169.254.169.254'],
    ['benchmarking', '198.19.0.1'],
    ['documentation', '203.0.113.9'],
    ['multicast', '239.1.1.1'],
    ['reserved', '240.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['unspecified', '::'],
    ['loopback', '::1'],
    ['IPv4-mapped', '::ffff:8.8.8.8'],
    ['IPv4-mapped loopback in hex', '::ffff:7f00:1'],
    ['IPv4-compatible', '::127.0.0.1'],
    ['NAT64', '64:ff9b::7f00:1'],
    ['local NAT64', '64:ff9b:1::a00:1'],
    ['6to4', '2002:7f00:1::1'],
    ['Teredo', '2001:0:7f00:1::1'],
    ['ULA', 'fd12:3456::1'],
    ['link-local', 'fe80::1'],
    ['link-local with zone', 'fe80::1%eth0'],
    ['site-local', 'fec0::1'],
    ['multicast', 'ff02::1'],
    ['documentation', '2001:db8::1'],
    ['AS112', '2620:4f:8000::1'],
    ['Azure host agent', '168.63.129.16'],
    ['IBM Cloud services', '161.26.0.10'],
    ['IBM Cloud services', '166.11.255.1'],
    ['Google Cloud private access', '199.36.153.8'],
    ['Alibaba Cloud metadata', '100.100.100.200'],
    ['Oracle Cloud metadata', '192.0.0.192'],
    ['AWS metadata over IPv6', 'fd00:ec2::254'],
    ['not an address', 'localhost'],
    ['empty', ''],
  ])('refuses %s: %s', (_what, address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '8.8.8.8',
    '172.32.0.1',
    '100.128.0.1',
    '168.63.129.17',
    '223.5.5.5',
    '2606:4700::1111',
    '2400:3200::1',
  ])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('limitKey', () => {
  it('counts one IPv6 customer once, whatever the last 64 bits are', () => {
    expect(limitKey('2400:3200:0:1::1')).toBe('2400:3200:0:1::/64');
    expect(limitKey('2400:3200:0:1:ffff:eeee:dddd:cccc')).toBe(limitKey('2400:3200:0:1::1'));
    expect(limitKey('2400:3200:0:2::1')).not.toBe(limitKey('2400:3200:0:1::1'));
  });

  it('treats an IPv4-mapped address as IPv4', () => {
    expect(limitKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(limitKey('::ffff:cb00:7107')).toBe('203.0.113.7');
  });

  it('does not accept anything else', () => {
    for (const value of ['', 'unknown', '1.2.3', 'a'.repeat(1000)]) expect(limitKey(value)).toBeNull();
  });
});

describe('pickClientIp', () => {
  const forged = '1.1.1.1, 2.2.2.2, 198.51.100.7';

  it('ignores X-Forwarded-For without a trusted proxy', () => {
    expect(pickClientIp('9.9.9.9', forged, 0)).toBe('9.9.9.9');
  });

  it('counts from the right, so entries that the visitor added do not matter', () => {
    expect(pickClientIp('10.0.0.1', forged, 1)).toBe('198.51.100.7');
    expect(pickClientIp('10.0.0.1', '6.6.6.6, 198.51.100.7, 10.0.0.2', 2)).toBe('198.51.100.7');
  });

  it('falls back to the socket address when the entry is not an address', () => {
    expect(pickClientIp('9.9.9.9', 'evil', 1)).toBe('9.9.9.9');
    expect(pickClientIp('9.9.9.9', ' , ', 1)).toBe('9.9.9.9');
  });

  it('reads addresses that carry a port', () => {
    expect(pickClientIp('10.0.0.1', '198.51.100.7:4711', 1)).toBe('198.51.100.7');
    expect(pickClientIp('10.0.0.1', '[2400:3200::1]:4711', 1)).toBe('2400:3200:0:0::/64');
  });
});

describe('cleanNetwork', () => {
  it('keeps one spelling, without the bits that the prefix leaves open', () => {
    for (const [given, kept] of [
      ['203.0.113.7', '203.0.113.7'],
      [' 203.0.113.7/32 ', '203.0.113.7'],
      ['203.0.113.7/24', '203.0.113.0/24'],
      ['203.0.113.200/25', '203.0.113.128/25'],
      ['255.255.255.255/1', '128.0.0.0/1'],
      ['1.2.3.4/0', '0.0.0.0/0'],
      ['2001:DB8:0:0::1', '2001:db8::1'],
      ['2001:db8::1/128', '2001:db8::1'],
      ['2001:db8:ffff::1/33', '2001:db8:8000::/33'],
      ['2001:db8::1/0', '::/0'],
      ['::ffff:203.0.113.7', '203.0.113.7'],
      ['::ffff:cb00:7107/120', '203.0.113.0/24'],
    ] as const) {
      expect(cleanNetwork(given), given).toBe(kept);
      expect(cleanNetwork(kept)).toBe(kept);
    }
  });

  it('refuses everything else', () => {
    for (const text of [
      '',
      'localhost',
      'example.com',
      '*',
      '10.0.0',
      '10.0.0.*',
      '10.0.0.1-10.0.0.9',
      '010.0.0.1',
      '10.0.0.256',
      '10.0.0.0/33',
      '10.0.0.0/',
      '10.0.0.0/-1',
      '10.0.0.0/08',
      '10.0.0.0/+8',
      '10.0.0.0/8/8',
      '10.0.0.0/255.0.0.0',
      '10.0.0.0/ 8',
      '10.0.0.1:80',
      '[2001:db8::1]',
      'fe80::1%eth0',
      'fe80::%eth0/64',
      '2001:db8::/129',
      '2001:db8:::1',
      '::ffff:10.0.0.0/95',
    ]) {
      expect(cleanNetwork(text), text).toBeNull();
    }
  });
});

describe('isInNetwork', () => {
  const isIn = (address: string, network: string) =>
    isInNetwork(exactAddress(address)!, cleanNetwork(network)!);

  it('compares as many bits as the prefix says', () => {
    for (const [address, network, expected] of [
      ['203.0.113.7', '203.0.113.7', true],
      ['203.0.113.8', '203.0.113.7', false],
      ['10.127.255.255', '10.0.0.0/9', true],
      ['10.128.0.0', '10.0.0.0/9', false],
      ['203.0.113.127', '203.0.113.0/25', true],
      ['203.0.113.128', '203.0.113.0/25', false],
      ['255.1.2.3', '0.0.0.0/0', true],
      ['2001:db8::1', '2001:db8::/32', true],
      ['2001:db9::1', '2001:db8::/32', false],
      ['2001:db8:0:0:8000::', '2001:db8::/65', false],
      ['2001:db8::7fff:0:0:1', '2001:db8::/65', true],
      ['2001:db8::2', '2001:db8::1', false],
      ['::ffff:203.0.113.7', '203.0.113.0/24', true],
      ['203.0.113.7', '::ffff:203.0.113.0/120', true],
    ] as const) {
      expect(isIn(address, network), `${address} in ${network}`).toBe(expected);
    }
  });

  it('keeps IPv4 and IPv6 apart', () => {
    expect(isIn('203.0.113.7', '::/0')).toBe(false);
    expect(isIn('::ffff:203.0.113.7', '::/0')).toBe(false);
    expect(isIn('::1', '0.0.0.0/0')).toBe(false);
  });
});

describe('pickClientAddress', () => {
  it('gives the whole address that the last trusted proxy saw', () => {
    const forged = '1.1.1.1, 2.2.2.2, 198.51.100.7';
    expect(pickClientAddress('10.0.0.1', forged, 1)).toBe('198.51.100.7');
    expect(pickClientAddress('10.0.0.1', '6.6.6.6, 198.51.100.7, 10.0.0.2', 2)).toBe('198.51.100.7');
    expect(pickClientAddress('10.0.0.1', '1.1.1.1, 2400:3200::0:1', 1)).toBe('2400:3200::1');
    expect(pickClientAddress('10.0.0.1', '[2400:3200::1]:4711', 1)).toBe('2400:3200::1');
    expect(pickClientAddress('::ffff:9.9.9.9', undefined, 0)).toBe('9.9.9.9');
    expect(pickClientAddress('fe80::1%eth0', undefined, 0)).toBe('fe80::1');
  });

  it('takes no guess where limits would', () => {
    for (const [socket, header, hops] of [
      [undefined, undefined, 0],
      ['127.0.0.1', undefined, 1],
      ['127.0.0.1', '', 1],
      ['127.0.0.1', '198.51.100.7', 2],
      ['127.0.0.1', '1.1.1.1, evil', 1],
      ['127.0.0.1', '1.1.1.1, ', 1],
      // A proxy that the settings do not mention.
      ['127.0.0.1', '198.51.100.7', 0],
      ['::ffff:172.17.0.1', '198.51.100.7', 0],
    ] as const) {
      expect(pickClientAddress(socket, header, hops), `${socket} ${header} ${hops}`).toBeNull();
    }
    // Nobody hides or changes an address of the internet with a header.
    expect(pickClientAddress('9.9.9.9', '127.0.0.1', 0)).toBe('9.9.9.9');
  });
});
