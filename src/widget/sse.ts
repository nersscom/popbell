/** Incremental parser for the `data:` frames of an event stream. Returns the payloads completed by each chunk. */
export function sseParser(): (chunk: string) => string[] {
  let buffer = '';
  let data: string[] = [];
  return (chunk) => {
    buffer += chunk;
    const out: string[] = [];
    for (;;) {
      const nl = buffer.indexOf('\n');
      if (nl < 0) return out;
      const line = buffer.slice(0, buffer[nl - 1] === '\r' ? nl - 1 : nl);
      buffer = buffer.slice(nl + 1);
      if (line === '') {
        if (data.length) out.push(data.join('\n'));
        data = [];
      } else if (line.startsWith('data:')) {
        data.push(line.slice(line[5] === ' ' ? 6 : 5));
      }
    }
  };
}
