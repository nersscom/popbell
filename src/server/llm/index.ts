import {
  type AdminLlm,
  type LlmFailure,
  type LlmInput,
  type LlmProviderKind,
  type LlmTestInput,
  type LlmTestResult,
  MAX_BACKUPS,
} from '../../shared/api.ts';
import {
  type Config,
  HttpError,
  type Llm,
  type LlmEvent,
  type LlmPart,
  type LlmRequest,
  type Logger,
} from '../contracts.ts';
import type { Db } from '../db/index.ts';
import { noteEvent } from '../events.ts';
import { decryptSecret, encryptSecret } from '../security/crypto.ts';
import { ANTHROPIC_MODEL, ANTHROPIC_URL, streamAnthropic } from './anthropic.ts';
import { eyeTest } from './eyetest.ts';
import { DEFAULT_TIMEOUTS, LlmError, PREP_TIMEOUTS, type Timeouts } from './http.ts';
import { Meter } from './meter.ts';
import { embedOpenAi, OPENAI_URL, streamOpenAi } from './openai.ts';
import { promptTokens, tokenWeight } from './tokens.ts';

export interface Endpoint {
  baseUrl: string;
  model: string;
  apiKey: string;
}

/**
 * A text event with the tokens generated so far, reasoning included. The text is empty while a model reasons. The
 * number is the most it can be when a service hides its reasoning.
 */
export type LlmProgress = Extract<LlmEvent, { type: 'text' }> & {
  /** Tokens seen so far. */
  tokensOut?: number;
  /** What reasoning that the service does not show may have cost on top, at most. */
  hidden?: number;
};

interface Service extends Endpoint {
  provider: LlmProviderKind;
}

/** kv row "llm". Keys are encrypted; "env" means: keep reading the environment variable. */
interface Stored extends Service {
  /** Rows of version 0.5.0 and before do not have them. */
  backups: Service[];
  embedding: Endpoint & { enabled: boolean };
  /** Not `separate`: the rest is empty and the service above is used. Rows of version 0.1.0 do not have it. */
  prep: Service & { separate: boolean };
}

const KV_KEY = 'llm';
/** Which model was shown a picture, and whether it saw it. Kept apart so that a test saves no settings. */
const KV_EYES = 'llm.images';
const ENV_KEY = 'env';
const EMBED_TIMEOUT = 20_000;
const NO_SERVICE: Service = { provider: 'none', baseUrl: '', model: '', apiKey: '' };

/** With a backup at hand, a visitor does not wait any longer for the first sign of life. */
export const PATIENCE_MS = 8_000;
/** After a failure a service is asked last for a while, and twice as long after each further one. */
const REST_MS = 30_000;
/** A visitor who has just asked is likely to ask again. */
const VISITOR_MS = 30_000;
const LONGEST_REST_MS = 600_000;
/** They say something about one request and nothing about the next. */
const ABOUT_THE_REQUEST = new Set([400, 413, 422]);

/** What is known about a service that failed, until it works again. */
interface Trouble extends LlmFailure {
  inARow: number;
  restsUntil: number;
  /** After its rest one question tries it. Until that is decided, the others do not wait for it. */
  triedUntil?: number;
}

export function createLlm(deps: {
  db: Db;
  config: Pick<Config, 'secret' | 'llm' | 'backupLlms' | 'embedding' | 'prepLlm'>;
  log: Logger;
  timeouts?: Partial<Timeouts>;
  patienceMs?: number;
}): Llm {
  const { db, config, log, patienceMs = PATIENCE_MS } = deps;
  const timeouts = {
    answers: { ...DEFAULT_TIMEOUTS, ...deps.timeouts },
    prep: { ...PREP_TIMEOUTS, ...deps.timeouts },
  };
  const stored = read(KV_KEY) as Stored | undefined;
  let fromDb = stored !== undefined;
  let settings: Stored = {
    ...config.llm,
    apiKey: ENV_KEY,
    backups: config.backupLlms.map((service) => ({ ...service, apiKey: ENV_KEY })),
    embedding: { ...config.embedding, apiKey: ENV_KEY, enabled: config.embedding.model !== '' },
    prep:
      config.prepLlm.provider === 'none'
        ? { ...NO_SERVICE, separate: false }
        : { ...config.prepLlm, apiKey: ENV_KEY, separate: true },
    ...stored,
  };
  let active = resolve();
  /** New settings make new services, and those have no past. */
  const troubles = new WeakMap<Service, Trouble>();
  let visitorCalls = 0;
  let visitorAt = 0;
  let seen = read(KV_EYES) as { by: string; images: boolean } | undefined;

  function read(key: string): unknown {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row && JSON.parse(row.value);
  }

  function save(key: string, value: unknown) {
    db.prepare(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ).run(key, JSON.stringify(value));
  }

  /** The key in the environment belongs to the address there. The console may have saved another one since. */
  function reveal(
    key: string,
    baseUrl: string,
    env: Pick<Endpoint, 'baseUrl' | 'apiKey'> | undefined,
  ): string {
    if (key === ENV_KEY) {
      if (!env?.apiKey || origin(env.baseUrl) === origin(baseUrl)) return env?.apiKey ?? '';
      log.warn(
        'an API key in the environment is not used: the console has saved another address for this model',
        {
          saved: origin(baseUrl),
        },
      );
      return '';
    }
    if (!key) return '';
    try {
      return decryptSecret(config.secret, key);
    } catch {
      log.warn(
        'a stored API key cannot be decrypted, enter it again in the console (did POPBELL_SECRET change?)',
      );
      return '';
    }
  }

  /** Fills in the defaults and decrypts the key. */
  function toService({ provider, baseUrl, model, apiKey }: Service, env: Service | undefined): Service {
    const url = baseUrl || defaultUrl(provider);
    return {
      provider,
      baseUrl: url,
      model: model || (provider === 'anthropic' ? ANTHROPIC_MODEL : ''),
      apiKey: reveal(apiKey, url, env && { ...env, baseUrl: env.baseUrl || defaultUrl(env.provider) }),
    };
  }

  function resolve() {
    const answers = toService(settings, config.llm);
    const embeddingAt = (own: string, llm: Pick<Service, 'provider' | 'baseUrl'>) =>
      own || (llm.provider === 'openai' && llm.baseUrl) || OPENAI_URL;
    const embeddingUrl = embeddingAt(settings.embedding.baseUrl, answers);
    const embedding: Endpoint & { enabled: boolean } = {
      enabled: settings.embedding.enabled && settings.embedding.model !== '',
      baseUrl: embeddingUrl,
      model: settings.embedding.model,
      apiKey: reveal(settings.embedding.apiKey, embeddingUrl, {
        ...config.embedding,
        baseUrl: embeddingAt(config.embedding.baseUrl, config.llm),
      }),
    };
    const prep = settings.prep.separate ? toService(settings.prep, config.prepLlm) : answers;
    const backups = settings.backups.map((backup, i) =>
      toService(backup, backup.apiKey === ENV_KEY ? sameService(config.backupLlms, backup, i) : undefined),
    );
    // One vendor usually serves them all, with one key.
    for (const other of [embedding, prep, ...backups]) {
      if (!other.apiKey && origin(other.baseUrl) === origin(answers.baseUrl)) other.apiKey = answers.apiKey;
    }
    return { answers, backups, prep, embedding };
  }

  function isReady({ provider, model, apiKey }: Service) {
    // Local OpenAI-compatible servers need no key.
    return provider !== 'none' && model !== '' && (provider === 'openai' || apiKey !== '');
  }

  /** Who answers visitors: the first choice, then its backups. Those that failed a moment ago are asked last. */
  function inTurn(): Service[] {
    const { answers, backups } = active;
    if (answers.provider === 'none') return [];
    const services = [answers, ...backups].filter(isReady);
    const rests = (service: Service) => {
      const { restsUntil = 0, triedUntil = 0 } = troubles.get(service) ?? {};
      return Math.max(restsUntil, triedUntil) > Date.now();
    };
    return [...services.filter((service) => !rests(service)), ...services.filter(rests)];
  }

  function announce(type: 'model.failing' | 'model.recovered', service: Service) {
    const place = active.backups.indexOf(service);
    // The settings may have changed while the model was writing.
    if (place < 0 && service !== active.answers) return;
    try {
      noteEvent(db, type, { siteId: null, backup: place < 0 ? null : place });
    } catch (err) {
      log.warn('the state of a model could not be written down', { type, error: String(err) });
    }
  }

  function hasFailed(service: Service, err: LlmError) {
    if (!troubles.has(service)) announce('model.failing', service);
    const { inARow = 0, restsUntil = 0 } = troubles.get(service) ?? {};
    const now = Date.now();
    // Questions that were under way together fail together. That counts once.
    const isNew = restsUntil <= now && !ABOUT_THE_REQUEST.has(err.status);
    const rest = Math.min(LONGEST_REST_MS, Math.max(REST_MS * 2 ** inARow, err.retryAfterMs));
    troubles.set(service, {
      at: new Date(now).toISOString(),
      error: explain(err),
      inARow: isNew ? inARow + 1 : inARow,
      restsUntil: isNew ? now + rest : restsUntil,
    });
  }

  async function* stream(req: LlmRequest, signal: AbortSignal): AsyncGenerator<LlmEvent> {
    if (req.use === 'prep') return yield* attempts(req, signal);
    visitorCalls++;
    try {
      yield* attempts(req, signal);
    } finally {
      visitorCalls--;
      visitorAt = Date.now();
    }
  }

  function crowded(): boolean {
    const { answers, prep } = active;
    // A model of its own for preparing is somewhere else: nothing to make room for.
    if (origin(prep.baseUrl) !== origin(answers.baseUrl)) return false;
    const { restsUntil = 0 } = troubles.get(answers) ?? {};
    return visitorCalls > 0 || Date.now() < Math.max(visitorAt + VISITOR_MS, restsUntil);
  }

  async function* attempts(req: LlmRequest, signal: AbortSignal): AsyncGenerator<LlmEvent> {
    // Nobody waits for prep. It goes on when its model is back, and costs nothing elsewhere meanwhile.
    const isPrep = req.use === 'prep';
    const services = isPrep ? [active.prep].filter(isReady) : inTurn();
    if (services.length === 0) throw new LlmError('No model is configured');
    /** What services took that failed after they had received the request. */
    const lost = { tokensIn: 0, tokensOut: 0 };
    for (const [i, service] of services.entries()) {
      const isLast = i === services.length - 1;
      const meter = new Meter(req);
      const startedAt = Date.now();
      let isAlive = false;
      let isShown = false;
      const trouble = troubles.get(service);
      if (trouble && trouble.inARow > 0) trouble.triedUntil = startedAt + patienceMs;
      try {
        for await (const event of request(service, req, signal, isLast ? undefined : patienceMs)) {
          meter.see(event);
          isAlive = true;
          if (event.type === 'end') {
            const isEmpty = !isPrep && !isShown;
            if (isEmpty) emptyAnswer(service, event.stopReason);
            else if (!isPrep && troubles.delete(service)) announce('model.recovered', service);
            if (isEmpty && !isLast) break;
            const { tokensIn, tokensOut } = event;
            yield { ...event, tokensIn: tokensIn + lost.tokensIn, tokensOut: tokensOut + lost.tokensOut };
            return;
          }
          // Blank space at the beginning is no answer yet.
          isShown ||= event.text.trim() !== '';
          yield isShown ? event : { ...event, text: '' };
        }
        if (isShown || isLast) return;
      } catch (err) {
        if (!(err instanceof LlmError)) {
          // The time of the caller is up, and the next one would fare no better. A visitor who presses stop proves nothing.
          const isTimeUp = (signal.reason as Error | undefined)?.name === 'TimeoutError';
          const waited = Date.now() - startedAt;
          if (!isPrep && !isAlive && isTimeUp && waited > patienceMs / 2) {
            hasFailed(service, new LlmError(TOO_SLOW));
          }
          throw err;
        }
        if (!isPrep) hasFailed(service, err);
        if (isShown || isLast || signal.aborted) {
          throw err.free && lost.tokensIn > 0 ? err.butPaid() : err;
        }
        meter.failed(err);
      }
      const cost = meter.total();
      lost.tokensIn += cost.tokensIn;
      lost.tokensOut += cost.tokensOut;
    }
  }

  /** The limit was reached while the model was reasoning, a filter stepped in, or the model wrote nothing. */
  function emptyAnswer(service: Service, stopReason: string) {
    const detail = stopReason === 'end' ? '' : stopReason === 'length' ? 'length limit reached' : stopReason;
    const err = new LlmError('The model returned an empty answer', detail);
    log.warn('llm returned an empty answer', { model: service.model, stopReason });
    // A filter judges one question, and the next one can be fine.
    if (stopReason !== 'refusal') hasFailed(service, err);
  }

  /** One request to one service. With `patience`, it gives up when there is no sign of life for so long. */
  async function* request(
    service: Service,
    req: LlmRequest,
    signal: AbortSignal,
    patience?: number,
  ): AsyncGenerator<LlmEvent> {
    const { provider, model } = service;
    const use = req.use ?? 'answers';
    const send = provider === 'anthropic' ? streamAnthropic : streamOpenAi;
    const impatient = new AbortController();
    const timer =
      patience === undefined
        ? undefined
        : setTimeout(() => impatient.abort(new LlmError(TOO_SLOW)), patience);
    // The estimate can be half too high for Chinese. For prep it only has to stop a model that never ends.
    const most = req.maxTokens * (use === 'prep' ? 2 : 1.2);
    let visible = 0;
    let generated = 0;
    try {
      const either = AbortSignal.any([signal, impatient.signal]);
      for await (const event of send(service, req, either, timeouts[use])) {
        clearTimeout(timer);
        if (event.type === 'end') {
          yield {
            ...event,
            tokensIn: event.tokensIn || promptTokens(req),
            tokensOut: event.tokensOut || Math.max(generated, Math.ceil(visible)),
          };
          return;
        }
        visible += tokenWeight(event.text);
        const { tokensOut = 0, hidden = 0 } = event as LlmProgress;
        generated = tokensOut + hidden;
        yield event;
        // max_tokens leaves room for reasoning, so the visible part is limited here.
        if (Math.ceil(visible) > most) {
          const tokensOut = Math.max(generated, Math.ceil(visible));
          yield { type: 'end', tokensIn: promptTokens(req), tokensOut, stopReason: 'length' };
          return;
        }
      }
    } catch (err) {
      if (err instanceof LlmError) {
        log.warn('llm request failed', {
          provider,
          model,
          reason: err.message,
          detail: err.detail,
        });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function embed(texts: string[]): Promise<Float32Array[] | null> {
    if (!active.embedding.enabled) return null;
    if (texts.length === 0) return [];
    try {
      return await embedOpenAi(active.embedding, texts, EMBED_TIMEOUT);
    } catch (err) {
      if (err instanceof LlmError) {
        log.warn('embedding failed', {
          model: active.embedding.model,
          reason: err.message,
          detail: err.detail,
        });
      }
      throw err;
    }
  }

  function describe(): AdminLlm {
    const { answers, backups, prep, embedding } = active;
    const { separate } = settings.prep;
    const withFailure = (service: Service) => {
      const { at, error } = troubles.get(service) ?? {};
      return { ...withoutKey(service), failure: at && error ? { at, error } : null };
    };
    return {
      ...withFailure(answers),
      backups: backups.map(withFailure),
      embedding: {
        enabled: embedding.enabled,
        baseUrl: embedding.model ? embedding.baseUrl : '',
        model: embedding.model,
        hasApiKey: embedding.apiKey !== '',
      },
      prep: { separate, ...withoutKey(prep), images: seen?.by === nameOf(prep) ? seen.images : null },
      source: fromDb ? 'db' : answers.provider === 'none' && !embedding.enabled && !separate ? 'none' : 'env',
    };
  }

  /** An omitted key is kept only for the same host: a stored key must not travel to a new address. */
  function nextKey(input: string | undefined, before: Endpoint, storedKey: string, baseUrl: string): string {
    const key = input?.trim();
    if (key && /[\s\p{Cc}]/u.test(key)) {
      throw new HttpError(
        400,
        'bad_request',
        'The API key has a space or a line break in it. Copy it again.',
      );
    }
    if (input) return encryptSecret(config.secret, key!);
    if (input === '' || !before.apiKey) return '';
    return origin(before.baseUrl) === origin(baseUrl) ? storedKey : '';
  }

  function nextService(
    input: Omit<LlmInput, 'backups' | 'embedding' | 'prep'>,
    before: Service,
    stored: Service,
  ): Service {
    const { provider } = input;
    // Another vendor's address and model make no sense here.
    const kept = provider === stored.provider ? stored : NO_SERVICE;
    const baseUrl = checkUrl(input.baseUrl ?? kept.baseUrl);
    const model = (input.model ?? kept.model).trim();
    if (provider === 'openai' && !model) throw new HttpError(400, 'bad_request', 'A model name is required');
    const apiKey = nextKey(input.apiKey, before, stored.apiKey, baseUrl || defaultUrl(provider));
    return { provider, baseUrl, model, apiKey };
  }

  /**
   * Which entry of `known` a backup is, now that it may have changed places or its model. Two models of one vendor can
   * have different keys.
   */
  function sameService(
    known: Service[],
    { provider, baseUrl, model }: Omit<Service, 'apiKey'>,
    place: number,
  ) {
    const host = origin(baseUrl.trim() || defaultUrl(provider));
    const isAtHost = (s?: Service) =>
      s?.provider === provider && origin(s.baseUrl || defaultUrl(s.provider)) === host;
    const atHost = known.filter(isAtHost);
    const there = isAtHost(known[place]) ? known[place] : undefined;
    if (there?.model === model.trim()) return there;
    return atHost.find((s) => s.model === model.trim()) ?? there ?? atHost[0];
  }

  function nextBackups(inputs: NonNullable<LlmInput['backups']>): Service[] {
    if (inputs.length > MAX_BACKUPS) {
      throw new HttpError(400, 'bad_request', `At most ${MAX_BACKUPS} backup models`);
    }
    return inputs.map((input, i) => {
      if (input.provider === 'none')
        throw new HttpError(400, 'bad_request', 'Choose a service for the backup');
      const { baseUrl = '', model = '' } = input;
      const before = sameService(active.backups, { provider: input.provider, baseUrl, model }, i);
      const stored = before && settings.backups[active.backups.indexOf(before)];
      return nextService({ ...input, baseUrl, model }, before ?? NO_SERVICE, stored ?? NO_SERVICE);
    });
  }

  function nextPrep(input: NonNullable<LlmInput['prep']>): Stored['prep'] {
    if (!input.separate) return { ...NO_SERVICE, separate: false };
    const provider = input.provider ?? settings.prep.provider;
    if (provider === 'none') throw new HttpError(400, 'bad_request', 'Choose a service for the prep model');
    return { ...nextService({ ...input, provider }, active.prep, settings.prep), separate: true };
  }

  function configure(input: LlmInput): AdminLlm {
    const service = nextService(input, active.answers, settings);
    const embedding = { ...settings.embedding, ...input.embedding };
    embedding.baseUrl = checkUrl(embedding.baseUrl);
    embedding.model = embedding.model.trim();
    if (embedding.enabled && !embedding.model) {
      throw new HttpError(400, 'bad_request', 'An embedding model is required');
    }
    embedding.apiKey = nextKey(
      input.embedding?.apiKey,
      active.embedding,
      settings.embedding.apiKey,
      embedding.baseUrl ||
        (service.provider === 'openai' ? service.baseUrl || defaultUrl('openai') : OPENAI_URL),
    );
    const next: Stored = {
      ...service,
      backups: input.backups ? nextBackups(input.backups) : settings.backups,
      embedding,
      prep: input.prep ? nextPrep(input.prep) : settings.prep,
    };
    // First, because it can fail, and then everything has to stay as it is.
    save(KV_KEY, next);
    settings = next;
    fromDb = true;
    active = resolve();
    return describe();
  }

  /** The visible answer to a short question, and how long its first word took. */
  async function ask(service: Service, use: 'answers' | 'prep', content: string | LlmPart[]) {
    if (!isReady(service)) throw new LlmError('No model is configured');
    const started = performance.now();
    const question: LlmRequest = {
      use,
      system: 'This is a connection test.',
      messages: [{ role: 'user', content }],
      maxTokens: 64,
    };
    let firstTokenMs: number | undefined;
    let text = '';
    for await (const event of request(service, question, new AbortController().signal)) {
      if (event.type !== 'text' || !event.text) continue;
      firstTokenMs ??= Math.round(performance.now() - started);
      text += event.text;
    }
    if (!text.trim()) throw new LlmError('The model returned an empty answer');
    return { firstTokenMs, sample: text.trim().slice(0, 200) };
  }

  /** Undefined when a passing failure left it open. */
  async function canSeeImages(): Promise<boolean | undefined> {
    const by = nameOf(active.prep);
    const { question, picture, passed } = eyeTest();
    let images: boolean;
    try {
      const { sample } = await ask(active.prep, 'prep', [
        { type: 'image', mime: 'image/png', data: picture },
        { type: 'text', text: question },
      ]);
      images = passed(sample);
    } catch (err) {
      const refused = err instanceof LlmError && (err.refused || /image|vision|multimodal/i.test(err.detail));
      if (!refused) return undefined;
      images = false;
    }
    seen = { by, images };
    save(KV_EYES, seen);
    return images;
  }

  async function test({ use = 'answers', backup }: LlmTestInput = {}): Promise<LlmTestResult> {
    const isPrep = use === 'prep';
    const service = backup === undefined ? active[use] : (active.backups[backup] ?? NO_SERVICE);
    try {
      const result: LlmTestResult = { ok: true };
      if (service.provider !== 'none') {
        Object.assign(result, await ask(service, use, 'Reply with the single word OK.'));
        if (!isPrep && troubles.delete(service)) announce('model.recovered', service);
      } else if (isPrep || backup !== undefined || !active.embedding.enabled) {
        throw new LlmError('No model is configured');
      }
      if (isPrep) result.images = await canSeeImages();
      else if (backup === undefined) await embed(['test']);
      return result;
    } catch (err) {
      return { ok: false, error: explain(err instanceof LlmError ? err : new LlmError('The test failed')) };
    }
  }

  return {
    get ready() {
      return inTurn().length > 0;
    },
    stream,
    crowded,
    embed,
    describe,
    configure,
    test,
  };
}

const TOO_SLOW = 'The model service took too long to answer';

const explain = ({ message, detail }: LlmError) => (detail ? `${message} (${detail})` : message);

function withoutKey({ provider, baseUrl, model, apiKey }: Service) {
  return { provider, baseUrl, model, hasApiKey: apiKey !== '' };
}

const nameOf = ({ provider, baseUrl, model }: Service) => `${provider} ${baseUrl} ${model}`;

function defaultUrl(provider: LlmProviderKind): string {
  if (provider === 'none') return '';
  return provider === 'anthropic' ? ANTHROPIC_URL : OPENAI_URL;
}

function origin(url: string): string {
  return URL.canParse(url) ? new URL(url).origin : '';
}

function checkUrl(input: string): string {
  const url = input.trim();
  if (url === '') return '';
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
    throw new HttpError(400, 'bad_request', 'The model address must start with http:// or https://');
  }
  return url;
}
