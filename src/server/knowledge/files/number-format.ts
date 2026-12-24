/** Shows numbers the way Excel does: "2026/1/5", "¥1,299.00" and "15%" instead of 46027, 1299 and 0.15. */

const CHINESE_MONTH = 'yyyy"年"m"月"';
const CHINESE_DAY = 'm"月"d"日"';
const CHINESE_TIME = '上午/下午h"时"mm"分"';
/**
 * Formats that files name only by number. The dates depend on the language of the computer: 14 is 1/5/2026 or 2026/1/5,
 * so the form that nobody can misread is used. The same goes for currency signs.
 */
const BUILT_IN: Record<number, string> = {
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '#,##0;-#,##0',
  6: '#,##0;-#,##0',
  7: '#,##0.00;-#,##0.00',
  8: '#,##0.00;-#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  14: 'yyyy/m/d',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'yyyy/m/d h:mm',
  27: CHINESE_MONTH,
  28: CHINESE_DAY,
  29: CHINESE_DAY,
  30: 'yyyy/m/d',
  31: 'yyyy"年"m"月"d"日"',
  32: 'h"时"mm"分"',
  33: 'h"时"mm"分"ss"秒"',
  34: CHINESE_TIME,
  35: `${CHINESE_TIME}ss"秒"`,
  36: CHINESE_MONTH,
  37: '#,##0;-#,##0',
  38: '#,##0;-#,##0',
  39: '#,##0.00;-#,##0.00',
  40: '#,##0.00;-#,##0.00',
  41: '#,##0;-#,##0',
  42: '#,##0;-#,##0',
  43: '#,##0.00;-#,##0.00',
  44: '#,##0.00;-#,##0.00',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
  48: '##0.0E+0',
  50: CHINESE_MONTH,
  51: CHINESE_DAY,
  52: CHINESE_MONTH,
  53: CHINESE_DAY,
  54: CHINESE_DAY,
  55: CHINESE_TIME,
  56: `${CHINESE_TIME}ss"秒"`,
  57: CHINESE_MONTH,
  58: CHINESE_DAY,
};

export const builtInFormat = (id: number) => BUILT_IN[id] ?? 'General';

type Token =
  | { type: 'text'; text: string }
  /** A place for a digit: 0, # or ?. */
  | { type: 'digit'; text: string }
  | { type: 'mark'; text: '.' | ',' | '%' }
  | { type: 'exponent'; digits: number; plus: boolean }
  /** A part of a date or time. In brackets it counts on: [h] shows 26 hours. */
  | { type: 'date'; text: string; elapsed: boolean }
  | { type: 'half'; text: string }
  | { type: 'general' };

interface Section {
  tokens: Token[];
  condition: ((value: number) => boolean) | null;
}

const TOKEN =
  /"([^"]*)"|\\(.)|[_*].|\[([^\]]*)\]|(general)|(AM\/PM|A\/P|上午\/下午)|E([+-])(0+)|(yyyy|yy?|e+|m{1,5}|d{1,4}|aaaa?|h{1,2}|s{1,2})|([0#?])|([.,%])|(.)/gisu;
const DAY_MS = 86_400_000;
const MONTHS = 'January February March April May June July August September October November December'.split(
  ' ',
);
const WEEKDAYS = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ');
const MAX_FORMATS = 500;

const parsed = new Map<string, Section[]>();

function sectionsOf(format: string): Section[] {
  let sections = parsed.get(format);
  if (!sections) {
    sections = splitSections(format).map(parseSection);
    if (parsed.size >= MAX_FORMATS) parsed.clear();
    parsed.set(format, sections);
  }
  return sections;
}

/** Positive numbers; negative ones; zero. A semicolon in quotes or brackets does not separate. */
function splitSections(format: string): string[] {
  const sections = [''];
  for (const [piece] of format.slice(0, 255).matchAll(/"[^"]*"|\\.|\[[^\]]*\]|./gsu)) {
    if (piece === ';') sections.push('');
    else sections.push(sections.pop()! + piece);
  }
  return sections.slice(0, 3);
}

function parseSection(section: string): Section {
  const tokens: Token[] = [];
  let condition: Section['condition'] = null;
  const text = (value: string) => void tokens.push({ type: 'text', text: value });
  for (const match of section.matchAll(TOKEN)) {
    const [whole, quoted, escaped, bracket, general, half, sign, exponent, date, digit, mark, other] = match;
    if (quoted !== undefined) text(quoted);
    else if (escaped !== undefined) text(escaped);
    else if (bracket !== undefined) {
      const compare = /^(<=|>=|<>|<|>|=)(-?[\d.]+)$/.exec(bracket);
      if (compare) condition = comparison(compare[1]!, Number(compare[2]));
      else if (/^(h+|m+|s+)$/i.test(bracket)) {
        tokens.push({ type: 'date', text: bracket.toLowerCase(), elapsed: true });
      } else if (bracket.startsWith('$')) text(bracket.slice(1).replace(/-[0-9a-f]*$/i, ''));
      // What is left are colours and ways to write digits.
    } else if (general) tokens.push({ type: 'general' });
    else if (half) tokens.push({ type: 'half', text: half });
    else if (date) tokens.push({ type: 'date', text: date.toLowerCase(), elapsed: false });
    else if (exponent) tokens.push({ type: 'exponent', digits: exponent.length, plus: sign === '+' });
    else if (digit) tokens.push({ type: 'digit', text: digit });
    else if (mark) tokens.push({ type: 'mark', text: mark as '.' });
    else if (other && other !== '@') text(other);
    else if (/^[_*]/.test(whole)) text(whole[0] === '_' ? ' ' : '');
  }
  return { tokens, condition };
}

function comparison(sign: string, limit: number): (value: number) => boolean {
  const tests: Record<string, (value: number) => boolean> = {
    '<': (value) => value < limit,
    '>': (value) => value > limit,
    '=': (value) => value === limit,
    '<=': (value) => value <= limit,
    '>=': (value) => value >= limit,
    '<>': (value) => value !== limit,
  };
  return tests[sign]!;
}

const isDate = ({ tokens }: Section) => tokens.some(({ type }) => type === 'date');

export function formatNumber(value: number, format: string, from1904 = false): string {
  const sections = sectionsOf(format);
  const { section, isBare } = choose(sections, value);
  const { tokens } = section;
  if (isDate(section)) return formatDate(value, tokens, from1904) ?? general(value);
  const shows = tokens.some(({ type }) => type === 'digit' || type === 'general');
  // A section such as "-" for zero. An empty one hides the value.
  if (!shows)
    return tokens
      .map((token) => ('text' in token ? token.text : ''))
      .join('')
      .trim();
  // Fractions such as "# ?/?" are rare and as clear with a decimal point.
  if (tokens.some((token) => token.type === 'text' && token.text === '/')) return general(value);
  const text = fillDigits(Math.abs(value), tokens).trim();
  return value < 0 && !isBare && /[1-9]/.test(text) ? `-${text}` : text;
}

/** `isBare`: the section stands for negative numbers and brings its own sign. */
function choose(sections: Section[], value: number): { section: Section; isBare: boolean } {
  const first = sections[0]!;
  if (sections.some(({ condition }) => condition)) {
    const section = sections.find(({ condition }) => condition?.(value)) ?? sections.at(-1)!;
    return { section, isBare: false };
  }
  if (value < 0 && sections.length > 1) return { section: sections[1]!, isBare: true };
  if (value === 0 && sections.length > 2) return { section: sections[2]!, isBare: false };
  return { section: first, isBare: false };
}

/** As much as a cell without a format shows. Long whole numbers stay whole, because they are usually codes. */
export function general(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  return String(Number(value.toPrecision(Math.abs(value) < 1e11 ? 11 : 15)));
}

function fillDigits(value: number, tokens: Token[]): string {
  const isMark = (token: Token | undefined, mark: string) => token?.type === 'mark' && token.text === mark;
  const exponentAt = tokens.findIndex(({ type }) => type === 'exponent');
  const end = exponentAt < 0 ? tokens.length : exponentAt;
  const pointAt = tokens.findIndex((token) => isMark(token, '.'));
  const point = pointAt < 0 ? end : pointAt;
  const places = [...tokens.keys()].filter((i) => tokens[i]!.type === 'digit' && i < end);
  const wholePlaces = places.filter((i) => i < point);
  const decimalPlaces = places.filter((i) => i > point);

  // Commas between digits group thousands, commas behind them divide by a thousand.
  let scaled = value;
  let isGrouped = false;
  tokens.forEach((token, i) => {
    if (isMark(token, '%')) scaled *= 100;
    if (!isMark(token, ',')) return;
    if (i > wholePlaces[0]! && i < wholePlaces.at(-1)!) isGrouped = true;
    else scaled /= 1000;
  });
  let power = 0;
  if (exponentAt >= 0 && scaled > 0) {
    power = Math.floor(Math.log10(scaled));
    scaled /= 10 ** power;
  }
  const [whole = '', decimals = ''] = round(scaled, decimalPlaces.length).split('.');

  const left = whole === '0' ? [] : [...whole];
  let used = 0;
  const nextDigit = (place: string): string => {
    const digit = left.pop() ?? (place === '0' ? '0' : '');
    if (digit) used++;
    return isGrouped && digit && used > 1 && used % 3 === 1 ? `${digit},` : digit;
  };
  const remaining = (): string => {
    let out = '';
    while (left.length > 0) out = nextDigit('') + out;
    return out;
  };
  // "#" and "?" show a decimal only when it says something.
  let shown = decimals.length;
  const placeOf = (n: number) => tokens[decimalPlaces[n]!] as Extract<Token, { type: 'digit' }>;
  while (shown > 0 && decimals[shown - 1] === '0' && placeOf(shown - 1).text !== '0') shown--;

  let out = '';
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i]!;
    let piece = '';
    if (token.type === 'text') piece = token.text;
    else if (token.type === 'general') piece = general(value);
    else if (token.type === 'exponent') {
      const sign = power < 0 ? '-' : token.plus ? '+' : '';
      piece = `E${sign}${String(Math.abs(power)).padStart(token.digits, '0')}`;
    } else if (isMark(token, '%')) piece = '%';
    else if (i === pointAt) {
      if (shown > 0 || decimalPlaces.length === 0) piece = '.';
      // ".5" has no place for the digits before the point.
      if (wholePlaces.length === 0) piece = remaining() + piece;
    } else if (token.type === 'digit' && i < point) {
      piece = nextDigit(token.text);
      if (i === wholePlaces[0]) piece = remaining() + piece;
    } else if (token.type === 'digit' && i < end) {
      const n = decimalPlaces.indexOf(i);
      if (n < shown) piece = decimals[n] ?? '';
    }
    out = piece + out;
  }
  return out;
}

/** Excel rounds the decimal number that it shows, 1.005 to 1.01, not the binary one behind it. */
function round(value: number, decimals: number): string {
  const digits = Math.min(decimals, 20);
  const shifted = Math.round(Number(`${Number(value.toPrecision(15))}e${digits}`));
  if (!Number.isSafeInteger(shifted)) return value >= 1e21 ? '' : value.toFixed(digits);
  const text = String(shifted).padStart(digits + 1, '0');
  return digits > 0 ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text;
}

/** Null for a number that is no date. */
function formatDate(serial: number, tokens: Token[], from1904: boolean): string | null {
  if (!(serial >= 0 && serial < 2_958_466)) return null;
  const showsFractions = tokens.some(({ type }) => type === 'digit');
  const seconds = showsFractions ? serial * 86_400 : Math.round(serial * 86_400);
  // Day 60 is 29 February 1900, which never was; Excel keeps the mistake of an older program.
  const days = from1904 ? 1462 : serial < 60 ? 1 : 0;
  const date = new Date(Date.UTC(1899, 11, 30) + days * DAY_MS + Math.round(seconds * 1000));
  const isHalf = tokens.some(({ type }) => type === 'half');
  const parts = tokens.filter((token): token is Extract<Token, { type: 'date' }> => token.type === 'date');

  const show = (token: Extract<Token, { type: 'date' }>): string => {
    const { text, elapsed } = token;
    const pad = (n: number) => String(n).padStart(Math.min(text.length, 2), '0');
    if (elapsed) {
      const unit = { h: 3600, m: 60, s: 1 }[text[0] as 'h']!;
      return String(Math.floor(Math.round(seconds) / unit)).padStart(text.length, '0');
    }
    switch (text[0]) {
      case 'y':
      case 'e':
        return text === 'yy' ? String(date.getUTCFullYear()).slice(-2) : String(date.getUTCFullYear());
      case 'd':
        if (text.length > 2) return WEEKDAYS[date.getUTCDay()]!.slice(0, text.length === 3 ? 3 : undefined);
        return pad(date.getUTCDate());
      case 'a':
        return (text.length > 3 ? '星期' : '周') + '日一二三四五六'[date.getUTCDay()];
      case 'h':
        return pad(isHalf ? date.getUTCHours() % 12 || 12 : date.getUTCHours());
      case 's':
        return pad(date.getUTCSeconds());
      default: {
        // "m" is a minute next to hours or seconds, otherwise a month.
        const i = parts.indexOf(token);
        if (parts[i - 1]?.text[0] === 'h' || parts[i + 1]?.text[0] === 's') return pad(date.getUTCMinutes());
        const month = date.getUTCMonth();
        if (text.length === 5) return MONTHS[month]![0]!;
        return text.length > 2 ? MONTHS[month]!.slice(0, text.length === 3 ? 3 : undefined) : pad(month + 1);
      }
    }
  };

  const milliseconds = [...String(date.getUTCMilliseconds()).padStart(3, '0')];
  return tokens
    .map((token) => {
      if (token.type === 'date') return show(token);
      if (token.type === 'half') {
        const [morning, afternoon] = token.text.split('/');
        return date.getUTCHours() < 12 ? morning! : afternoon!;
      }
      if (token.type === 'digit') return milliseconds.shift() ?? '';
      return 'text' in token ? token.text : '';
    })
    .join('')
    .trim();
}
