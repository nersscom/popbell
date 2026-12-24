/**
 * Decodes UTF-8 that arrives in pieces. Real phones have no TextDecoder here, and a piece may end in the middle of a
 * character, which is three bytes long in Chinese.
 */
function createDecoder() {
  let point = 0;
  /** Bytes the current character still needs, and the smallest value its length allows. */
  let missing = 0;
  let least = 0;
  return (data) => {
    let out = '';
    for (const byte of new Uint8Array(data)) {
      if (missing) {
        if (byte >> 6 === 2) {
          point = (point << 6) | (byte & 63);
          missing--;
          if (!missing) out += isValid(point, least) ? String.fromCodePoint(point) : '\ufffd';
          continue;
        }
        out += '\ufffd';
        missing = 0;
      }
      if (byte < 0x80) out += String.fromCharCode(byte);
      else if (byte >> 5 === 6) [point, missing, least] = [byte & 31, 1, 0x80];
      else if (byte >> 4 === 14) [point, missing, least] = [byte & 15, 2, 0x800];
      else if (byte >> 3 === 30) [point, missing, least] = [byte & 7, 3, 0x10000];
      else out += '\ufffd';
    }
    return out;
  };
}

const isValid = (point, least) => point >= least && point <= 0x10ffff && point >> 11 !== 27;

module.exports = { createDecoder };
