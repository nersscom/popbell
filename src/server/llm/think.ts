const OPEN = /<think(?:ing)?>/i;
const CLOSE = /<\/think(?:ing)?>/i;
const TAGS = ['<think>', '<thinking>', '</think>', '</thinking>'];

/**
 * Removes `<think>…</think>` reasoning from streamed text, wherever the tags are split.
 * With `implicit`, the text is reasoning until the first closing tag: some chat templates put the opening tag
 * into the prompt, so it never appears in the output.
 */
export class ThinkFilter {
  private buffer = '';
  private thinking: boolean;
  private implicit: boolean;

  constructor(implicit = false) {
    this.implicit = implicit;
    this.thinking = implicit;
  }

  push(text: string): string {
    this.buffer += text;
    let visible = '';
    for (;;) {
      const tag = (this.thinking ? CLOSE : OPEN).exec(this.buffer);
      if (!tag) break;
      if (!this.thinking) visible += this.buffer.slice(0, tag.index);
      this.buffer = this.buffer.slice(tag.index + tag[0].length);
      this.thinking = !this.thinking;
      this.implicit = false;
    }
    // An implicit block keeps its text: without a closing tag it turns out to be the answer.
    if (this.implicit) return visible;
    const keep = heldBack(this.buffer);
    if (!this.thinking) visible += this.buffer.slice(0, this.buffer.length - keep);
    this.buffer = this.buffer.slice(this.buffer.length - keep);
    return visible;
  }

  /** `complete` is false when the output was cut off, so an open implicit block was reasoning after all. */
  end(complete: boolean): string {
    const answer = this.implicit ? complete && !OPEN.test(this.buffer) : !this.thinking;
    const rest = answer ? this.buffer : '';
    this.buffer = '';
    return rest;
  }

  /** The server separates reasoning itself, so the text is the answer. */
  trust(): string {
    if (!this.implicit) return '';
    this.implicit = false;
    this.thinking = false;
    return this.push('');
  }
}

/** Length of the tail that could still become a tag. */
function heldBack(text: string): number {
  const at = text.lastIndexOf('<');
  if (at < 0) return 0;
  const tail = text.slice(at).toLowerCase();
  return TAGS.some((tag) => tag.startsWith(tail)) ? tail.length : 0;
}
