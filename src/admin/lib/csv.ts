/** Excel still saves CSV in the encoding of the system: GBK in China, Windows-1252 in western Europe. */
export function csvText(bytes: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const western = new TextDecoder('windows-1252').decode(bytes);
    // Accented letters mostly stand alone, while a Chinese character takes at least two such bytes.
    const runs = western.match(/[^ -~\s]+/g) ?? [];
    const alone = runs.filter((run) => run.length === 1).length;
    return alone > runs.length / 2 ? western : new TextDecoder('gb18030').decode(bytes);
  }
}
