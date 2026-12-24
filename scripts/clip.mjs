/**
 * Records the moving picture at the top of README.md and README.zh.md from a server that runs with the demo shop:
 * node scripts/clip.mjs http://127.0.0.1:8787
 * A language after the address records only that one: node scripts/clip.mjs http://127.0.0.1:8787 zh
 *
 * A visitor opens the assistant, asks, reads the answer and clicks on its source, and the page shows the sentence.
 * Everything but the pointer is the running product. The time of the page stands still and is moved on by hand from
 * one frame to the next, so the clip does not depend on how fast this machine or the model is.
 *
 * The first frame is the last one of the story, because some places show only that.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright-core';
import { LANGS, openShadows, openWindow } from './camera.mjs';
import { animate, readAnimation } from './webp.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const langs = process.argv[3] ? [process.argv[3]] : Object.keys(LANGS);

/** GitHub shows a README about 830 pixels wide, on many screens with two pixels for each of them. */
const VIEW = { width: 1000, height: 740 };
const SCALE = 1660 / VIEW.width;
const STEP_MS = 50;
/** How long the first frame is shown, which stands for the whole clip. */
const COVER_MS = 1500;
/** A frame shown for less than this may be rough. */
const BRIEF_MS = 200;
/** While the page scrolls every frame is a whole new picture, so there are fewer of them. */
const SCROLL_STEP_MS = 90;
/** The model needs a moment and then writes about 50 tokens a second, as many hosted models do. */
const ANSWER = { waitMs: 600, tokenMs: 20 };
/** Then it rests on the finished answer. */
const ROUNDS = 3;
const MOST_BYTES = 1_500_000;
const POINTER = readFileSync(new URL('../website/pointer.svg', import.meta.url), 'utf8');

/** Runs in the page before its own scripts. Keeps a real animation frame, and takes over what the clock of the page does not reach. */
function prepare({ waitMs, tokenMs }) {
  const { fetch, requestAnimationFrame: realFrame } = window;
  window.clip = {
    loading: 0,
    /** Number of a source → how much of the page it marks. */
    marked: {},
    drawn: () => new Promise((done) => realFrame(() => realFrame(done))),
  };

  /** The answer of the server, handed on token by token once it is complete. */
  const pace = async (response) => {
    const events = (await response.text()).split(/(?<=\n\n)/);
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        let at = 0;
        const send = (text) => setTimeout(() => controller.enqueue(encoder.encode(text)), at);
        for (const event of events) {
          const data = /^data: (.*)$/m.exec(event)?.[1];
          const { type, text, sources = [] } = data ? JSON.parse(data) : {};
          for (const { n, snippet } of sources) window.clip.marked[n] = snippet.length;
          if (type !== 'delta') {
            send(event);
            continue;
          }
          at = Math.max(at, waitMs);
          for (const token of text.match(/\s*(?:\p{Script=Han}{1,2}|[^\s\p{Script=Han}]{1,5})|\s+/gu)) {
            send(`data: ${JSON.stringify({ type, text: token })}\n\n`);
            at += tokenMs;
          }
        }
        setTimeout(() => controller.close(), at);
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  };
  window.fetch = async (...args) => {
    window.clip.loading++;
    try {
      const response = await fetch(...args);
      return response.ok && /\/v1\/ask$/.test(args[0]) ? await pace(response) : response;
    } finally {
      window.clip.loading--;
    }
  };

  /** The browser scrolls smoothly in its own time. This is the same movement, as long as in Chrome, in the time of the page. */
  const into = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (options) {
    if (options?.behavior !== 'smooth') return into.call(this, options);
    const from = scrollY;
    into.call(this, { ...options, behavior: 'instant' });
    const way = scrollY - from;
    scrollTo({ top: from, behavior: 'instant' });
    const length = Math.min(Math.sqrt(Math.abs(way)) / 60, 0.72) * 1000;
    const start = performance.now();
    const move = () => {
      const part = Math.min(1, (performance.now() - start) / length);
      scrollTo({ top: from + way * ((1 - Math.cos(Math.PI * part)) / 2), behavior: 'instant' });
      if (part < 1) requestAnimationFrame(move);
    };
    requestAnimationFrame(move);
  };
}

/** Runs in the page. Moves its animations and transitions on, which the browser has stopped. */
function advance(ms) {
  window.clip.times ??= new WeakMap();
  const { times } = window.clip;
  const roots = [document, ...Array.from(document.querySelectorAll('*'), (el) => el.shadowRoot)];
  for (const animation of new Set(roots.flatMap((root) => root?.getAnimations() ?? []))) {
    const at = (times.get(animation) ?? 0) + ms;
    times.set(animation, at);
    if (at < animation.effect.getComputedTiming().endTime) animation.currentTime = at;
    else animation.finish();
  }
  return window.clip.drawn();
}

/** Runs in the page. A place just below the end of the sentence that is marked. */
function endOfPassage() {
  const [first] = CSS.highlights.get('popbell-passage');
  const line = Array.from(first.getClientRects()).at(-1);
  return { x: line.right - 30, y: line.bottom + 3 };
}

/** The story as a list of { png, pointer, ms }. */
async function record(browser, lang) {
  const { demo, howLong } = LANGS[lang];
  const context = await openWindow(browser, lang, VIEW, SCALE);
  await openShadows(context);
  await context.addInitScript(prepare, ANSWER);
  const page = await context.newPage();
  // It never runs, not even while the page loads: its frames are counted from here.
  await page.clock.pauseAt('2026-01-01T09:00:00Z');
  const devtools = await context.newCDPSession(page);
  await devtools.send('Animation.enable');
  await devtools.send('Animation.setPlaybackRate', { playbackRate: 0 });

  const frames = [];
  const pointer = { x: 470, y: 400, pressed: false };
  const step = async (ms = STEP_MS) => {
    await page.mouse.move(pointer.x, pointer.y);
    await page.clock.runFor(ms);
    await page.evaluate(advance, ms);
    // The browser hides the caret in screenshots unless told otherwise.
    const png = await page.screenshot({ caret: 'initial' });
    frames.push({ png, pointer: { ...pointer }, ms });
  };
  const hold = async (ms) => {
    for (let passed = 0; passed < ms; passed += STEP_MS) await step();
  };
  const middle = async (locator) => {
    const { x, y, width, height } = await locator.boundingBox();
    return { x: x + width / 2, y: y + height / 2 };
  };
  const go = async (to, ms) => {
    const from = { ...pointer };
    for (let passed = STEP_MS; passed <= ms; passed += STEP_MS) {
      const part = (1 - Math.cos((Math.PI * passed) / ms)) / 2;
      pointer.x = from.x + (to.x - from.x) * part;
      pointer.y = from.y + (to.y - from.y) * part;
      await step();
    }
  };
  const click = async () => {
    await hold(100);
    pointer.pressed = true;
    await page.mouse.down();
    await hold(100);
    pointer.pressed = false;
    await page.mouse.up();
    await loaded();
  };
  /** What the page fetches takes real time, in which its own time stands still. */
  const loaded = async () => {
    for (let quiet = 0; quiet < 5; quiet++) {
      await sleep(30);
      if (await page.evaluate(() => window.clip.loading > 0)) quiet = 0;
    }
  };

  await page.goto(`${base}${demo}guide.html`, { waitUntil: 'networkidle' });
  const launcher = page.locator('.launch');
  for (let tries = 0; !(await launcher.isVisible()); tries++) {
    if (tries === 100) throw new Error(`${lang}: the button of the assistant does not appear`);
    await page.clock.runFor(16);
    await sleep(50);
  }
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  // Its entrance is over when the clip begins.
  await page.evaluate(advance, 1000);

  await hold(700);
  await go(await middle(launcher), 700);
  await click();
  const field = page.locator('.panel textarea');
  // It stays visible instead of blinking.
  await field.evaluate((element) => element.style.setProperty('caret-animation', 'manual'));
  await hold(600);
  for (const key of howLong) {
    await page.keyboard.insertText(key);
    await step(lang === 'zh' ? 100 : STEP_MS);
  }
  await hold(250);
  await go(await middle(page.locator('.panel .go')), 250);
  await click();
  const sources = page.locator('.src a');
  for (let tries = 0; (await sources.count()) === 0; tries++) {
    if (tries === 200) throw new Error(`${lang}: no answer with a source`);
    await step();
  }
  await hold(1100);
  // The one with the shortest passage, which leaves the window the most room for the answer.
  const shortest = await sources.evaluateAll((links) => {
    const lengths = links.map((link) => window.clip.marked[link.dataset.n]);
    return lengths.indexOf(Math.min(...lengths));
  });
  await go(await middle(sources.nth(shortest)), 600);
  await click();
  for (let passed = 0; passed < 900; passed += SCROLL_STEP_MS) await step(SCROLL_STEP_MS);
  // The window makes room for the marked sentence.
  await hold(400);
  await go(await page.evaluate(endOfPassage), 400);
  await hold(1800);
  await context.close();
  return frames;
}

/**
 * Runs in the page that encodes. Each frame becomes a picture of only what has changed since the one before. A few
 * letters are smallest and sharpest without loss. A large part that stays is saved at high quality, and one that is
 * gone at once (`brief`) at a low one: what it has covered comes again with the next frame that stays.
 */
function setUp({ width, height, scale, arrow }) {
  /** The size in which the format compresses a picture. */
  const BLOCK = 16;
  const canvas = (width, height) => {
    const element = Object.assign(document.createElement('canvas'), { width, height });
    return element.getContext('2d', { willReadFrequently: true });
  };
  const load = async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  };
  const save = (from, quality) =>
    new Promise((done) => {
      from.canvas.toBlob(done, 'image/webp', quality);
    });
  const screen = canvas(width, height);
  const pixels = () => screen.getImageData(0, 0, width, height);
  let before = new Uint32Array(width * height);
  /** Where the viewer sees a rough picture. */
  const rough = new Uint8Array(width * height);

  /** Copies a block of the screen as soon as one of its pixels has changed. */
  const fill = (now, all, left, top, right, bottom) => {
    const rows = Array.from({ length: bottom - top }, (_, i) => (top + i) * width);
    if (!rows.some((row) => now.subarray(row + left, row + right).some((pixel) => pixel !== 0))) return;
    for (const row of rows) now.set(all.subarray(row + left, row + right), row + left);
  };

  const draw = async (png, { x, y, pressed }) => {
    screen.drawImage(await load(png), 0, 0);
    const size = 24 * scale * (pressed ? 0.86 : 1);
    // The tip of the arrow is a little inside its picture.
    screen.drawImage(await load(arrow), x * scale - size * 0.1, y * scale - size * 0.075, size, size * 1.1);
  };

  window.encode = async (png, pointer, brief) => {
    await draw(png, pointer);
    const data = pixels();
    const now = new Uint32Array(data.data.buffer);
    const all = now.slice();
    let [left, top, right, bottom] = [width, height, 0, 0];
    for (let i = 0; i < now.length; i++) {
      if (now[i] === before[i] && (brief || !rough[i])) {
        now[i] = 0;
        continue;
      }
      const x = i % width;
      const y = (i - x) / width;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
    if (left >= right) return null;
    // The format knows only even places.
    left -= left % 2;
    top -= top % 2;
    const part = canvas(right - left, bottom - top);
    const paint = () => part.putImageData(data, -left, -top);
    paint();
    let blob = await save(part, 1);
    let isRough = false;
    if (brief && blob.size > 12_000) {
      // Holes in the shape of letters cost more than the letters, so whole blocks are changed.
      for (let y = top; y < bottom; y += BLOCK) {
        for (let x = left; x < right; x += BLOCK)
          fill(now, all, x, y, Math.min(x + BLOCK, right), Math.min(y + BLOCK, bottom));
      }
      paint();
      // The page on the move, or a part of the window, which stands behind the next letters for a while.
      const isLarge = part.canvas.width * part.canvas.height > (width * height) / 3;
      blob = await save(part, isLarge ? 0.3 : 0.8);
      isRough = true;
    } else if (!brief && blob.size > 40_000) {
      part.drawImage(screen.canvas, -left, -top);
      const other = await save(part, 0.86);
      if (other.size < blob.size) blob = other;
    }
    for (let i = 0; i < now.length; i++) if (now[i]) rough[i] = isRough ? 1 : 0;
    before = all;
    const url = await new Promise((done) => {
      const reader = Object.assign(new FileReader(), { onload: () => done(reader.result) });
      reader.readAsDataURL(blob);
    });
    return { x: left, y: top, data: url.split(',')[1] };
  };

  /** How the browser reads the finished file: its frames, and how far the last one is from what it should show, from 0 to 255. */
  window.check = async (file, png, pointer) => {
    await draw(png, pointer);
    const wanted = pixels().data;
    const bytes = Uint8Array.from(atob(file), (char) => char.charCodeAt(0));
    const decoder = new ImageDecoder({ data: bytes, type: 'image/webp' });
    await decoder.tracks.ready;
    const { frameCount, repetitionCount } = decoder.tracks.selectedTrack;
    const { image } = await decoder.decode({ frameIndex: frameCount - 1 });
    screen.drawImage(image, 0, 0);
    const error = pixels().data.reduce((sum, value, i) => sum + Math.abs(value - wanted[i]), 0);
    return { frameCount, repetitionCount, error: error / wanted.length };
  };
}

const pngUrl = (png) => `data:image/png;base64,${png.toString('base64')}`;

/** Frames that show the same become one. */
function join(frames) {
  const joined = [];
  for (const frame of frames) {
    const last = joined.at(-1);
    if (last && isDeepStrictEqual(last.pointer, frame.pointer) && last.png.equals(frame.png))
      last.ms += frame.ms;
    else joined.push({ ...frame });
  }
  return joined;
}

async function develop(browser, frames) {
  const last = frames.at(-1);
  const size = { width: last.png.readUInt32BE(16), height: last.png.readUInt32BE(20) };
  const page = await browser.newPage();
  // ImageDecoder, which checks the result, is only there on a page with https.
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('https://clip.invalid/');
  const arrow = `data:image/svg+xml,${encodeURIComponent(POINTER.replace('<svg ', '<svg width="20" height="22" '))}`;
  await page.evaluate(setUp, { ...size, scale: SCALE, arrow });

  const parts = [];
  for (const { png, pointer, ms } of [{ ...last, ms: COVER_MS }, ...join(frames)]) {
    const part = await page.evaluate((args) => window.encode(...args), [pngUrl(png), pointer, ms < BRIEF_MS]);
    if (part) parts.push({ ...part, image: Buffer.from(part.data, 'base64'), duration: ms });
    else parts.at(-1).duration += ms;
  }
  const file = animate(parts, { ...size, loop: ROUNDS });
  const result = await page.evaluate(
    (args) => window.check(...args),
    [file.toString('base64'), pngUrl(last.png), last.pointer],
  );
  if (result.frameCount !== parts.length || result.repetitionCount !== ROUNDS - 1 || result.error > 2) {
    throw new Error(`The browser reads the clip in another way: ${JSON.stringify(result)}`);
  }
  await page.close();
  return file;
}

const browser = await chromium.launch({ channel: 'chrome' });
// The browser is closed also when something fails, so that none is left running.
try {
  await Promise.all(
    langs.map(async (lang) => {
      const file = await develop(browser, await record(browser, lang));
      const name = `website/images/${lang}/clip.webp`;
      const { frames } = readAnimation(file);
      const seconds = frames.reduce((sum, { duration }) => sum + duration, 0) / 1000;
      const text = `${name}: ${frames.length} frames, ${seconds.toFixed(1)} s, ${(file.length / 1024).toFixed(0)} KB`;
      if (file.length > MOST_BYTES) throw new Error(`Too large. ${text}`);
      mkdirSync(`website/images/${lang}`, { recursive: true });
      writeFileSync(name, file);
      console.log(text);
    }),
  );
} finally {
  await browser.close();
}
