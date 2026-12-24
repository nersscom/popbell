import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/server/config.ts';
import { decryptSecret, deriveKey, encryptSecret, newId } from '../../../src/server/security/crypto.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'popbell-config-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const load = (env: Record<string, string> = {}) =>
  loadConfig({ POPBELL_DATA_DIR: join(dir, 'data'), ...env });

describe('loadConfig', () => {
  it('creates a secret on first start, private to the owner, and reuses it', () => {
    const first = load();
    expect(first).toMatchObject({ host: '127.0.0.1', port: 8787, trustProxy: 0, demo: false, publicUrl: '' });
    expect(first.secret).toHaveLength(32);
    expect(statSync(join(dir, 'data', 'secret')).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'data')).mode & 0o777).toBe(0o700);
    expect(Buffer.from(load().secret)).toEqual(Buffer.from(first.secret));
    expect(readFileSync(join(dir, 'data', 'secret'), 'utf8')).toMatch(/^[0-9a-f]{64}\n$/);
  });

  it('refuses a damaged secret file instead of silently replacing it', () => {
    load();
    writeFileSync(join(dir, 'data', 'secret'), 'oops');
    expect(() => load()).toThrow(/damaged/);
  });

  it('takes empty values as unset, as docker compose passes them', () => {
    expect(
      load({ POPBELL_PORT: '', POPBELL_DEMO: '', POPBELL_LLM_PROVIDER: ' ', POPBELL_SECRET: '' }).port,
    ).toBe(8787);
    expect(load({ PORT: '3000' }).port).toBe(3000);
    expect(load({ PORT: '3000', POPBELL_PORT: '4000' }).port).toBe(4000);
  });

  it('is reachable only from this machine unless POPBELL_HOST says otherwise', () => {
    expect(load().host).toBe('127.0.0.1');
    expect(load({ POPBELL_TRUST_PROXY: '1' }).host).toBe('127.0.0.1');
    expect(load({ POPBELL_HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
  });

  it('infers the provider from the address and removes trailing slashes', () => {
    const env = { POPBELL_LLM_BASE_URL: 'http://localhost:11434/v1/', POPBELL_LLM_MODEL: 'qwen3' };
    expect(load(env).llm).toEqual({
      provider: 'openai',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3',
      apiKey: '',
    });
    expect(load().llm.provider).toBe('none');
    expect(load({ POPBELL_PUBLIC_URL: 'https://Popbell.example.com/' }).publicUrl).toBe(
      'https://popbell.example.com',
    );
  });

  it('takes a model for prep, often just another one of the same service', () => {
    const none = { provider: 'none', baseUrl: '', model: '', apiKey: '' };
    const answers = { POPBELL_LLM_PROVIDER: 'anthropic', POPBELL_LLM_API_KEY: 'sk-1' };
    expect(load(answers).prepLlm).toEqual(none);
    expect(load({ ...answers, POPBELL_PREP_MODEL: 'claude-opus-5-6' }).prepLlm).toEqual({
      ...none,
      provider: 'anthropic',
      model: 'claude-opus-5-6',
    });
    const elsewhere = {
      POPBELL_PREP_BASE_URL: 'http://gpu:8000/v1/',
      POPBELL_PREP_MODEL: 'big',
      POPBELL_PREP_API_KEY: 'k',
    };
    expect(load({ ...answers, ...elsewhere }).prepLlm).toEqual({
      provider: 'openai',
      baseUrl: 'http://gpu:8000/v1',
      model: 'big',
      apiKey: 'k',
    });
    expect(load({ ...elsewhere, POPBELL_PREP_PROVIDER: 'none' }).prepLlm.provider).toBe('none');
  });

  it('takes up to two backup models, in order', () => {
    const answers = { POPBELL_LLM_BASE_URL: 'http://gpu:8000/v1', POPBELL_LLM_MODEL: 'local' };
    expect(load(answers).backupLlms).toEqual([]);
    const third = {
      POPBELL_LLM3_PROVIDER: 'anthropic',
      POPBELL_LLM3_MODEL: 'claude-haiku-5-5',
      POPBELL_LLM3_API_KEY: 'k3',
    };
    const last = { provider: 'anthropic', baseUrl: '', model: 'claude-haiku-5-5', apiKey: 'k3' };
    expect(load({ ...answers, ...third }).backupLlms).toEqual([last]);
    expect(load({ ...answers, ...third, POPBELL_LLM2_MODEL: 'smaller' }).backupLlms).toEqual([
      { provider: 'openai', baseUrl: 'http://gpu:8000/v1', model: 'smaller', apiKey: '' },
      last,
    ]);
    expect(() => load({ ...answers, POPBELL_LLM2_BASE_URL: 'https://api.deepseek.com' })).toThrow(
      /POPBELL_LLM2_MODEL is missing/,
    );
  });

  it('leaves the browser off, and its sandbox on, unless told otherwise', () => {
    expect(load()).toMatchObject({ chromePath: '', chromeSandbox: true });
    expect(load({ POPBELL_CHROME: 'auto' })).toMatchObject({ chromePath: 'auto', chromeSandbox: true });
    const env = { POPBELL_CHROME: '/opt/chrome', POPBELL_CHROME_NO_SANDBOX: '1' };
    expect(load(env)).toMatchObject({ chromePath: '/opt/chrome', chromeSandbox: false });
  });

  it.each([
    [{ POPBELL_CHROME: '1' }, /POPBELL_CHROME must be auto/],
    [{ POPBELL_CHROME: 'chromium' }, /POPBELL_CHROME must be auto/],
    [{ POPBELL_CHROME_NO_SANDBOX: 'maybe' }, /POPBELL_CHROME_NO_SANDBOX/],
    [{ POPBELL_PORT: '80a' }, /POPBELL_PORT/],
    [{ PORT: '70000' }, /^PORT/],
    [{ POPBELL_TRUST_PROXY: 'true' }, /POPBELL_TRUST_PROXY/],
    [{ POPBELL_DEMO: 'maybe' }, /POPBELL_DEMO/],
    [{ POPBELL_WEBSITE: 'maybe' }, /POPBELL_WEBSITE/],
    [{ POPBELL_PUBLIC_URL: 'example.com' }, /http/],
    [{ POPBELL_PUBLIC_URL: 'https://example.com/chat' }, /without a path/],
    [{ POPBELL_ADMIN_PASSWORD: 'short' }, /POPBELL_ADMIN_PASSWORD/],
    [{ POPBELL_SECRET: 'short' }, /POPBELL_SECRET/],
    [{ POPBELL_LLM_PROVIDER: 'gemini' }, /POPBELL_LLM_PROVIDER/],
    [{ POPBELL_LLM_API_KEY: 'sk-1' }, /POPBELL_LLM_PROVIDER/],
    [{ POPBELL_LLM_BASE_URL: 'http://x.test' }, /POPBELL_LLM_MODEL/],
    [{ POPBELL_EMBED_BASE_URL: 'http://x.test' }, /POPBELL_EMBED_MODEL/],
    [{ POPBELL_PREP_PROVIDER: 'gemini' }, /POPBELL_PREP_PROVIDER/],
    [{ POPBELL_PREP_PROVIDER: 'anthropic' }, /POPBELL_PREP_MODEL/],
    [{ POPBELL_PREP_BASE_URL: 'http://x.test' }, /POPBELL_PREP_MODEL/],
    [{ POPBELL_PREP_BASE_URL: 'x.test', POPBELL_PREP_MODEL: 'm' }, /http/],
    [{ POPBELL_PREP_MODEL: 'm' }, /POPBELL_PREP_PROVIDER/],
    [{ POPBELL_PREP_API_KEY: 'sk-1' }, /POPBELL_PREP_MODEL/],
    [{ POPBELL_DATA_DIR: '/dev/null/nope' }, /POPBELL_DATA_DIR/],
  ])('explains a wrong value: %o', (env, message) => {
    expect(() => load(env as Record<string, string>)).toThrow(message);
  });
});

describe('crypto', () => {
  const secret = new Uint8Array(32).fill(1);

  it('decrypts only what was encrypted under the same secret and not changed', () => {
    const blob = encryptSecret(secret, 'sk-密钥');
    expect(blob).not.toContain('sk-');
    expect(encryptSecret(secret, 'sk-密钥')).not.toBe(blob);
    expect(decryptSecret(secret, blob)).toBe('sk-密钥');
    expect(() => decryptSecret(new Uint8Array(32).fill(2), blob)).toThrow();
    const flipped = Buffer.from(blob.slice(3), 'base64url');
    flipped[flipped.length - 1]! ^= 1;
    expect(() => decryptSecret(secret, `v1.${flipped.toString('base64url')}`)).toThrow();
    for (const bad of ['', 'v1.', 'v1.AAAA', 'plain text'])
      expect(() => decryptSecret(secret, bad)).toThrow();
  });

  it('derives unrelated keys per purpose and unique ids', () => {
    expect(deriveKey(secret, 'a')).not.toEqual(deriveKey(secret, 'b'));
    const ids = new Set(Array.from({ length: 10_000 }, () => newId('msg')));
    expect(ids.size).toBe(10_000);
    expect([...ids][0]).toMatch(/^msg_[0-9a-z]{20}$/);
  });
});
