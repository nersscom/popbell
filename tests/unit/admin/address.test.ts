import { describe, expect, it } from 'vitest';
import {
  isLocalhost,
  isNetwork,
  isOrigin,
  readAddress,
  readNetworks,
} from '../../../src/admin/lib/address.ts';
import { PREP_PRESETS, PRESETS, presetOf } from '../../../src/admin/lib/providers.ts';

describe('readAddress', () => {
  it('accepts what people type for their website', () => {
    expect(readAddress(' example.com ')).toBe('https://example.com');
    expect(readAddress('HTTP://Example.com/')).toBe('http://example.com');
    expect(readAddress('https://example.com/docs?utm=1#top')).toBe('https://example.com/docs');
    expect(readAddress('localhost:8080')).toBe('http://localhost:8080');
    expect(readAddress('咖啡.example')).toBe('https://xn--bur6r.example');
  });

  it('refuses everything that is not a website', () => {
    for (const text of [
      '',
      'my shop',
      'shop',
      'javascript:alert(1)',
      'javascript://example.com/%0aalert(1)',
      'file:///etc/passwd',
      'https://user:secret@example.com',
      'https://',
    ]) {
      expect(readAddress(text), text).toBeNull();
    }
  });
});

describe('isOrigin', () => {
  it('accepts origins and subdomain wildcards', () => {
    for (const text of [
      'https://example.com',
      'example.com:8443',
      'https://*.example.com',
      'http://localhost:3000',
    ])
      expect(isOrigin(text), text).toBe(true);
  });

  it('refuses wildcards that would open the assistant to strangers', () => {
    for (const text of [
      '*',
      'https://*',
      '*.com',
      'https://*.com:443',
      'https://exa*mple.com',
      'https://a.com/path',
    ])
      expect(isOrigin(text), text).toBe(false);
  });
});

describe('allowed addresses of an API key', () => {
  it('reads them one per line or with commas, each once', () => {
    expect(readNetworks(' 203.0.113.7, 2001:db8::/32\n\n198.51.100.0/24，203.0.113.7、 ')).toEqual([
      '203.0.113.7',
      '2001:db8::/32',
      '198.51.100.0/24',
    ]);
    expect(readNetworks(' \n')).toEqual([]);
  });

  it('accepts IPv4 and IPv6, alone or as a network', () => {
    const right = [
      '203.0.113.7',
      '203.0.113.0/24',
      '0.0.0.0/0',
      '2001:db8::1',
      '2001:DB8::/32',
      '::ffff:203.0.113.7',
    ];
    expect(right.filter((text) => !isNetwork(text))).toEqual([]);
  });

  it('notices what is no address', () => {
    const wrong = [
      ...['203.0.113', '203.0.113.256', '203.0.113.*', '203.0.113.0/33', '203.0.113.1-9', '203.0.113.0/'],
      ...[
        'shop.example.com',
        'https://203.0.113.7',
        '2001:db8::/129',
        '2001:db8:::1',
        '[2001:db8::1]',
        '/24',
        '',
      ],
    ];
    expect(wrong.filter(isNetwork)).toEqual([]);
  });
});

describe('presetOf', () => {
  it('recognises saved providers by address, not by a name inside it', () => {
    expect(presetOf({ provider: 'openai', baseUrl: 'https://api.deepseek.com/v1' })).toBe('deepseek');
    expect(presetOf({ provider: 'openai', baseUrl: 'http://10.0.0.5:11434/v1' })).toBe('ollama');
    expect(presetOf({ provider: 'openai', baseUrl: 'https://evil.example/api.deepseek.com' })).toBe('custom');
    expect(presetOf({ provider: 'openai', baseUrl: 'not a url' })).toBe('custom');
    expect(presetOf({ provider: 'none', baseUrl: '' })).toBe('none');
  });

  it('knows every address of Alibaba Cloud', () => {
    const at = (host: string) =>
      presetOf({ provider: 'openai', baseUrl: `https://${host}/compatible-mode/v1` });
    for (const host of [
      'dashscope',
      'dashscope-intl',
      'ws-1a2b.cn-beijing.maas',
      'ws-1a2b.ap-southeast-1.maas',
    ])
      expect(at(`${host}.aliyuncs.com`), host).toBe('qwen');
    for (const host of [
      'oss-cn-beijing.aliyuncs.com',
      'dashscope.aliyuncs.com.evil.example',
      'maas.aliyuncs.com',
    ])
      expect(at(host), host).toBe('custom');
  });

  it('knows an address that means something else in a container', () => {
    for (const url of ['http://localhost:11434/v1', ' http://127.0.0.1:8000 ', 'http://[::1]:11434'])
      expect(isLocalhost(url), url).toBe(true);
    for (const url of [
      'http://host.docker.internal:11434/v1',
      'http://localhost.example.com',
      '',
      'localhost',
    ])
      expect(isLocalhost(url), url).toBe(false);
  });

  it('offers the same services for both models, and a model to start with', () => {
    const services = (presets: typeof PRESETS) => presets.slice(1).map((p) => p.id);
    expect(services(PREP_PRESETS)).toEqual(services(PRESETS));
    for (const { id, models, prepModels } of PRESETS.slice(1)) {
      expect([models.length > 0, prepModels.length > 0], id).toEqual(Array(2).fill(id !== 'custom'));
    }
  });
});
