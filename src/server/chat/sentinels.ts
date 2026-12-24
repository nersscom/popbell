/** Markers the model writes for the server. They are cut out of the stream and never reach a visitor. */
export const NO_ANSWER = '<<NO_ANSWER>>';
export const OFF_TOPIC = '<<OFF_TOPIC>>';
export const FOLLOWUPS = '<<FOLLOWUPS>>';

const NAMES = ['NOANSWER', 'OFFTOPIC', 'FOLLOWUPS'] as const;
type Name = (typeof NAMES)[number];

/** Smaller models vary the spelling: "<NO ANSWER>", "<< follow-ups >>". */
const MARKER = /<{1,3}\s{0,8}(no[ _-]?answer|off[ _-]?topic|follow[ _-]?ups?)\s{0,8}>{1,3}/i;
const MARKER_START = /<{1,3}\s{0,8}([a-z][a-z _-]{0,16})?\s{0,8}>{0,2}$/i;

export const untilMarker = (text: string) => text.split(MARKER, 1)[0]!;

/** "[1]", "[^1]", "[1, 2]" and "【1】". The widget also reads brackets that do not match. */
const NUMBERS = /[[【]\^?(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)[\]】]/;
/** Some models cite what a person said as "[staff]", after the tag around it. */
const CITATION = new RegExp(`^(?:${NUMBERS.source}|[[【]staff[\\]】])`, 'i');
const CITATION_START = /^[[【]\^?(?:[\d\s,，、]{0,24}|s|st|sta|staff?)$/i;
const MAX_LINK = 300;
const SENTENCE_END = /[。！？!?]|\.(?!\d)/;

/** The same, to take them out of the texts of others: a copied word must not pass for one of the model. */
export const MARKERS = new RegExp(MARKER.source, 'gi');
export const SOURCE_NUMBERS = new RegExp(NUMBERS.source, 'g');

/**
 * Reads the raw model output piece by piece and returns what may be shown. Anything that could still turn into a
 * marker or a citation is held back until it is decided.
 */
export class AnswerParser {
  answered = true;
  offTopic = false;
  /** Raw text after the follow-up marker. */
  private tail: string | null = null;
  private buffer = '';
  private shown = false;
  /** What was shown after the marker for no answer. */
  private stated = '';
  /** White space not shown yet. */
  private space = '';
  private code: 'none' | 'inline' | 'fence' = 'none';
  /** Passage numbers in the order of their first citation. The text shows the position in this list. */
  readonly cited: number[] = [];

  constructor(private readonly sourceCount: number) {}

  push(text: string): string {
    if (this.tail !== null) {
      this.tail += text;
      return '';
    }
    this.buffer += text;
    return this.drain(false);
  }

  end(): string {
    return this.tail === null ? this.drain(true) : '';
  }

  /** Cites a passage that the model did not name itself. */
  cite(passage: number): string {
    return `[${this.position(passage)}]`;
  }

  followups(): string[] {
    return (
      (this.tail ?? '')
        // Small models like to write them all on one line.
        .split(/\n|(?<=[？?]["”*_]*)\s*(?=[\p{L}\p{N}•\-–])/u)
        .map((line) =>
          line
            .replace(/^[\s>*•\-–]*(?:\d{1,2}[.)、]\s*)?/, '')
            .replace(/[*_`"“”<>[\]]+/g, '')
            .trim(),
        )
        .filter(Boolean)
    );
  }

  private drain(final: boolean): string {
    let out = '';
    for (;;) {
      const marker = MARKER.exec(this.buffer);
      if (!marker) break;
      // More ">" may follow, and they belong to the marker.
      const atEnd = marker.index + marker[0].length === this.buffer.length;
      if (atEnd && !final && count(marker[0], '>') < count(marker[0], '<')) {
        return out + this.release(marker.index, false);
      }
      const rest = this.buffer.slice(marker.index + marker[0].length);
      this.buffer = this.buffer.slice(0, marker.index);
      out += this.release(this.buffer.length, true);
      this.buffer = '';
      if (nameOf(marker[1]!) === 'FOLLOWUPS') {
        this.tail = rest;
        return out;
      }
      this.answered = this.answered && nameOf(marker[1]!) !== 'NOANSWER';
      this.offTopic ||= nameOf(marker[1]!) === 'OFFTOPIC';
      this.buffer = rest;
    }
    const start = MARKER_START.exec(this.buffer);
    const held = start && couldBeMarker(start[1] ?? '') ? start : null;
    if (!held) return out + this.release(this.buffer.length, final);
    if (!final) return out + this.release(held.index, false);
    // Cut off in the middle of a marker: drop it. A lone "<" is ordinary text.
    const isMarker = held[0].startsWith('<<') || (held[1]?.length ?? 0) > 3;
    if (isMarker) this.buffer = this.buffer.slice(0, held.index);
    return out + this.release(this.buffer.length, true);
  }

  /** Emits buffer[0..end), except for an undecided citation. White space waits for the text that follows it. */
  private release(end: number, decided: boolean): string {
    let out = '';
    let i = 0;
    const emit = (text: string) => {
      if (this.shown) out += this.space;
      this.space = '';
      this.shown = true;
      out += text;
      if (!this.answered) this.stated += text;
    };
    while (i < end) {
      const char = this.buffer[i]!;
      if (/\s/.test(char)) {
        if (char === '\n' && this.code === 'inline') this.code = 'none';
        this.space += char;
        i++;
        continue;
      }
      if (char === '`') {
        const run = /^`+/.exec(this.buffer.slice(i, end))![0];
        if (i + run.length === end && !decided) break;
        if (run.length >= 3) this.code = this.code === 'fence' ? 'none' : 'fence';
        else if (this.code !== 'fence') this.code = this.code === 'inline' ? 'none' : 'inline';
        emit(run);
        i += run.length;
        continue;
      }
      if (this.code === 'none' && (char === '[' || char === '【')) {
        const found = this.citation(this.buffer.slice(i, end), decided);
        if (found === null) break;
        if (found.length > 0) {
          if (found.text) emit(found.text);
          else this.space = this.space.replace(/(?<![ \t])[ \t]+$/, '');
          i += found.length;
          continue;
        }
      }
      emit(char);
      i++;
    }
    this.buffer = this.buffer.slice(i);
    return out;
  }

  private position(passage: number): number {
    const at = this.cited.indexOf(passage);
    return at >= 0 ? at + 1 : this.cited.push(passage);
  }

  /** Null: wait for more text. Length 0: not a citation. */
  private citation(text: string, decided: boolean): { text: string; length: number } | null {
    const match = CITATION.exec(text);
    if (!match) return !decided && CITATION_START.test(text) ? null : { text: '', length: 0 };
    let length = match[0].length;
    const after = text.slice(length);
    // Some models write "[1](https://…)"; the address is known from the source list.
    if (after === '' && !decided) return null;
    if (!match[1]) return { text: '', length: after.startsWith('(') ? 0 : length };
    if (after.startsWith('(')) {
      const close = after.indexOf(')');
      if (close >= 0) length += close + 1;
      else if (!decided && after.length < MAX_LINK) return null;
    }
    const numbers = match[1]!.split(/[,，、]/).map(Number);
    // "We don't mention that [1]" has nothing to cite, but a second sentence that names something else has.
    const saysMissing = !this.answered && !SENTENCE_END.test(this.stated);
    const count = this.offTopic || saysMissing ? 0 : this.sourceCount;
    const shown = numbers.filter((n) => n >= 1 && n <= count).map((n) => this.position(n));
    return { text: shown.map((n) => `[${n}]`).join(''), length };
  }
}

function nameOf(spelling: string): Name {
  const name = spelling.replace(/[ _-]/g, '').toUpperCase();
  return name.startsWith('FOLLOW') ? 'FOLLOWUPS' : (name as Name);
}

const count = (text: string, char: string) => text.split(char).length - 1;

function couldBeMarker(letters: string): boolean {
  const name = letters.replace(/[ _-]/g, '').toUpperCase();
  return NAMES.some((candidate) => candidate.startsWith(name));
}
