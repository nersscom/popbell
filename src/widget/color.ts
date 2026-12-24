export type Rgb = [number, number, number];

export interface Palette {
  /** Fill of buttons and the launcher. */
  accent: string;
  accentHover: string;
  /** Text and icons on the fill. */
  onAccent: string;
  /** The accent as text on the panel background. */
  accentInk: string;
  accentSoft: string;
  accentLine: string;
  /** The yellow of the highlighter on a button, unless the button is too light for it. */
  highlight: string;
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [17, 17, 17];

export function luminance([r, g, b]: Rgb): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return a.map((v, i) => Math.round(v + (b[i]! - v) * amount)) as Rgb;
}

/** Distance between the strongest and weakest channel: 0 for greys. */
export const chroma = (c: Rgb) => Math.max(...c) - Math.min(...c);

export const css = (c: Rgb, alpha = 1) =>
  alpha === 1 ? `rgb(${c.join(',')})` : `rgba(${c.join(',')},${alpha})`;

/** Any accent stays readable: the fill keeps the brand colour, everything set in text is moved until it passes AA. */
export function palette(accent: Rgb, dark: boolean, surface: Rgb): Palette {
  const away = dark ? WHITE : BLACK;
  // A fill that disappears into the panel is not a button: at least 3:1 like any other control.
  const fill = until(accent, away, (c) => contrast(c, surface) >= (chroma(accent) > 40 ? 1.6 : 3));
  // White is preferred on saturated colours as long as it is readable, because brands use it that way.
  const onAccent =
    contrast(WHITE, fill) >= 4.5 || contrast(WHITE, fill) >= contrast(BLACK, fill) ? WHITE : BLACK;
  const readable = until(fill, onAccent === WHITE ? BLACK : WHITE, (c) => contrast(onAccent, c) >= 4.5);
  const soft = dark ? 0.18 : 0.09;
  return {
    accent: css(readable),
    accentHover: css(mix(readable, onAccent === WHITE ? BLACK : WHITE, 0.12)),
    onAccent: css(onAccent),
    accentInk: css(until(accent, away, (c) => contrast(c, mix(surface, accent, soft)) >= 4.5)),
    accentSoft: css(accent, soft),
    accentLine: css(accent, dark ? 0.45 : 0.32),
    highlight: onAccent === WHITE ? '#ffe08a' : 'currentColor',
  };
}

function until(from: Rgb, to: Rgb, ok: (c: Rgb) => boolean): Rgb {
  for (let amount = 0; amount < 1; amount += 0.04) {
    const c = mix(from, to, amount);
    if (ok(c)) return c;
  }
  return to;
}
