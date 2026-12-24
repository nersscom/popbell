import type { Llm, LlmEvent, LlmRequest } from '../contracts.ts';

export interface Completion {
  text: string;
  tokensIn: number;
  tokensOut: number;
  stopReason: Extract<LlmEvent, { type: 'end' }>['stopReason'];
}

/** The whole answer at once, for work that nobody watches. */
export async function complete(
  llm: Pick<Llm, 'stream'>,
  request: LlmRequest,
  signal: AbortSignal,
): Promise<Completion> {
  let text = '';
  for await (const event of llm.stream(request, signal)) {
    if (event.type === 'text') text += event.text;
    else return { text, tokensIn: event.tokensIn, tokensOut: event.tokensOut, stopReason: event.stopReason };
  }
  return { text, tokensIn: 0, tokensOut: 0, stopReason: 'other' };
}

/** Brackets that are looked at before giving up, so that a hostile answer costs little. */
const MAX_TRIES = 50;

/** How an object or a list begins, unlike a bracket in a sentence. */
const JSON_START = /\{\s*(?:["'}]|[\w$]+\s*:)|\[\s*(?:["'{[\]\d-]|true|false|null)/y;

/**
 * The JSON object or list in a model's answer; the longest, when there are several. Services without enforced output
 * wrap it in a code block or in sentences. Undefined when there is none, and also when it is broken or cut off: a
 * part must not pass for the whole. The shape is not checked here.
 */
export function readJsonAnswer(text: string): unknown {
  let best: { value: unknown; length: number } | undefined;
  let from = 0;
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const start = nextBracket(text, from);
    if (start < 0) break;
    JSON_START.lastIndex = start;
    if (!JSON_START.test(text)) {
      from = start + 1;
      continue;
    }
    const end = endOfValue(text, start);
    if (end < 0) return undefined;
    const value = parse(text.slice(start, end));
    if (value !== undefined && end - start > (best?.length ?? 0)) best = { value, length: end - start };
    from = end;
  }
  return best?.value;
}

function nextBracket(text: string, from: number): number {
  for (let i = from; i < text.length; i++) if (text[i] === '{' || text[i] === '[') return i;
  return -1;
}

/** The position after the bracket that closes the one at `start`, or -1. */
function endOfValue(text: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '\\') i++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') depth++;
    else if ((char === '}' || char === ']') && --depth === 0) return i + 1;
  }
  return -1;
}

function parse(json: string): unknown {
  for (const candidate of [() => json, () => repair(json)]) {
    try {
      return JSON.parse(candidate());
    } catch {
      // Try the next reading.
    }
  }
  return undefined;
}

/** What weaker models get wrong most often: line breaks inside of strings, and a comma after the last item. */
function repair(json: string): string {
  return json.replace(/"[^"\\]*(?:\\[\s\S][^"\\]*)*"|,(?=\s*[}\]])/g, (part) =>
    part === ',' ? '' : part.replace(/[\n\r\t]/g, (char) => JSON.stringify(char).slice(1, -1)),
  );
}
