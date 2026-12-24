import { DEFAULT_SETTINGS, type DeepPartial, type SiteSettings } from '../shared/api.ts';
import { HttpError } from './contracts.ts';

/** Turns untrusted input into a stored value, or throws. `path` names the field in the error message. */
type Field<T> = (value: unknown, path: string) => T;

const invalid = (path: string, expected: string) =>
  new HttpError(400, 'bad_request', `${path} must be ${expected}`);

const text =
  (max: number): Field<string> =>
  (value, path) => {
    if (typeof value !== 'string') throw invalid(path, 'text');
    return value.trim().slice(0, max);
  };

const integer =
  (min: number, max: number): Field<number> =>
  (value, path) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(path, 'a number');
    return Math.min(max, Math.max(min, Math.round(value)));
  };

const flag: Field<boolean> = (value, path) => {
  if (typeof value !== 'boolean') throw invalid(path, 'true or false');
  return value;
};

const oneOf =
  <T extends string>(...allowed: T[]): Field<T> =>
  (value, path) => {
    if (!allowed.includes(value as T)) throw invalid(path, `one of ${allowed.join(', ')}`);
    return value as T;
  };

/** Empty items are dropped, so that a blank line in a form is not an error. */
const list =
  <T>(max: number, item: Field<T>): Field<T[]> =>
  (value, path) => {
    if (!Array.isArray(value)) throw invalid(path, 'a list');
    return value
      .slice(0, max)
      .map((entry, i) => item(entry, `${path}[${i}]`))
      .filter((entry) => entry !== '');
  };

const accent: Field<string> = (value, path) => {
  const colour = text(20)(value, path).toLowerCase();
  if (colour === '' || colour === 'auto') return 'auto';
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(colour)) throw invalid(path, '"auto" or a colour like #0a7cff');
  return colour;
};

const httpUrl: Field<string> = (value, path) => {
  const url = text(2000)(value, path);
  if (url === '') return '';
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw invalid(path, 'an http or https URL');
  return new URL(url).href;
};

const webOrigin: Field<string> = (value, path) => {
  const url = httpUrl(value, path);
  return url && new URL(url).origin;
};

/** Accepts "/docs/**", "docs/**" and a full URL pasted from the address bar. */
const pathGlob: Field<string> = (value, path) => {
  const glob = text(300)(value, path).replace(/^https?:\/\/[^/]+/i, '');
  return glob === '' || /^[/*]/.test(glob) ? glob : `/${glob}`;
};

const pinned: Field<{ pattern: string; questions: string[] }> = (value, path) => {
  const input = object(value, path);
  return {
    pattern: pathGlob(input.pattern, `${path}.pattern`),
    questions: list(10, text(200))(input.questions, `${path}.questions`),
  };
};

const wechatAppId: Field<string> = (value, path) => {
  const id = text(40)(value, path).toLowerCase();
  if (id !== '' && !/^wx[0-9a-f]{16}$/.test(id)) throw invalid(path, 'an AppID like wx0123456789abcdef');
  return id;
};

const timeZone: Field<string> = (value, path) => {
  const zone = text(60)(value, path);
  if (zone === '') return '';
  // Intl also takes offsets such as "+08:00", which are no names and know no summer time.
  if (!/^[a-z]/i.test(zone) || !isTimeZone(zone)) throw invalid(path, 'a time zone like America/New_York');
  return zone;
};

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

type Fields<T> = { [K in keyof T]: Field<T[K]> | Fields<T[K]> };

const FIELDS: Fields<SiteSettings> = {
  appearance: {
    title: text(60),
    subtitle: text(120),
    welcome: text(500),
    accent,
    theme: oneOf('auto', 'light', 'dark'),
    position: oneOf('right', 'left'),
    offsetX: integer(0, 400),
    offsetY: integer(0, 400),
    launcher: oneOf('bubble', 'bar'),
    launcherLabel: text(40),
    view: oneOf('small', 'wide', 'side'),
    lang: oneOf('auto', 'zh', 'en'),
    disclosure: text(160),
    showBranding: flag,
  },
  behavior: {
    autoLearn: flag,
    selectionAsk: flag,
    proactive: flag,
    hideOn: list(50, pathGlob),
    pinned: list(100, pinned),
    starters: list(20, text(200)),
    instructions: text(4000),
    timeZone,
    handoff: { enabled: flag, text: text(200), url: httpUrl, live: flag },
    leads: { enabled: flag, text: text(200) },
    webhookUrl: httpUrl,
    weekly: flag,
    autoPrep: flag,
    sources: list(20, webOrigin),
    reading: { include: list(50, pathGlob), exclude: list(50, pathGlob), urls: list(200, httpUrl) },
  },
  limits: {
    maxQuestionChars: integer(20, 4000),
    perSessionPerMinute: integer(1, 120),
    perIpPerMinute: integer(1, 1000),
    perIpPerDay: integer(1, 100_000),
    perSiteDailyQuestions: integer(0, 10_000_000),
    dailyTokenBudget: integer(0, 10_000_000_000),
    maxAnswerTokens: integer(100, 8000),
    dailyPrepTokens: integer(0, 10_000_000_000),
    pow: oneOf('off', 'auto', 'always'),
  },
  channels: { page: flag, wechat: list(20, wechatAppId) },
  privacy: { retentionDays: integer(1, 3650), redactPii: flag },
};

type Tree = Record<string, unknown>;

function object(value: unknown, path: string): Tree {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(path, 'an object');
  return value as Tree;
}

function clean(fields: Tree, value: unknown, path: string): Tree {
  const input = object(value, path);
  const result: Tree = {};
  // Iterating over the known fields also drops unknown ones, including "__proto__".
  for (const [key, field] of Object.entries(fields)) {
    if (!Object.hasOwn(input, key) || input[key] === undefined) continue;
    const at = `${path}.${key}`;
    result[key] =
      typeof field === 'function'
        ? (field as Field<unknown>)(input[key], at)
        : clean(field as Tree, input[key], at);
  }
  return result;
}

const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Objects merge key by key; lists and scalars replace. */
function merge(base: Tree, over: Tree): Tree {
  const result = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = base[key];
    result[key] = isTree(current) && isTree(value) ? merge(current, value) : value;
  }
  return result;
}

/** Validates a change and applies it to what is stored. Only explicit choices are stored, so defaults can evolve. */
export function applySettings(stored: DeepPartial<SiteSettings>, change: unknown): DeepPartial<SiteSettings> {
  return merge(
    stored as Tree,
    clean(FIELDS as unknown as Tree, change, 'settings'),
  ) as DeepPartial<SiteSettings>;
}

export function withDefaults(stored: DeepPartial<SiteSettings>): SiteSettings {
  return merge(DEFAULT_SETTINGS as unknown as Tree, stored as Tree) as unknown as SiteSettings;
}
