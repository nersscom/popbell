/**
 * What setData needs so that the view goes from `from` to `to`: paths such as "groups[2].turns[1]" with new values.
 *
 * setData copies everything it is given to another thread and compares it there. While an answer is written, several
 * pieces arrive per second. Sending the conversation each time would make a phone stutter, so the components collect
 * what happens within about 60 ms and send only the rows that differ, which is usually the last one.
 */
function changes(from, to, path = '', out = {}) {
  if (from === to) return out;
  if (Array.isArray(from) && Array.isArray(to) && to.length >= from.length) {
    to.forEach((value, i) => {
      changes(from[i], value, `${path}[${i}]`, out);
    });
  } else if (isPlain(from) && isPlain(to)) {
    for (const key of Object.keys(to)) changes(from[key], to[key], path ? `${path}.${key}` : key, out);
  } else out[path] = to;
  return out;
}

const isPlain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

module.exports = { changes };
