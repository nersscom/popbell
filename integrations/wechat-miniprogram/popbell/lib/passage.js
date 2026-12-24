/** The passage behind a citation, as running text, with the sentences the answer took over marked. */

/** Letters and digits decide. Spacing and punctuation change when a sentence is retold. */
const NOISE = /[\s，。、；：？！“”‘’（）《》【】…—·,.;:?!"'()[\]{}<>|*_`~#-]/g;
const SENTENCE = /[^。！？；\n]+?(?:[。！？；\n]+|[.!?](?=\s)|$)/g;
/** A run this long is no coincidence. A Chinese character counts twice, a letter or digit once. */
const MIN_RUN = 10;

const plain = (text) => text.toLowerCase().replace(NOISE, '');

function sharesWords(sentence, answer) {
  const a = plain(sentence);
  const b = plain(answer);
  for (let from = 0; from < a.length; from++) {
    let weight = 0;
    for (let to = from; to < a.length && b.includes(a.slice(from, to + 1)); to++) {
      weight += a[to] > '\u2e80' ? 2 : 1;
      if (weight >= MIN_RUN) return true;
    }
  }
  return false;
}

/** Passages come as Markdown. */
const tidy = (text) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#+|[-*+>])\s+/gm, '')
    .replace(/[*`]{1,3}|\|?\s*:?-{3,}:?\s*\|?/g, '')
    .replace(/^\s*\|\s*|\s*\|\s*$/gm, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

/** Returns [{ text, on }]. All of it is marked when no sentence stands out: it is the evidence either way. */
function markPassage(snippet, answer) {
  const sentences = tidy(snippet).match(SENTENCE) || [];
  const marks = sentences.map((sentence) => sharesWords(sentence, answer));
  const all = !marks.includes(true);
  const parts = [];
  sentences.forEach((text, i) => {
    const on = all || marks[i];
    const last = parts[parts.length - 1];
    if (last && last.on === on) last.text += text;
    else parts.push({ text, on });
  });
  return parts;
}

module.exports = { markPassage };
