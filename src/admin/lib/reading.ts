const PART = 30_000;
const MAX_PARTS = 5;

/** Tables are kept as lines of cells, which is what search and the model need. People read them better as a table. */
export function withTables(content: string): string {
  const cells = (line: string | undefined) =>
    line === undefined || line.startsWith('|') ? 1 : line.split(' | ').length;
  const lines = content.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const width = cells(lines[i]);
    let end = i + 1;
    while (width > 1 && cells(lines[end]) === width) end += 1;
    if (end - i < 2) {
      out.push(lines[i]!);
    } else {
      const [head, ...rows] = lines.slice(i, end).map((line) => `| ${line} |`);
      out.push('', head!, `|${' --- |'.repeat(width)}`, ...rows, '');
    }
    i = end;
  }
  return out.join('\n');
}

/** The Markdown reader takes a limited length at a time, so a long text is cut between lines. */
export function partsOf(content: string): { parts: string[]; cut: boolean } {
  const parts: string[] = [];
  let at = 0;
  while (at < content.length && parts.length < MAX_PARTS) {
    const line = content.lastIndexOf('\n', at + PART);
    const end = at + PART >= content.length ? content.length : line > at ? line + 1 : at + PART;
    parts.push(content.slice(at, end));
    at = end;
  }
  return { parts, cut: at < content.length };
}
