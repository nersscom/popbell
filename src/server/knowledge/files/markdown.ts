/** Pieces of a document on their way to Markdown. */
export interface Block {
  kind: 'heading' | 'text' | 'item' | 'table';
  text: string;
}

/** Items of a list stay together, everything else is a paragraph of its own. */
export function joinBlocks(blocks: Block[]): string {
  return blocks
    .map(({ kind, text }, i) => {
      if (i === 0) return text;
      return (kind === 'item' && blocks[i - 1]!.kind === 'item' ? '\n' : '\n\n') + text;
    })
    .join('');
}

export const headingLine = (level: number, text: string) =>
  `${'#'.repeat(Math.min(level, 6))} ${text.replace(/\s+/g, ' ')}`;

/** The address is left out when the text already shows it, and when it leads into the reader's own computer. */
export function link(text: string, address: string): string {
  const label = text.trim();
  const plain = address.replace(/^(mailto|tel):/i, '');
  const isPublic = /^(https?|mailto|tel):[^\s()<>]+$/i.test(address);
  if (!label || !isPublic || label.includes(plain) || /[[\]\n]/.test(label)) return text;
  return `[${label}](${address})`;
}

/** Spaces inside the marks would break them, so they stay outside. */
export function struck(text: string): string {
  const inner = text.trim();
  return inner ? text.replace(inner, () => `~~${inner}~~`) : text;
}
