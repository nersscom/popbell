/**
 * Media queries ask about the window, which does not become narrower when the panel stands beside the page. So that
 * the page still uses the layout it has for its new width, each width in a query grows by that of the panel.
 */

/** `(min-width: 60em)` becomes `(min-width: calc(60em + width))`, and so on for every way to write it. */
export function widenQuery(query: string, width: string): string {
  let out = '';
  let from = 0;
  for (let open = query.indexOf('('); open >= 0; open = query.indexOf('(', from)) {
    let end = open + 1;
    for (let depth = 1; end < query.length && depth; end++) {
      if (query[end] === '(') depth++;
      else if (query[end] === ')') depth--;
    }
    out += `${query.slice(from, open)}(${widenPart(query.slice(open + 1, end - 1), width)})`;
    from = end;
  }
  return out + query.slice(from);
}

function widenPart(part: string, width: string): string {
  const add = (length: string) => `calc(${length.trim()} + ${width})`;
  const [, name, length] = /^(\s*(?:min-|max-)?width\s*:\s*)([\s\S]+)$/.exec(part) ?? [];
  if (length) return name + add(length);
  // (width >= 60em), (40em <= width < 60em)
  const pieces = part.split(/(\s*[<>=]+\s*)/);
  if (pieces.length > 1 && pieces.some((piece) => piece.trim() === 'width'))
    return pieces.map((piece, i) => (i % 2 || piece.trim() === 'width' ? piece : add(piece))).join('');
  return widenQuery(part, width);
}

export interface MediaShift {
  /** Changes the queries that are not changed yet. True when there were any. */
  apply(): boolean;
  /** Style sheets inside others may have arrived. */
  recheck(): void;
  restore(): void;
}

export function createMediaShift(width: string): MediaShift {
  /** The queries as they were, and as they are now. */
  const before = new Map<MediaList, [string, string]>();
  /** Number of rules by style sheet, to notice those that scripts add. */
  let seen = new Map<CSSStyleSheet, number>();
  // An old browser would make "not all" of the query, which switches the rules off.
  const canCalculate = matchMedia(`(min-width: calc(1px + ${width}))`).matches;

  const shift = (media: MediaList) => {
    const text = media.mediaText;
    if (!text.includes('width') || before.has(media)) return;
    const next = widenQuery(text, width);
    if (next === text) return;
    media.mediaText = next;
    before.set(media, [text, media.mediaText]);
  };
  const read = (sheet: CSSStyleSheet) => {
    try {
      const { length } = sheet.cssRules;
      if (seen.get(sheet) === length) return;
      seen.set(sheet, length);
      shift(sheet.media);
      walk(sheet.cssRules);
    } catch {
      // From another origin: the browser does not let anyone look inside. Those rules stay as they are.
    }
  };
  const walk = (rules: CSSRuleList) => {
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as Partial<CSSMediaRule & CSSImportRule>;
      if (rule.media) shift(rule.media);
      if (rule.styleSheet) read(rule.styleSheet);
      if (rule.cssRules?.length) walk(rule.cssRules);
    }
  };

  return {
    apply() {
      if (!canCalculate) return false;
      const known = before.size;
      for (const sheet of Array.from(document.styleSheets)) read(sheet);
      for (const sheet of document.adoptedStyleSheets ?? []) read(sheet);
      return before.size > known;
    },
    recheck: () => seen.clear(),
    restore() {
      // The page may have switched a style sheet in the meantime.
      for (const [media, [text, ours]] of before) if (media.mediaText === ours) media.mediaText = text;
      before.clear();
      seen = new Map();
    },
  };
}
