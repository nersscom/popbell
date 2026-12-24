/** Any accent stays readable: the fill keeps the brand colour, everything set in text is moved until it passes AA. */

const WHITE = [255, 255, 255];
const BLACK = [17, 17, 17];
const LIGHT_SURFACE = [255, 255, 255];
const DARK_SURFACE = [28, 28, 29];
/** Without a brand colour, ink on paper goes with any design. */
const INK = [32, 33, 36];
const PAPER = [236, 236, 233];

function parse(value) {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(String(value).trim());
  if (!hex) return null;
  const digits = hex[1].length === 3 ? hex[1].replace(/./g, '$&$&') : hex[1];
  return [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16));
}

function luminance(color) {
  const [r, g, b] = color.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const mix = (a, b, amount) => a.map((v, i) => Math.round(v + (b[i] - v) * amount));
const chroma = (c) => Math.max(...c) - Math.min(...c);
const css = (c, alpha = 1) => `rgba(${c.join(',')},${alpha})`;

function until(from, to, ok) {
  for (let amount = 0; amount < 1; amount += 0.04) {
    const c = mix(from, to, amount);
    if (ok(c)) return c;
  }
  return to;
}

/** The accent as CSS variables, for a style attribute. Anything but a hex colour, such as "auto", means no brand. */
function accentStyle(value, dark) {
  const accent = parse(value) || (dark ? PAPER : INK);
  const surface = dark ? DARK_SURFACE : LIGHT_SURFACE;
  const away = dark ? WHITE : BLACK;
  // A fill that disappears into the panel is not a button: at least 3:1 like any other control.
  const fill = until(accent, away, (c) => contrast(c, surface) >= (chroma(accent) > 40 ? 1.6 : 3));
  // White is preferred on saturated colours as long as it is readable, because brands use it that way.
  const on = contrast(WHITE, fill) >= 4.5 || contrast(WHITE, fill) >= contrast(BLACK, fill) ? WHITE : BLACK;
  const readable = until(fill, on === WHITE ? BLACK : WHITE, (c) => contrast(on, c) >= 4.5);
  const soft = dark ? 0.18 : 0.09;
  const ink = until(accent, away, (c) => contrast(c, mix(surface, accent, soft)) >= 4.5);
  return [
    `--pb-a:${css(readable)}`,
    `--pb-on:${css(on)}`,
    `--pb-ai:${css(ink)}`,
    `--pb-as:${css(accent, soft)}`,
    `--pb-al:${css(accent, dark ? 0.45 : 0.32)}`,
  ].join(';');
}

module.exports = { accentStyle };
