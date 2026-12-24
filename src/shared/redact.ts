// Digits may be grouped with single spaces, dots or dashes, but never run on into a longer number.
const START = String.raw`(?<![\d+]|\d[.\-])`;
const END = String.raw`(?!\d|[.\-]\d)`;

export const EMAIL = /[\w.+-]{1,64}@[a-z\d-]{1,63}(?:\.[a-z\d-]{1,63}){1,4}/gi;
const CN_ID = new RegExp(
  `${START}[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx]${END}`,
  'g',
);
// Card networks start with 3 to 6 or 9, order numbers mostly with the year.
const CARD = new RegExp(`${START}[3-69](?:[ -]?\\d){13,18}${END}`, 'g');
export const PHONES = [
  // Mainland China mobile, with or without +86 or 0086, and with the extension of a delivery number.
  new RegExp(
    `(?<!\\d)(?:(?:\\+|00)?86[ -]?)?1[3-9]\\d(?:[ -]?\\d{4}[ -]?\\d{4}|\\.\\d{4}\\.\\d{4})(?:-\\d{1,4})?${END}`,
    'g',
  ),
  // Mainland China landline. 400 and 800 service numbers belong to businesses and stay.
  new RegExp(`${START}(?:0\\d{2,3}[-.]?|0086[ -]?\\d{2,3}[ -]?)\\d{7,8}${END}`, 'g'),
  // International and North American notation, again without service numbers.
  new RegExp(`\\+\\d{1,3}(?:[ .-]?\\(?\\d{1,4}\\)?){2,5}${END}`, 'g'),
  new RegExp(`${START}\\(?(?!400|8[0-8]{2})[2-9]\\d{2}\\)?[ .-][2-9]\\d{2}[ .-]\\d{4}${END}`, 'g'),
];

type Rule = [pattern: RegExp, label: string, isReal?: (match: string) => boolean];
const RULES: Rule[] = [
  [EMAIL, '[email]'],
  [CN_ID, '[id]'],
  [CARD, '[card]', passesLuhn],
  ...PHONES.map((phone): Rule => [phone, '[phone]']),
];

/** Masks email addresses, phone numbers, bank cards and Chinese ID numbers. Prices, dates and order numbers stay. */
export const redactPii = (text: string): string => markPii(text, (label) => label);

/** The same with a mark of the caller's choice for each of them, for a text in which they are put back later. */
export function markPii(text: string, name: (label: string, value: string) => string): string {
  let out = text;
  // Searched instead of the text. Both have the same length, so positions agree.
  let plain = halfWidth(text);
  for (const [pattern, label, isReal = () => true] of RULES) {
    const found = [...plain.matchAll(pattern)].filter(([match]) => isReal(match));
    if (found.length === 0) continue;
    const labels = found.map(({ index, 0: match }) => name(label, out.slice(index, index + match.length)));
    const mask = (from: string) => {
      let end = 0;
      const kept = found.map(({ index, 0: match }, i) => {
        const before = from.slice(end, index);
        end = index + match.length;
        return before + labels[i];
      });
      return kept.join('') + from.slice(end);
    };
    out = mask(out);
    plain = mask(plain);
  }
  return out;
}

/** Masks personal data in the path of an address: /u/john@example.com becomes /u/[email]. */
export function redactPath(href: string): string {
  if (!URL.canParse(href)) return href;
  const url = new URL(href);
  const parts = url.pathname.split('/');
  const clean = parts.map((part) => {
    const text = decode(part);
    const masked = redactPii(text);
    return masked === text ? part : encodeURIComponent(masked);
  });
  if (clean.every((part, i) => part === parts[i])) return href;
  url.pathname = clean.join('/').replace(/%5B(email|id|card|phone)%5D/g, '[$1]');
  return url.href;
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Full-width letters, digits and signs, wide spaces and typographic dashes as their ASCII forms, one for one. */
export function halfWidth(text: string): string {
  return text
    .replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[\u00a0\u2002-\u200a\u202f\u3000]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-');
}

function passesLuhn(input: string): boolean {
  const digits = input.replace(/\D/g, '');
  if (/^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits.at(-1 - i));
    const value = i % 2 ? digit * 2 : digit;
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}
