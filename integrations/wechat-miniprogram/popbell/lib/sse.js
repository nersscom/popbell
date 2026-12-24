/** Incremental parser for the `data:` frames of an event stream. Returns the payloads completed by each piece. */
function createParser() {
  let buffer = '';
  let data = [];
  return (text) => {
    const lines = (buffer + text).split('\n');
    buffer = lines.pop();
    const out = [];
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line === '') {
        if (data.length) out.push(data.join('\n'));
        data = [];
      } else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
    return out;
  };
}

module.exports = { createParser };
