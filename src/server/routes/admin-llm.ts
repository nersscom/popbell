import { Hono } from 'hono';
import type { LlmInput, LlmTestInput } from '../../shared/api.ts';
import { HttpError, type Services } from '../contracts.ts';
import { type AdminEnv, choice, flagField, readJson } from './admin-input.ts';

export function llmRoutes({ knowledge, llm, log }: Services): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  app.get('/llm', (c) => c.json(llm.describe()));
  app.put('/llm', async (c) => {
    const input = llmInput(await readJson(c));
    const result = llm.configure(input);
    if (input.embedding) {
      // Can take minutes on a large site, so the console does not wait for it.
      knowledge.reembed().catch((err) => log.error('Embedding failed', { error: String(err) }));
    }
    return c.json(result);
  });
  app.post('/llm/test', async (c) => {
    const input: LlmTestInput = {};
    if (c.req.header('content-type')) {
      const { use, backup } = await readJson(c);
      if (use !== undefined) input.use = choice(use, 'use', ['answers', 'prep']);
      if (backup !== undefined) {
        if (!Number.isInteger(backup))
          throw new HttpError(400, 'bad_request', 'backup must be a whole number');
        input.backup = backup as number;
      }
    }
    return c.json(await llm.test(input));
  });
  return app;
}

const PROVIDERS = ['none', 'anthropic', 'openai'] as const;

function llmInput(body: Record<string, unknown>): LlmInput {
  const input: LlmInput = { provider: choice(body.provider, 'provider', PROVIDERS), ...endpoint(body) };
  if (body.backups !== undefined) {
    if (!Array.isArray(body.backups)) throw new HttpError(400, 'bad_request', 'backups must be a list');
    input.backups = body.backups.map((entry: unknown) => {
      const backup = part({ backup: entry ?? null }, 'backup')!;
      return { provider: choice(backup.provider, 'provider', PROVIDERS), ...endpoint(backup) };
    });
  }
  const embedding = part(body, 'embedding');
  if (embedding) input.embedding = { enabled: flagField(embedding, 'enabled'), ...endpoint(embedding) };
  const prep = part(body, 'prep');
  if (prep) {
    input.prep = { separate: flagField(prep, 'separate'), ...endpoint(prep) };
    if (prep.provider !== undefined) input.prep.provider = choice(prep.provider, 'provider', PROVIDERS);
  }
  return input;
}

function part(body: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) {
    throw new HttpError(400, 'bad_request', `${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function endpoint(body: Record<string, unknown>): Pick<LlmInput, 'baseUrl' | 'model' | 'apiKey'> {
  const result: Pick<LlmInput, 'baseUrl' | 'model' | 'apiKey'> = {};
  for (const name of ['baseUrl', 'model', 'apiKey'] as const) {
    const value = body[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 2000) {
      throw new HttpError(400, 'bad_request', `${name} must be text`);
    }
    result[name] = value;
  }
  return result;
}
