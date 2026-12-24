import { at, attr, childrenOf, isOn, parseXml, type Xml } from './xml.ts';

/** The numbers in front of paragraphs. Word stores only the rules for them, so they have to be counted. */
export interface Numbering {
  /** The label of the next paragraph in this list, such as "1.", "（二）" or "第三章". "-" for bullets. */
  next(listId: string, level: number): string;
}

interface Level {
  start: number;
  format: string;
  /** Such as "%1.%2". */
  pattern: string;
  /** All numbers as 1, 2, 3, whatever the levels above use. */
  isPlain: boolean;
}

const MAX_LEVEL = 8;
const DIGITS = '〇一二三四五六七八九';
const FORMAL_DIGITS = '零壹贰叁肆伍陆柒捌玖';
const STEMS = '甲乙丙丁戊己庚辛壬癸';
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥';

export function readNumbering(xml: string | null): Numbering {
  const root = xml ? parseXml(xml) : undefined;
  const definitions = new Map(
    childrenOf(root, 'abstractNum').map((element) => [attr(element, 'abstractNumId'), readLevels(element)]),
  );
  const lists = new Map(
    childrenOf(root, 'num').map((element) => {
      const id = attr(at(element, 'abstractNumId'), 'val');
      const levels = new Map(definitions.get(id));
      const restarts = new Map<number, number>();
      for (const change of childrenOf(element, 'lvlOverride')) {
        const level = Number(attr(change, 'ilvl'));
        for (const [n, own] of readLevels(change)) levels.set(n, own);
        const start = attr(at(change, 'startOverride'), 'val');
        if (start !== undefined) restarts.set(level, Number(start));
      }
      return [attr(element, 'numId')!, { id, levels, restarts }];
    }),
  );
  /** Lists with one definition count on together. */
  const counts = new Map<string | undefined, (number | undefined)[]>();
  const begun = new Set<string>();

  return {
    next(listId, wanted) {
      const list = lists.get(listId);
      const level = Math.min(Math.max(wanted, 0), MAX_LEVEL);
      const rule = list?.levels.get(level);
      if (!list || !rule) return '';
      const count = counts.get(list.id) ?? [];
      counts.set(list.id, count);
      if (!begun.has(listId)) {
        begun.add(listId);
        for (const [n, start] of list.restarts) count[n] = start - 1;
      }
      count[level] = (count[level] ?? rule.start - 1) + 1;
      count.length = level + 1;
      if (rule.format === 'bullet') return '-';
      return rule.pattern.replace(/%([1-9])/g, (_, digit) => {
        const n = Number(digit) - 1;
        const { start, format } = list.levels.get(n) ?? { start: 1, format: 'decimal' };
        return numeral(count[n] ?? start, rule.isPlain ? 'decimal' : format);
      });
    },
  };
}

function readLevels(element: Xml): Map<number, Level> {
  return new Map(
    childrenOf(element, 'lvl').map((level) => [
      Number(attr(level, 'ilvl')),
      {
        start: Number(attr(at(level, 'start'), 'val') ?? 1),
        format: attr(at(level, 'numFmt'), 'val') ?? 'decimal',
        pattern: attr(at(level, 'lvlText'), 'val') ?? '',
        isPlain: isOn(at(level, 'isLgl')),
      },
    ]),
  );
}

export function numeral(n: number, format: string): string {
  switch (format) {
    case 'none':
      return '';
    case 'decimalZero':
      return String(n).padStart(2, '0');
    case 'lowerLetter':
      return letters(n);
    case 'upperLetter':
      return letters(n).toUpperCase();
    case 'lowerRoman':
      return roman(n);
    case 'upperRoman':
      return roman(n).toUpperCase();
    case 'decimalEnclosedCircle':
    case 'decimalEnclosedCircleChinese':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x245f + n) : `(${n})`;
    case 'ideographDigital':
    case 'japaneseDigitalTenThousand':
    case 'chineseCounting':
    case 'chineseCountingThousand':
    case 'taiwaneseCounting':
    case 'taiwaneseCountingThousand':
    case 'japaneseCounting':
      return chinese(n, DIGITS, '十百千');
    case 'chineseLegalSimplified':
    case 'ideographLegalTraditional':
      return chinese(n, FORMAL_DIGITS, '拾佰仟');
    case 'ideographTraditional':
      return STEMS[n - 1] ?? String(n);
    case 'ideographZodiac':
      return BRANCHES[n - 1] ?? String(n);
    default:
      return String(n);
  }
}

/** 1 → a, 27 → aa, 28 → bb: Word repeats the letter. */
const letters = (n: number) =>
  n >= 1 && n <= 780 ? String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26)) : String(n);

function roman(n: number): string {
  if (!(n >= 1 && n < 4000)) return String(n);
  const steps: [number, string][] = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let left = n;
  let out = '';
  for (const [value, sign] of steps) {
    while (left >= value) {
      out += sign;
      left -= value;
    }
  }
  return out;
}

/** 12 → 十二, 105 → 一百〇五. */
function chinese(n: number, digits: string, units: string): string {
  if (!(n >= 1 && n < 10_000)) return String(n);
  const places = [...String(n)].map(Number);
  let out = '';
  places.forEach((digit, i) => {
    const power = places.length - 1 - i;
    if (digit > 0) out += digits[digit]! + (power > 0 ? units[power - 1] : '');
    else if (places.slice(i).some(Boolean) && !out.endsWith(digits[0]!)) out += digits[0];
  });
  return n >= 10 && n < 20 && digits === DIGITS ? out.slice(1) : out;
}
