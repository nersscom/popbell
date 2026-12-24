import { describe, expect, it } from 'vitest';
import { isPublicAddress, limitKey } from '../../../src/server/security/address.ts';
import { pickClientIp } from '../../../src/server/security/client-ip.ts';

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
