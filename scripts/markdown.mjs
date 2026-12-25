/**
 * The part of Markdown that the guides of the website use: headings, paragraphs, lists, tables, code, notes (">"),
 * pictures, and in a line code, bold and links. Everything else is shown as it is written. Text is escaped, so a
 * guide cannot bring markup of its own.
 */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const escapeHtml = (text) => text.replace(/[&<>"]/g, (char) => ESCAPES[char]);

export function inline(text) {
  // Code is set aside first, behind a character that no text contains: it is no markup, but may stand in a link.
  const code = [];
  const rest = text.replace(/`([^`]+)`/g, (_, part) => `\uE000${code.push(part) - 1}\uE000`);
  return escapeHtml(rest)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\uE000(\d+)\uE000/g, (_, at) => `<code>${escapeHtml(code[at])}</code>`);
}

/** The text of a heading as the name of its place: "What does it cost?" → "what-does-it-cost". */
export const anchor = (text) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');

const cells = (line) =>
  line
    .replace(/^\s*\||\|\s*$/g, '')
    .split('|')
    .map((cell) => inline(cell.trim()));

/** `picture` turns a source and an alternative text into markup. Returns the markup and the headings of level 2. */
export function render(markdown, { picture }) {
  const lines = markdown.split('\n');
  const headings = [];
  const out = [];
  let at = 0;
  const take = (test) => {
    const from = at;
    while (at < lines.length && test(lines[at])) at++;
    return lines.slice(from, at);
  };
  while (at < lines.length) {
    const line = lines[at];
    const fence = /^```(\w*)$/.exec(line);
    const heading = /^(##|###) (.+)$/.exec(line);
    const image = /^!\[([^\]]+)\]\(([^)\s]+)\)$/.exec(line);
    if (!line.trim()) at++;
    else if (fence) {
      at++;
      const code = take((text) => text !== '```');
      if (at === lines.length) throw new Error('A block of code has no end');
      at++;
      out.push(`<pre tabindex="0"><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    } else if (heading) {
      at++;
      const [, marks, text] = heading;
      const id = anchor(text);
      if (marks === '##') headings.push({ id, text });
      out.push(`<h${marks.length} id="${id}">${inline(text)}</h${marks.length}>`);
    } else if (image) {
      at++;
      out.push(picture(image[2], image[1]));
    } else if (line.startsWith('|')) {
      const [head, , ...rows] = take((text) => text.startsWith('|'));
      const row = (tag) => (text) =>
        `<tr>${cells(text)
          .map((cell) => `<${tag}>${cell}</${tag}>`)
          .join('')}</tr>`;
      out.push(
        `<div class="table" tabindex="0"><table><thead>${row('th')(head)}</thead><tbody>${rows.map(row('td')).join('')}</tbody></table></div>`,
      );
    } else if (/^(- |\d+\. )/.test(line)) {
      const tag = line.startsWith('- ') ? 'ul' : 'ol';
      const items = [];
      for (const text of take((next) => /^(- |\d+\. |\s+\S)/.test(next))) {
        if (/^\s/.test(text)) items[items.length - 1] += ` ${text.trim()}`;
        else items.push(text.replace(/^(- |\d+\. )/, ''));
      }
      out.push(`<${tag}>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</${tag}>`);
    } else if (line.startsWith('> ')) {
      const note = take((text) => text.startsWith('>')).map((text) => text.replace(/^> ?/, ''));
      out.push(`<p class="note">${inline(note.join(' '))}</p>`);
    } else {
      const text = take((next) => next.trim() && !/^(#{2,3} |```|\||- |\d+\. |> |!\[)/.test(next));
      // A line that begins like a block and is none would be read again and again.
      out.push(`<p>${inline((text.length ? text : [lines[at++]]).join(' '))}</p>`);
    }
  }
  return { html: out.join('\n'), headings };
}

/** The "key: value" lines between two "---" at the top, and what follows them. */
export function frontMatter(text) {
  const found = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!found) throw new Error('The lines with the title are missing');
  const data = Object.fromEntries(
    found[1].split('\n').map((line) => {
      const colon = line.indexOf(': ');
      if (colon < 1) throw new Error(`Not "key: value": ${line}`);
      // GitHub reads these lines as YAML, where a value with a colon in it has to stand in quotation marks.
      return [
        line.slice(0, colon),
        line
          .slice(colon + 2)
          .trim()
          .replace(/^"(.*)"$/, '$1'),
      ];
    }),
  );
  return { data, body: found[2] };
}
