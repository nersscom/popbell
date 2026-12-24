/**
 * What an add-on can change. This server runs completely without one: every hook is optional, and without it everything
 * goes its usual way. A hook that throws is logged and counts as absent, so an add-on cannot take answers away.
 */
import { setTimeout as pause } from 'node:timers/promises';
import type { Hono } from 'hono';
import type { BootResponse } from '../../shared/api.ts';
import type { FaqHit, HttpError, Logger, Services, Site } from '../contracts.ts';
import { isPassing } from '../db/retries.ts';
import type { AnswerHooks, Heard, Said } from './answers.ts';
import type { PeopleHooks, StaffText } from './people.ts';

export interface Extension {
  /** For the log and GET /admin/api/me. */
  name: string;
  /** False, for example without a valid licence: then only `routes` and `console` are used, and no other hook. */
  isActive(): boolean;
  answers?: AnswerHooks | undefined;
  people?: PeopleHooks | undefined;
  /** Words and languages of the window. Never calls a model. */
  boot?(site: Site, tag: string): Pick<BootResponse, 'words' | 'languages'>;
  /**
   * What the owner has written for visitors, such as suggested questions, in the language of one of them. Null for a text that has
   * no translation yet. Null instead of the list: they are fine as they are. Never waits for a model.
   */
  texts?(site: Site, tag: string, texts: readonly string[]): (string | null)[] | null;
  /**
   * More routes below /admin/api. They run behind the same sign-in, CSRF check, rate limits, activity record and roles as our own.
   * Each is registered with a method and its whole path, without "*", optional parts or patterns, and needs an entry in `duties`. A
   * route without one is refused, and so is one that could answer for a route of ours. Middleware is refused as well.
   */
  routes?(app: Hono): void;
  /** By method and path, such as "PATCH /sites/:id/words". */
  duties?: Record<string, AddedDuty>;
  /** More chapters for AI agents, in Markdown. They follow ours at /agent.md and /agent.zh.md while the add-on is active. */
  guide?: { en: string; zh: string };
  /** Script for the console, served at /admin/extension.js. */
  console?: { script: Buffer };
  /** Hourly, together with our own maintenance. */
  tidy?(now: number): void;
  close?(): Promise<void>;
}

/** Handed to the add-on, which is a bundle of its own and must not bring second copies of these. */
export interface ExtensionHost extends Omit<Services, 'extension'> {
  HttpError: typeof HttpError;
}

/**
 * "read": everybody who is signed in. "live": whoever talks to visitors. "knowledge": owners and editors. "manage": owners.
 * "owner": owners who are signed in themselves, never an API key.
 */
export type AddedDuty = 'knowledge' | 'manage' | 'live' | 'read' | 'owner';

/** What dist/enterprise/server.js exports. It is loaded only when `version` is ours. */
export interface ExtensionModule {
  version: string;
  create(host: ExtensionHost): Extension | Promise<Extension>;
}

/** An add-on must not keep the server from stopping. */
const CLOSE_WAIT_MS = 3_000;

/**
 * The add-on as the rest of the server gets it, which can then call every hook without a second thought: they are there only while
 * the add-on is active, and one that throws is logged and gives what the server would do without it.
 */
export function guarded(extension: Extension, log: Logger): Extension {
  const failed = (hook: string, err: unknown) =>
    log.error('a hook of the add-on failed', {
      extension: extension.name,
      hook,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });

  /** `instead` can throw again what must not be passed over. */
  function safely<A extends unknown[], R>(
    hook: string,
    call: (...args: A) => R,
    instead: (args: A, err: unknown) => Awaited<R>,
  ): (...args: A) => R {
    const recover = (args: A, err: unknown) => {
      const value = instead(args, err);
      failed(hook, err);
      return value;
    };
    return (...args) => {
      try {
        const result = call(...args);
        return result instanceof Promise ? (result.catch((err) => recover(args, err)) as R) : result;
      } catch (err) {
        return recover(args, err) as R;
      }
    };
  }

  const isActive = safely(
    'isActive',
    () => extension.isActive() === true,
    () => false,
  );
  const { answers, people } = extension;

  const heardBy = (heard: Heard): Heard => ({
    ...heard,
    sayFaq: safely<[FaqHit], Promise<Said | null>>(
      'sayFaq',
      async (faq) => heard.sayFaq(faq),
      () => null,
    ),
    // An answer that nobody has checked is never shown.
    review: safely(
      'review',
      (text, material) => heard.review(text, material),
      () => ({ faults: ['The check itself failed.'] }),
    ),
    original: safely<[string, boolean], Promise<Said>>(
      'original',
      async (text, translate) => heard.original(text, translate),
      ([text]) => ({ text }),
    ),
  });
  const guardedAnswers: AnswerHooks | undefined = answers && {
    async hear(input) {
      try {
        const heard = await answers.hear(input);
        return heard && heardBy(heard);
      } catch (err) {
        // The visitor pressed stop, or the server is stopping.
        if (!input.signal.aborted) failed('hear', err);
        return null;
      }
    },
    ...(answers.stored && {
      stored: safely(
        'stored',
        (input) => answers.stored!(input),
        (_, err) => {
          // A full disk: the whole answer is stored again later, and this with it.
          if (isPassing(err)) throw err;
        },
      ),
    }),
    ...(answers.tried && {
      tried: safely(
        'tried',
        (heard, said) => answers.tried!(heard, said),
        () => undefined,
      ),
    }),
  };
  /**
   * A hook that is given a list gives it back changed, so without it the list stays as it is. Null from `staffWrites` would send a
   * reply in a language the visitor may not read, and nobody would know. The others give null.
   */
  const insteadOf = (hook: string, args: unknown[]): unknown => {
    if (hook === 'staffWrites') return { state: 'failed', faults: ['unavailable'] } satisfies StaffText;
    return args.find(Array.isArray) ?? null;
  };
  const guardedPeople =
    people &&
    new Proxy(people, {
      get(target, key) {
        const hook: unknown = Reflect.get(target, key);
        if (typeof hook !== 'function') return hook;
        return safely(
          String(key),
          (...args: unknown[]) => hook.apply(target, args) as unknown,
          (args) => insteadOf(String(key), args),
        );
      },
    });

  return {
    name: extension.name,
    isActive,
    get answers() {
      return isActive() ? guardedAnswers : undefined;
    },
    get people() {
      return isActive() ? guardedPeople : undefined;
    },
    get boot() {
      if (!extension.boot || !isActive()) return undefined;
      return safely(
        'boot',
        (site: Site, tag: string) => extension.boot!(site, tag),
        () => ({}),
      );
    },
    get texts() {
      if (!extension.texts || !isActive()) return undefined;
      return safely(
        'texts',
        (site: Site, tag: string, texts: readonly string[]) => extension.texts!(site, tag, texts),
        () => null,
      );
    },
    get tidy() {
      if (!extension.tidy || !isActive()) return undefined;
      return safely(
        'tidy',
        (now: number) => extension.tidy!(now),
        () => {},
      );
    },
    ...(extension.routes && {
      routes: safely(
        'routes',
        (app) => extension.routes!(app),
        () => {},
      ),
    }),
    ...(extension.duties && { duties: extension.duties }),
    get guide() {
      return isActive() ? extension.guide : undefined;
    },
    ...(extension.console && { console: extension.console }),
    async close() {
      const tooLong = pause(CLOSE_WAIT_MS, undefined, { ref: false });
      await Promise.race([extension.close?.(), tooLong]);
    },
  };
}
