/** Bytes to text: byte order mark, HTTP header, <meta charset>, then UTF-8, and GB18030 when it is not valid UTF-8. */
export function decodeText(data: Uint8Array, contentType = ''): string {
  const declared =
    bom(data) ??
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]{0,200}charset\s*=\s*["']?([\w-]+)/i.exec(ascii(data.subarray(0, 4096)))?.[1];
  for (const label of [declared, 'utf-8']) {
    if (!label) continue;
    try {
      // GB18030 contains GBK and GB2312. A wrong declaration is caught by the strict mode.
      return new TextDecoder(/^gb/i.test(label) ? 'gb18030' : label, { fatal: true }).decode(data);
    } catch {
      // Unknown label or invalid bytes: try the next one.
    }
  }
  const lenient = (label: string) => new TextDecoder(label).decode(data);
  const utf8 = lenient('utf-8');
  // A few bad bytes, for example a cut-off response, do not make a UTF-8 page GBK.
  let allowed = utf8.length / 200;
  for (let at = utf8.indexOf('\ufffd'); at >= 0 && allowed > 0; at = utf8.indexOf('\ufffd', at + 1))
    allowed--;
  return allowed > 0 ? utf8 : lenient('gb18030');
}

export function bom(data: Uint8Array): string | undefined {
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) return 'utf-8';
  if (data[0] === 0xff && data[1] === 0xfe) return 'utf-16le';
  if (data[0] === 0xfe && data[1] === 0xff) return 'utf-16be';
  return undefined;
}

export function ascii(data: Uint8Array): string {
  return new TextDecoder('latin1').decode(data);
}
