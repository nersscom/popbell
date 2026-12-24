import { sizeOf } from '../chunk.ts';
import { find, parseHtml, textOf } from '../dom.ts';

/** Where the usual frameworks put the page. */
const MOUNT =
  /^(root|app|__next|__nuxt|___gatsby|q-app|app-root|react-root|vue-app|main-app|ember-app|svelte)$/i;

/** Mounts that are looked at, and how much of each: they can stand inside each other. */
const MAX_MOUNTS = 50;
const MOUNT_CHARS = 5000;

const LITTLE = 40;
const SHORT = 150;

/**
 * Whether a page shows its text only after its scripts have run, judged by what the server sent. `text` is what was
 * found in it. "maybe": there is little text, and scripts could add more.
 */
export function needsBrowser(html: string, text: string): 'yes' | 'maybe' | 'no' {
  if (!/<script\b/i.test(html)) return 'no';
  const size = sizeOf(text.slice(0, 5000));
  if (size >= SHORT * 4) return 'no';
  const isShell = hasEmptyMount(html) || asksForScripts(html);
  if (isShell && size < LITTLE) return 'yes';
  return isShell || size < SHORT ? 'maybe' : 'no';
}

/** A place for the application that holds nothing, or only a "Loading" notice. */
function hasEmptyMount(html: string): boolean {
  const { root } = parseHtml(html);
  let mounts = 0;
  const mount = find(root, (el) => {
    const isMount = MOUNT.test(el.attrs.id ?? '') || (el.tag.includes('-') && el.parent?.tag === 'body');
    return isMount && mounts++ < MAX_MOUNTS && sizeOf(textOf(el, MOUNT_CHARS)) < 20;
  });
  return mount !== null;
}

/** "You need to enable JavaScript to run this app." A tracking pixel in a noscript element says nothing. */
function asksForScripts(html: string): boolean {
  for (let i = 0, at = 0; i < 5; i++) {
    at = html.indexOf('<noscript', at) + 1;
    if (at === 0) return false;
    const hint = html.slice(at, at + 1000).split('</noscript', 1)[0]!;
    if (/java\s*script|脚本/i.test(hint.replace(/<[^>]*>/g, ' '))) return true;
  }
  return false;
}
