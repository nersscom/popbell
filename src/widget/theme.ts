import type { SiteSettings } from '../shared/api.ts';
import { chroma, luminance, palette, type Rgb } from './color.ts';
import { listen } from './dom.ts';

const LIGHT_SURFACE: Rgb = [255, 255, 255];
const DARK_SURFACE: Rgb = [28, 28, 29];
const INK: Rgb = [32, 33, 36];
const PAPER: Rgb = [236, 236, 233];
const DEFAULT_LINKS = ['rgb(0, 0, 238)', 'rgb(85, 26, 139)'];

let canvas: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour as [r, g, b, a]. The canvas understands oklch(), color() and whatever comes next. */
function parseColor(value: string): [number, number, number, number] {
  const m = /^rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)(?:[,/ ]+([\d.]+))?\)$/.exec(value);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  if (canvas === undefined) {
    const el = document.createElement('canvas');
    el.width = el.height = 1;
    canvas = el.getContext('2d', { willReadFrequently: true });
  }
  if (!canvas) return [0, 0, 0, 0];
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = '#0000';
  canvas.fillStyle = value;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a! / 255];
}

/** Background actually painted behind an element, or null when nothing opaque is found. */
function backgroundOf(start: Element | null): Rgb | null {
  for (let el = start; el; el = el.parentElement) {
    const { backgroundColor, opacity } = getComputedStyle(el);
    const [r, g, b, a] = parseColor(backgroundColor);
    // The veil behind a dialog darkens the page for a moment. That does not make it a dark page.
    if (a * Number(opacity) > 0.9) return [r, g, b];
  }
  return null;
}

/** Dark mode is what the visitor sees, not what the media query says: most sites have only one theme. */
function isPageDark(): boolean {
  const points = [
    [0.04, 0.5],
    [0.5, 0.35],
    [0.5, 0.9],
  ];
  // Where nothing is opaque (gradients, images, no colour at all), the text tells what it was designed against.
  const [r, g, b] = parseColor(getComputedStyle(document.body).color);
  const isTextLight = luminance([r, g, b]) > 0.5;
  const dark = points.filter(([x, y]) => {
    const bg = backgroundOf(document.elementFromPoint(innerWidth * x!, innerHeight * y!));
    return bg ? luminance(bg) < 0.18 : isTextLight;
  });
  return dark.length > 1;
}

const usable = (c: Rgb) => chroma(c) > 48 && luminance(c) > 0.015 && luminance(c) < 0.8;

/** The host's brand colour: theme-color, then filled buttons, then links. */
function brandColor(): Rgb | null {
  for (const meta of Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]'))) {
    if (meta.media && !matchMedia(meta.media).matches) continue;
    const [r, g, b, a] = parseColor(meta.content);
    if (a === 1 && usable([r, g, b])) return [r, g, b];
  }
  const votes = new Map<string, [Rgb, number]>();
  const vote = (value: string, weight: number) => {
    const [r, g, b, a] = parseColor(value);
    const color: Rgb = [r, g, b];
    if (a < 0.9 || !usable(color)) return;
    const entry = votes.get(value) ?? [color, 0];
    entry[1] += weight;
    votes.set(value, entry);
  };
  const some = (selector: string, max: number) =>
    Array.from(document.querySelectorAll(selector)).slice(0, max);
  for (const el of some('button,[type=submit],a[class*=btn],a[class*=button],[class*=primary]', 60)) {
    const { width, height } = el.getBoundingClientRect();
    if (width > 40 && width < 480 && height > 20 && height < 90)
      vote(getComputedStyle(el).backgroundColor, 3);
  }
  if (!votes.size) {
    for (const el of some('main a[href],article a[href],a[href]', 40)) {
      const { color } = getComputedStyle(el);
      if (!DEFAULT_LINKS.includes(color)) vote(color, 1);
    }
  }
  let best: [Rgb, number] | null = null;
  for (const entry of votes.values()) if (!best || entry[1] > best[1]) best = entry;
  return best?.[0] ?? null;
}

export interface Theme {
  readonly dark: boolean;
  /** Applies colours to a root element now and whenever the host changes its look. */
  attach(root: HTMLElement): void;
  /** `early`: the page has not been painted yet. Its look on the page before is good enough until the next call. */
  configure(appearance: Pick<SiteSettings['appearance'], 'accent' | 'theme'>, early?: boolean): void;
}

/** `memory` keeps the detected colour for the visit: a page without buttons must not change the accent. */
export function createTheme(memory: { accent?: string; dark?: boolean }): Theme {
  const roots = new Set<HTMLElement>();
  let appearance: Pick<SiteSettings['appearance'], 'accent' | 'theme'> = { accent: 'auto', theme: 'auto' };
  let dark = false;
  let brand: Rgb | null = null;
  let timer = 0;

  const paint = (root: HTMLElement) => {
    const surface = dark ? DARK_SURFACE : LIGHT_SURFACE;
    // Without a brand colour, ink on paper goes with any site.
    const accent = brand ?? (dark ? PAPER : INK);
    const p = palette(accent, dark, surface);
    root.dataset.theme = dark ? 'dark' : 'light';
    const vars: Record<string, string> = {
      a: p.accent,
      ah: p.accentHover,
      on: p.onAccent,
      ai: p.accentInk,
      as: p.accentSoft,
      al: p.accentLine,
      hl: p.highlight,
    };
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(`--pb-${name}`, value);
  };

  const update = (early = false) => {
    // Asking Chrome what is at a point makes it lay out the page as if for painting, and what then moves counts as
    // a layout shift, although nobody has seen it.
    const isAuto = appearance.theme === 'auto';
    if (isAuto && !early) memory.dark = isPageDark();
    dark = isAuto ? !!memory.dark : appearance.theme === 'dark';
    if (appearance.accent === 'auto' && !memory.accent) {
      brand = early ? null : brandColor();
      if (brand) memory.accent = `rgb(${brand.join(', ')})`;
    } else {
      const [r, g, b] = parseColor(appearance.accent === 'auto' ? memory.accent! : appearance.accent);
      brand = [r, g, b];
    }
    roots.forEach(paint);
  };

  // Theme switches are usually a class or attribute on <html> or <body>, often with a transition.
  const later = () => {
    clearTimeout(timer);
    update();
    timer = window.setTimeout(update, 400);
  };
  const observer = new MutationObserver(later);
  for (const el of [document.documentElement, document.body]) {
    observer.observe(el, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-mode'],
    });
  }
  listen(matchMedia('(prefers-color-scheme: dark)'), 'change', later);

  return {
    get dark() {
      return dark;
    },
    attach(root) {
      roots.add(root);
      paint(root);
    },
    configure(next, early) {
      appearance = next;
      update(early);
    },
  };
}
