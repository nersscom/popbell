import { LlmError } from './http.ts';

/** The variant that a model accepted first, by service, model and what was asked for. */
const accepted = new Map<string, number>();

/** Some services say 422 instead of 400. */
const REFUSED = new Set([400, 422]);
const TOO_LONG = /max_(completion_)?tokens|context.{0,10}length/i;

/**
 * Not every model knows every field, so this sends the richest variant of a request first and steps down while the
 * service refuses. Later requests start at the variant that worked first. A refusal alone teaches nothing: the
 * reason may have been the content. `rooms` are the tokens left for reasoning, the most first: a model with a small
 * context gets less instead of an error.
 */
export async function* negotiate<Variant>(
  post: (variant: Variant, room: number) => AsyncIterable<string>,
  variants: Variant[],
  rooms: number[],
  key: string,
): AsyncGenerator<string> {
  let at = accepted.get(key) ?? 0;
  let size = 0;
  for (;;) {
    try {
      for await (const data of post(variants[at]!, rooms[size]!)) {
        if (!accepted.has(key)) accepted.set(key, at);
        yield data;
      }
      return;
    } catch (err) {
      // A refusal comes instead of a stream, so nothing has been yielded yet.
      if (!(err instanceof LlmError) || !REFUSED.has(err.status)) throw err;
      if (size + 1 < rooms.length && TOO_LONG.test(err.detail)) size++;
      else if (at + 1 < variants.length) at++;
      else throw err;
    }
  }
}
