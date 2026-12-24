/**
 * The languages that a visitor's window or question can name. Codes are BCP 47. Nothing outside this list ever gets into a prompt,
 * a path or an attribute: unknown codes become null.
 */
export interface Language {
  code: string;
  /** For prompts. */
  english: string;
  /** For people: the language's own name. */
  name: string;
  dir: 'ltr' | 'rtl';
}

const language = (code: string, english: string, name: string): Language => ({
  code,
  english,
  name,
  dir: code === 'ar' || code === 'he' ? 'rtl' : 'ltr',
});

export const LANGUAGES: readonly Language[] = [
  language('zh-Hans', 'Simplified Chinese', '简体中文'),
  language('en', 'English', 'English'),
  language('zh-Hant', 'Traditional Chinese', '繁體中文'),
  language('ja', 'Japanese', '日本語'),
  language('ko', 'Korean', '한국어'),
  language('es', 'Spanish', 'Español'),
  language('pt-BR', 'Brazilian Portuguese', 'Português (Brasil)'),
  language('fr', 'French', 'Français'),
  language('de', 'German', 'Deutsch'),
  language('it', 'Italian', 'Italiano'),
  language('nl', 'Dutch', 'Nederlands'),
  language('pl', 'Polish', 'Polski'),
  language('ru', 'Russian', 'Русский'),
  language('uk', 'Ukrainian', 'Українська'),
  language('tr', 'Turkish', 'Türkçe'),
  language('ar', 'Arabic', 'العربية'),
  language('he', 'Hebrew', 'עברית'),
  language('vi', 'Vietnamese', 'Tiếng Việt'),
  language('th', 'Thai', 'ไทย'),
  language('id', 'Indonesian', 'Bahasa Indonesia'),
];

const BY_CODE = new Map(LANGUAGES.map((entry) => [entry.code.toLowerCase(), entry]));
const TRADITIONAL = /^zh-(?:.*-)?(?:hant|tw|hk|mo)\b/;
const OLD_CODES = new Map([
  ['iw', 'he'],
  ['in', 'id'],
  ['pt', 'pt-br'],
  ['zh', 'zh-hans'],
]);

/** The entry for a tag such as "zh-TW", "pt" or "EN-us", or null. */
export function languageOfTag(tag: unknown): Language | null {
  if (typeof tag !== 'string' || tag.length > 35) return null;
  const clean = tag.trim().toLowerCase().replaceAll('_', '-');
  if (TRADITIONAL.test(clean)) return BY_CODE.get('zh-hant')!;
  const primary = clean.split('-')[0]!;
  return BY_CODE.get(clean) ?? BY_CODE.get(OLD_CODES.get(primary) ?? primary) ?? null;
}

/** The same text in the language of the other side. */
export interface Translation {
  /** Code from LANGUAGES. */
  lang: string;
  text: string;
  /**
   * "ok": numbers, prices, names and addresses agree with the original. "doubt": they do, but the text holds a "not" or
   * "only", which no program can check. "failed": they do not agree, or the model gave nothing; `text` is then "".
   */
  state: 'ok' | 'doubt' | 'failed';
}
