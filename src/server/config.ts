import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './contracts.ts';

declare const __POPBELL_VERSION__: string | undefined;

/** A mistake in the environment. index.ts prints the message without a stack trace. */
export class ConfigError extends Error {}

export const MIN_PASSWORD_LENGTH = 10;

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const text = (name: string) => env[name]?.trim() ?? '';
  const dataDir = resolve(text('POPBELL_DATA_DIR') || './data');
  const adminPassword = text('POPBELL_ADMIN_PASSWORD') || null;
  if (adminPassword && adminPassword.length < MIN_PASSWORD_LENGTH) {
    throw new ConfigError(`POPBELL_ADMIN_PASSWORD needs at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const answers = llm(text);
  const website = flag('POPBELL_WEBSITE', text('POPBELL_WEBSITE'));
  const trustProxy = integer('POPBELL_TRUST_PROXY', text('POPBELL_TRUST_PROXY'), 0, 10);
  return {
    // Nobody else on the network is let in unasked: there is no HTTPS yet, and whoever goes around a proxy could claim
    // any address in X-Forwarded-For.
    host: text('POPBELL_HOST') || '127.0.0.1',
    port: integer(
      text('POPBELL_PORT') ? 'POPBELL_PORT' : 'PORT',
      text('POPBELL_PORT') || text('PORT'),
      8787,
      65_535,
    ),
    dataDir,
    publicUrl: publicUrl(text('POPBELL_PUBLIC_URL')),
    adminPassword,
    trustProxy,
    allowPrivateNetwork: flag('POPBELL_ALLOW_PRIVATE_NETWORK', text('POPBELL_ALLOW_PRIVATE_NETWORK')),
    website,
    // The website of the project sends its visitors there.
    demo: flag('POPBELL_DEMO', text('POPBELL_DEMO')) || website,
    llm: answers,
    embedding: embedding(text),
    backupLlms: ['POPBELL_LLM2', 'POPBELL_LLM3']
      .map((prefix) => otherLlm(text, prefix, answers))
      .filter(({ provider }) => provider !== 'none'),
    prepLlm: otherLlm(text, 'POPBELL_PREP', answers),
    chromePath: chromePath(text('POPBELL_CHROME')),
    chromeSandbox: !flag('POPBELL_CHROME_NO_SANDBOX', text('POPBELL_CHROME_NO_SANDBOX')),
    publicDir: findPublicDir(),
    version: typeof __POPBELL_VERSION__ === 'string' ? __POPBELL_VERSION__ : 'dev',
    // Last, so that a configuration error does not leave a new data directory behind.
    secret: loadSecret(text('POPBELL_SECRET'), dataDir),
  };
}

function integer(name: string, value: string, fallback: number, max: number): number {
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || Number(value) > max) {
    throw new ConfigError(`${name} must be a whole number from 0 to ${max}, not "${value}".`);
  }
  return Number(value);
}

function flag(name: string, value: string): boolean {
  if (/^(1|true|yes|on)$/i.test(value)) return true;
  if (/^(|0|false|no|off)$/i.test(value)) return false;
  throw new ConfigError(`${name} must be 1 or 0, not "${value}".`);
}

function httpUrl(name: string, value: string): URL {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new ConfigError(`${name} must start with http:// or https://, not "${value}".`);
  }
  return url;
}

function publicUrl(value: string): string {
  if (!value) return '';
  const url = httpUrl('POPBELL_PUBLIC_URL', value);
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new ConfigError(`POPBELL_PUBLIC_URL must be an origin without a path, for example ${url.origin}.`);
  }
  return url.origin;
}

function llm(text: (name: string) => string): Config['llm'] {
  const baseUrl = text('POPBELL_LLM_BASE_URL').replace(/\/+$/, '');
  const model = text('POPBELL_LLM_MODEL');
  const apiKey = text('POPBELL_LLM_API_KEY');
  const provider = text('POPBELL_LLM_PROVIDER').toLowerCase() || (baseUrl ? 'openai' : 'none');
  if (provider !== 'none' && provider !== 'anthropic' && provider !== 'openai') {
    throw new ConfigError(`POPBELL_LLM_PROVIDER must be anthropic, openai or none, not "${provider}".`);
  }
  if (baseUrl) httpUrl('POPBELL_LLM_BASE_URL', baseUrl);
  if (provider === 'none' && apiKey && !text('POPBELL_LLM_PROVIDER')) {
    throw new ConfigError(
      'POPBELL_LLM_API_KEY is set, but not for which service. Set POPBELL_LLM_PROVIDER too.',
    );
  }
  if (provider === 'openai' && !model) {
    throw new ConfigError('POPBELL_LLM_MODEL is missing: OpenAI-compatible services need a model name.');
  }
  return { provider, baseUrl, model, apiKey };
}

/** A model besides the one that answers visitors. `none` when nothing is set. */
function otherLlm(text: (name: string) => string, prefix: string, answers: Config['llm']): Config['llm'] {
  const baseUrl = text(`${prefix}_BASE_URL`).replace(/\/+$/, '');
  const model = text(`${prefix}_MODEL`);
  const apiKey = text(`${prefix}_API_KEY`);
  const named = text(`${prefix}_PROVIDER`).toLowerCase();
  if (!named && !baseUrl && (model || apiKey)) {
    // Often it is just another model of the same service.
    if (!model) throw new ConfigError(`${prefix}_API_KEY is set, but ${prefix}_MODEL is missing.`);
    if (answers.provider === 'none') {
      throw new ConfigError(
        `${prefix}_MODEL is set, but not at which service. Set ${prefix}_PROVIDER or ${prefix}_BASE_URL too.`,
      );
    }
    return { ...answers, model, apiKey };
  }
  const provider = named || (baseUrl ? 'openai' : 'none');
  if (provider !== 'none' && provider !== 'anthropic' && provider !== 'openai') {
    throw new ConfigError(`${prefix}_PROVIDER must be anthropic, openai or none, not "${provider}".`);
  }
  if (baseUrl) httpUrl(`${prefix}_BASE_URL`, baseUrl);
  if (provider !== 'none' && !model) throw new ConfigError(`${prefix}_MODEL is missing.`);
  return { provider, baseUrl, model, apiKey };
}

function embedding(text: (name: string) => string): Config['embedding'] {
  const baseUrl = text('POPBELL_EMBED_BASE_URL').replace(/\/+$/, '');
  const model = text('POPBELL_EMBED_MODEL');
  if (baseUrl) httpUrl('POPBELL_EMBED_BASE_URL', baseUrl);
  if (baseUrl && !model)
    throw new ConfigError('POPBELL_EMBED_BASE_URL is set, but POPBELL_EMBED_MODEL is missing.');
  return { baseUrl, model, apiKey: text('POPBELL_EMBED_API_KEY') };
}

/** Whether there is a browser at that place is checked later: the console shows it, and the rest works without one. */
function chromePath(value: string): string {
  if (!value || value === 'auto' || isAbsolute(value)) return value;
  throw new ConfigError(
    `POPBELL_CHROME must be auto or the full path of Chrome or Chromium, not "${value}".`,
  );
}

function loadSecret(fromEnv: string, dataDir: string): Uint8Array {
  if (fromEnv && fromEnv.length < 32) {
    throw new ConfigError(
      'POPBELL_SECRET needs at least 32 characters. Create one with: openssl rand -hex 32',
    );
  }
  const file = join(dataDir, 'secret');
  try {
    // Conversations live here too: other users of the machine have no business in this directory.
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (fromEnv) return Buffer.from(fromEnv, 'utf8');
    if (!existsSync(file)) {
      writeFileSync(file, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
    }
    const secret = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    if (secret.length >= 32) return secret;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'error';
    throw new ConfigError(`Cannot use the data directory ${dataDir} (${code}). Set POPBELL_DATA_DIR.`);
  }
  throw new ConfigError(`${file} is damaged. Restore it, or delete it: visitors then start new conversations
and stored API keys must be entered again.`);
}

/** dist/public, seen from dist/server.js, from a chunk in dist/chunks, or from src/server during tests. */
function findPublicDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = ['public', '../public', '../../dist/public'].map((path) => resolve(here, path));
  return candidates.find((dir) => existsSync(dir)) ?? candidates.at(-1)!;
}
