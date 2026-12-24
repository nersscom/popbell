import './browser.ts';
import { globSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { modelReason, pageReason } from '../../../src/admin/lib/reasons.ts';
import { lang } from '../../../src/admin/lib/store.ts';
import { FILE_PROBLEMS } from '../../../src/shared/files.ts';

const source = (paths: string[]) => paths.map((path) => readFileSync(path, 'utf8')).join('\n');
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]!))];

afterEach(() => {
  lang.value = 'zh';
});

describe('reasons from the server', () => {
  // They are written in many places there, so they are looked up and not listed here.
  it('has words for every reason why a page is not read', () => {
    const code = source([
      'src/server/knowledge/fetcher.ts',
      'src/server/knowledge/crawler.ts',
      'src/server/security/ssrf.ts',
    ]);
    const texts = [
      ...all(code, /(?:reason: |problem = |new SafeFetchError\('(?!bad_url|aborted)\w+', )'([^']+)'/g),
      ...all(code, /(?:reason: |problem = |new SafeFetchError\('\w+', )`([^`]+)`/g).map((text) =>
        text.replace(/\$\{(?:res|next)\.status\}/, '503').replace(/\$\{[^}]+\}/g, '80'),
      ),
    ];
    expect(texts.length).toBeGreaterThan(12);
    lang.value = 'zh';
    const unknown = texts.filter((text) => !/\p{Script=Han}/u.test(pageReason(text).text));
    // Too rare to need words of its own.
    expect(unknown).toEqual(['Unsupported content encoding']);
  });

  it('has words for every failure of a model and of Prep', () => {
    const code = source([...globSync('src/server/llm/*.ts'), ...globSync('src/server/prep/*.ts')]);
    const texts = [
      ...all(code, /new (?:LlmError|PrepError)\(\s*'([^']+)'/g),
      ...all(code, /return '(The model [^']+)'/g),
      ...all(code, /'(The model service [^']+)'/g),
    ];
    expect(texts.length).toBeGreaterThan(12);
    lang.value = 'zh';
    const unknown = texts.filter((text) => !/\p{Script=Han}/u.test(modelReason(text).text));
    expect(new Set(unknown)).toEqual(new Set(['The test failed', 'The website was deleted']));
  });

  it('says what to do, by the kind of failure', () => {
    lang.value = 'en';
    const page = (reason: string) => pageReason(reason).text;
    expect(page('Connection failed (ECONNREFUSED)')).toContain('Check the address');
    expect(page('Connection failed (DEPTH_ZERO_SELF_SIGNED_CERT)')).toContain('certificate');
    expect(page('Connection failed (ERR_TLS_CERT_ALTNAME_INVALID)')).toContain('certificate');
    expect(page('Connection failed (EPROTO)')).toContain('http://');
    expect(page('HTTP 403')).toContain('403');
    lang.value = 'zh';
    expect(page(FILE_PROBLEMS.damaged)).toContain('可能已损坏');
  });

  it('keeps the words of others, and reasons it does not know', () => {
    expect(modelReason('The model service rejected the API key (401 Bad key (code 7))')).toMatchObject({
      detail: '401 Bad key (code 7)',
    });
    expect(modelReason('Something new (42)')).toEqual({ text: 'Something new (42)', detail: '' });
    expect(modelReason('constructor').text).toBe('constructor');
    expect(pageReason('Connection failed (EWEIRD)').text).toBe('Connection failed (EWEIRD)');
    expect(pageReason('constructor').text).toBe('constructor');
  });
});
