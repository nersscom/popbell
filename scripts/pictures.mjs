/**
 * Takes every picture of the README and the website, in English and Chinese, from a server that runs with
 * POPBELL_WEBSITE=1 and a model: node scripts/pictures.mjs http://127.0.0.1:8787
 * Names after the address take only those pictures: node scripts/pictures.mjs http://127.0.0.1:8787 unknown leads
 *
 * The website puts numbered marks next to some pictures. A mark stands outside the picture, on its left or right
 * edge, and a thin line leads from it to what it points at. Where that is gets measured here and written to
 * website/images/points.css, so a picture taken again after the console has changed keeps its marks, as long as
 * the elements are still found. The run fails if a line would have to cross text or a control. The width and height
 * that the pages give for each picture are written too.
 *
 * The assistant is shown as a visitor gets it: closed at first, then the small window, and full screen on a phone.
 * Only the pictures about the sidebar choose the sidebar, with the button that a visitor would use.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { LANGS, openShadows, openWindow } from './camera.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const only = process.argv.slice(3);
const wanted = (...names) => only.length === 0 || names.some((name) => only.includes(name));
/**
 * The demo shop has a ready answer for this question, so the picture is the same on every run. The first screen
 * of the website plays the same question and answer.
 */
const READY = { en: 'How long does it take to roast 200 g?', zh: '烘 200 克要几分钟？' };
/** What the buttons in the head of the window are called that choose another view. */
const VIEWS = { en: { wide: 'Large window', side: 'Sidebar' }, zh: { wide: '大窗口', side: '侧边栏' } };
/** Pages of the console, and how much of their height the picture shows where that is not all of it. */
const CONSOLE = { overview: 0, prep: 0, live: 0, leads: 520, channels: 520, gaps: 520 };
/** On a phone the website shows this page next to a longer text, so its picture is lower. */
const CONSOLE_NARROW = { gaps: 400 };
/** The address that the pictures show for the server, in place of the one of this machine. */
const PUBLIC_URL = 'https://popbell.example.com';
/**
 * What the numbered marks on a picture of the console point at: page → the elements, in the order of the numbers.
 * An element that begins or ends near an edge of the picture is best, because the line to it is short.
 */
const MARKS = {
  prep: (page) => [
    page.locator('.prep-headline, main h1').first(),
    page.locator('.needs, .prep-needs').first(),
  ],
  live: (page) => [
    page.locator('.live-row, .split-list li').first(),
    page.locator('.live-frame, .live-talk, .live-log').first(),
  ],
  leads: (page) => [page.locator('.letter-head, main li').first()],
  // The box around the line of code, which also holds the button that copies it.
  channels: (page) => [
    page
      .locator('pre, code')
      .filter({ hasText: 'popbell.js' })
      .first()
      .locator('xpath=ancestor::*[.//button][1]'),
  ],
  gaps: (page) => [page.locator('.gap, main li').first()],
};
/** Every picture twice: "widget.webp", and "widget-s.webp" as it looks on a phone. */
const SIZES = [
  { suffix: '', viewport: { width: 1000, height: 640 } },
  { suffix: '-s', viewport: { width: 420, height: 600 } },
];
/** A tablet in a shop. */
const SCREEN = { width: 1024, height: 660 };
/** The picture of the field for contact details on a phone is taller than the others. */
const LEAD_HEIGHT = 760;
/**
 * The picture of an answer with its sentence marked on the page shows a smaller part of the screen. The website
 * shows it at little more than half this width, and the text in it should still be readable there. The window
 * stands in front of the sentence and gives up height for it, so the screen is taller than the picture, which is
 * its lower right part: there the sentence and the answer are close together, and no line is cut at the top.
 */
const ANSWER = { screen: { width: 800, height: 800 }, shown: { width: 788, height: 504 } };
/** Wide pictures once more at this width, for screens on which the website shows them small. */
const SMALLER = 1200;
/** The navigation of the console, which the pictures leave out. */
const NAV = 236;

const browser = await chromium.launch({ channel: 'chrome' });
const open = (lang, viewport) => openWindow(browser, lang, viewport);

/** Playwright has no WebP, but the browser does. `width`: scaled down to that many pixels. */
async function toWebp(png, width) {
  const page = await browser.newPage();
  const data = await page.evaluate(
    async ([src, width]) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = width ?? image.width;
      canvas.height = Math.round((image.height * canvas.width) / image.width);
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/webp', 0.86);
    },
    [`data:image/png;base64,${png.toString('base64')}`, width],
  );
  await page.close();
  return Buffer.from(data.split(',')[1], 'base64');
}

/** Picture → number of the mark → { y: height in percent, l: length of its line in percent of the width, r: 1 on the right edge }. */
const points = new Map();
/** Language and name of each picture taken → its size in pixels. */
const sizes = new Map();

/**
 * Finds the place of a mark for each element: outside the picture on its left or right edge, at a height of the
 * element at which a straight line from the edge to the element crosses no text and no control. An element that
 * is not there gets no mark. If an element has no such place the run fails: a mark on top of what the picture
 * shows is worse than a missing picture.
 */
async function mark(page, lang, name, locators, clip) {
  const area = clip ?? { x: 0, y: 0, ...page.viewportSize() };
  const found = {};
  const narrow = name.endsWith('-s');
  for (const [i, locator] of locators.entries()) {
    const place =
      (await locator.count()) > 0 ? await locator.evaluate(placeOfMark, { ...area, narrow }) : null;
    if (place === 'covered') {
      throw new Error(
        `${lang}/${name}: the line to mark ${i + 1} would cross text or a control. Choose another element.`,
      );
    }
    // The website shows every mark of a wide picture, so one without a place there is a changed page.
    if (!place && !narrow) {
      throw new Error(
        `${lang}/${name}: nothing in the picture for mark ${i + 1}. MARKS needs another element.`,
      );
    }
    if (place) found[i + 1] = place;
  }
  points.set(`${lang}/${name}`, { marks: found, size: `${area.width} / ${area.height}` });
}

/**
 * Brings what gets a mark into the picture and returns the height the picture needs for it: more than planned
 * if the window has room, and with the page scrolled if it has not.
 */
async function fit(page, locators, clip, most) {
  let lowest = 0;
  for (const locator of locators) {
    await locator
      .first()
      .waitFor({ timeout: 4000 })
      .catch(() => {});
    if ((await locator.count()) === 0) continue;
    // Of a tall element its upper part is enough.
    const box = await locator.evaluate((element) => element.getBoundingClientRect().toJSON());
    lowest = Math.max(lowest, Math.min(box.bottom, box.top + 200));
  }
  const needed = Math.ceil(lowest) + 48;
  if (needed <= clip.height) return clip.height;
  if (needed <= most) return needed;
  await locators.at(-1).evaluate((element, by) => {
    for (let box = element.parentElement; box; box = box.parentElement) {
      if (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)) {
        box.scrollTop += by;
        return;
      }
    }
    scrollBy(0, by);
  }, needed - most);
  await page.waitForTimeout(300);
  return most;
}

/**
 * Runs in the page. The height, at `area.height` or a little less, at which the lower edge of the picture crosses
 * no line of text and no control.
 */
function cleanCut(area) {
  const spans = [];
  const add = (box) => {
    if (box.height > 0 && box.right > area.x && box.left < area.x + area.width) {
      spans.push([box.top - 5, box.bottom + 5]);
    }
  };
  const seen = (element) => element?.checkVisibility({ visibilityProperty: true });
  // Also inside the assistant, which lives in a shadow tree.
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.data.trim() || !seen(node.parentElement)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) add(line);
        continue;
      }
      if (node.shadowRoot) walk(node.shadowRoot);
      if (node.matches('button, input, select, textarea, img, svg') && seen(node))
        add(node.getBoundingClientRect());
    }
  };
  walk(document.body);
  const edge = area.y + area.height;
  for (let y = edge; y > edge - 90; y -= 1) {
    if (!spans.some(([top, bottom]) => top < y && y < bottom)) return y - area.y;
  }
  return area.height;
}

/** Runs in the page. `area` is the part of the window that the picture shows, `area.narrow` says that it is a phone. */
function placeOfMark(element, area) {
  const box = element.getBoundingClientRect();
  const left = Math.max(box.left, area.x);
  const right = Math.min(box.right, area.x + area.width);
  const top = Math.max(box.top, area.y);
  const bottom = Math.min(box.bottom, area.y + area.height);
  if (left >= right || top >= bottom) return null;
  // What the visitor sees at a point, also inside the assistant.
  const at = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const taken = (x, y) => {
    const hit = at(x, y);
    if (!hit) return false;
    if (hit.closest('button, a[href], input, select, textarea, label, img, svg, [role=button]')) return true;
    for (const node of hit.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        if (x >= line.left && x <= line.right && y >= line.top - 2 && y <= line.bottom + 2) return true;
      }
    }
    return false;
  };
  const free = (from, to, y) => {
    for (let x = from; x <= to; x += 3) if (taken(x, y)) return false;
    return true;
  };
  // Near the top of the element first: that is where its title stands.
  const heights = [14, 26, 40, 60, (bottom - top) / 2].filter((down) => down < bottom - top);
  const sides = [
    { r: 0, from: area.x + 1, to: left - 2 },
    { r: 1, from: right + 2, to: area.x + area.width - 1 },
  ]
    // A phone has room for a mark on one side only, and the website keeps the left one free.
    .filter((side) => !area.narrow || side.r === 0)
    .sort((a, b) => a.to - a.from - (b.to - b.from));
  for (const { r, from, to } of sides) {
    for (const down of heights) {
      const y = top + down;
      if (free(from, to, y)) {
        return {
          y: (((y - area.y) / area.height) * 100).toFixed(1),
          l: ((Math.max(to - from, 0) / area.width) * 100).toFixed(1),
          r,
        };
      }
    }
  }
  return 'covered';
}

/**
 * One rule for each picture and language. A picture "name-s" is what a phone gets in place of "name", so its
 * marks also apply to "name" on a narrow screen. Pictures that this run did not take keep the marks they had.
 * The website has a test that every mark has a place on a wide screen (tests/e2e/website.test.ts).
 */
function writePoints() {
  const file = 'website/images/points.css';
  const rule = /:lang\((\w+)\) \[data-shot="([\w-]+)"\]( img)? \{([^}]*)\}/g;
  const old = existsSync(file) ? readFileSync(file, 'utf8').split('@media')[0] : '';
  const all = new Map();
  for (const [, lang, name, img, body] of old.matchAll(rule)) {
    const key = `${lang}/${name}`;
    const found = all.get(key) ?? { marks: {} };
    if (img) found.size = /aspect-ratio: ([\d.]+ \/ [\d.]+)/.exec(body)?.[1];
    for (const [, letter, n, value] of body.matchAll(/--([ylr])(\d): ([\d.]+)/g)) {
      found.marks[n] ??= {};
      found.marks[n][letter] = value;
    }
    all.set(key, found);
  }
  for (const [key, found] of points) all.set(key, found);
  const block = (key, name, indent) => {
    const { marks, size } = all.get(key);
    const lines = Object.entries(marks).flatMap(([n, { y, l, r }]) => [
      `--y${n}: ${Number(y)}%;`,
      `--l${n}: ${Number(l)};`,
      `--r${n}: ${Number(r)};`,
      `--o${n}: 1;`,
    ]);
    // What the wide picture points at and the narrow one does not show gets no mark on a narrow screen.
    const wide = indent ? (all.get(key.slice(0, -2))?.marks ?? {}) : {};
    for (const n of Object.keys(wide)) if (!marks[n]) lines.push(`--o${n}: 0;`);
    const selector = `${indent}:lang(${key.split('/')[0]}) [data-shot="${name}"]`;
    const inner = lines.map((line) => `${indent}  ${line}\n`).join('');
    // The height of a picture depends on where its lower edge found room, so the page takes the shape from here.
    const shape = size ? `${selector} img {\n${indent}  aspect-ratio: ${size};\n${indent}}\n` : '';
    return `${selector} {\n${inner}${indent}}\n${shape}`;
  };
  const keys = [...all.keys()].filter((key) => Object.keys(all.get(key).marks).length > 0).sort();
  const small = keys.filter((key) => key.endsWith('-s'));
  const css =
    '/* Made by scripts/pictures.mjs: the shape of each picture and where its numbered marks stand. Do not edit by hand. */\n' +
    keys.map((key) => block(key, key.split('/')[1], '')).join('') +
    (small.length > 0
      ? `@media (max-width: 640px) {\n${small.map((key) => block(key, key.split('/')[1].slice(0, -2), '  ')).join('')}}\n`
      : '');
  writeFileSync(file, css);
}

/** The pages keep the place of each picture free while it loads, so they have to know its size. */
function writeSizes() {
  for (const [lang, file] of [
    ['en', 'website/index.html'],
    ['zh', 'website/zh.html'],
  ]) {
    const html = readFileSync(file, 'utf8').replace(
      /(<(?:source|img)[^>]*? src(?:set)?="images\/(\w+)\/([\w-]+)\.webp"[^>]*?) width="\d+" height="\d+"/g,
      (tag, before, of, name) => {
        const size = of === lang && sizes.get(`${of}/${name}`);
        return size ? `${before} width="${size.width}" height="${size.height}"` : tag;
      },
    );
    writeFileSync(file, html);
  }
}

async function save(page, lang, name, clip) {
  await page.mouse.move(300, 5);
  await page.waitForTimeout(600);
  const png = await page.screenshot({ clip });
  sizes.set(`${lang}/${name}`, { width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
  writeFileSync(`website/images/${lang}/${name}.webp`, await toWebp(png));
  if (!name.endsWith('-s')) {
    writeFileSync(`website/images/${lang}/${name}-${SMALLER}.webp`, await toWebp(png, SMALLER));
  }
  return png;
}

/** A visitor of the demo shop who has asked `question`. */
async function visitor(lang, viewport, path, question) {
  const context = await open(lang, viewport);
  await openShadows(context);
  const page = await context.newPage();
  await page.goto(base + LANGS[lang].demo + path);
  await page.evaluate(
    (q) =>
      new Promise((done) => {
        window.Popbell.push(['on', 'answer', done]);
        window.Popbell.push(['ask', q]);
      }),
    question,
  );
  await page.waitForTimeout(400);
  return page;
}

/** Shows the assistant as a large window or as a sidebar, with the button a visitor uses for it. */
async function choose(page, lang, view) {
  await page.getByRole('button', { name: VIEWS[lang][view], exact: true }).click();
  await page.waitForTimeout(900);
}

/** Goes to the source of the answer: the page scrolls to the sentence, marks it, and the window makes room for it. */
async function toSource(page) {
  await page.locator('.src em').first().click();
  await page.waitForTimeout(2000);
}

/**
 * The answer in the small window, and the sentence behind it marked on the page. On a phone the assistant fills
 * the screen and would close on the way to the source, so that picture shows the answer.
 */
async function answer(lang, { suffix, viewport }) {
  if (!wanted('answer')) return;
  const { screen, shown } = ANSWER;
  const page = await visitor(lang, suffix ? viewport : screen, 'guide.html', READY[lang]);
  if (suffix) return save(page, lang, `answer${suffix}`);
  await toSource(page);
  const clip = { x: screen.width - shown.width, y: screen.height - shown.height, ...shown };
  await share(lang, await save(page, lang, 'answer', clip));
}

/** The same answer in the sidebar, next to the page. */
async function sidebar(lang, { suffix, viewport }) {
  if (suffix || !wanted('sidebar')) return;
  const page = await visitor(lang, viewport, 'guide.html', READY[lang]);
  await choose(page, lang, 'side');
  await toSource(page);
  await save(page, lang, 'sidebar');
}

async function lead(lang, { suffix, viewport }) {
  if (!wanted('lead')) return;
  // Taller on a phone, so that question, answer and field fit without scrolling.
  const size = suffix ? { ...viewport, height: LEAD_HEIGHT } : viewport;
  const page = await visitor(lang, size, 'product.html', LANGS[lang].howMuch);
  await page.locator('.card.lead input').fill(LANGS[lang].contact);
  // All the way down: there the button that leads to the newest message is gone.
  await page.locator('.card.lead').evaluate((card) => {
    card.scrollIntoView({ block: 'end' });
    for (let box = card.parentElement; box; box = box.parentElement) box.scrollTop = box.scrollHeight;
  });
  await page.waitForTimeout(500);
  const marks = [page.locator('.a').last(), page.locator('.card.lead')];
  // On a phone as far down as the field. What follows it is not what the picture is about.
  const clip = suffix ? await downTo(page, marks[1]) : undefined;
  await mark(page, lang, `lead${suffix}`, marks, clip);
  await save(page, lang, `lead${suffix}`, clip);
}

/** The window from its top to a little below `locator`, ending where no line of text is cut. */
async function downTo(page, locator, below = 30) {
  const bottom = await locator.evaluate((element) => element.getBoundingClientRect().bottom);
  const clip = { x: 0, y: 0, width: page.viewportSize().width, height: Math.ceil(bottom) + below };
  return { ...clip, height: await page.evaluate(cleanCut, clip) };
}

/** The assistant says that the pages do not answer this. Only as on a phone, and as far down as its offer to take a message. */
async function unknown(lang, { suffix, viewport }) {
  if (!suffix || !wanted('unknown')) return;
  const page = await visitor(lang, viewport, 'product.html', LANGS[lang].unknown);
  const marks = [page.locator('.a').last(), page.locator('.card').last()];
  const clip = await downTo(page, marks[1]);
  await mark(page, lang, `unknown${suffix}`, marks, clip);
  await save(page, lang, `unknown${suffix}`, clip);
}

/** Somebody asks the shop in a language that its pages are not in. Only as on a phone, down to the sources. */
async function foreign(lang, { suffix, viewport }) {
  if (!suffix || !wanted('foreign')) return;
  // Taller, so that the whole answer fits and no button to scroll down lies over it.
  const page = await visitor(
    lang,
    { ...viewport, height: LEAD_HEIGHT },
    'guide.html',
    LANGS[lang].foreign.ask,
  );
  const marks = [page.locator('.a').last(), page.locator('.src').last()];
  // Not as far as the buttons under the sources.
  const clip = await downTo(page, marks[1], 8);
  await mark(page, lang, `foreign${suffix}`, marks, clip);
  await save(page, lang, `foreign${suffix}`, clip);
}

/** The chat page as it fills a tablet in a shop. The demo shops have it switched off, so it is switched on. */
async function screen(lang, { suffix }) {
  if (suffix || !wanted('screen')) return;
  const context = await open(lang, SCREEN);
  await openShadows(context);
  const page = await context.newPage();
  await page.goto(`${base}/chat/${LANGS[lang].site}?lang=${lang}`);
  await page.waitForFunction(() => window.Popbell);
  await page.evaluate(
    (q) =>
      new Promise((done) => {
        window.Popbell.push(['on', 'answer', done]);
        window.Popbell.push(['ask', q]);
      }),
    LANGS[lang].onScreen,
  );
  await page.waitForTimeout(600);
  await save(page, lang, 'screen');
}

/**
 * The same part of the shop's price page three times, as a visitor can have the assistant: in the small window in
 * which it opens, in the large window, and as a sidebar. The website plays the change from the first to the last
 * with a pointer, so where the button for the sidebar is in the first picture is written down as its mark.
 */
async function room(lang, { suffix, viewport }) {
  if (suffix || !wanted('room')) return;
  const page = await visitor(lang, viewport, 'pricing.html', LANGS[lang].scale);
  // Whatever stands at the top of the page now is put there again in each picture.
  const bundles = page.locator('.bundle').first();
  const show = async (name) => {
    await bundles.evaluate((card) => {
      scrollBy({ top: card.getBoundingClientRect().top - 150, behavior: 'instant' });
    });
    await save(page, lang, name);
  };
  await show('room-small');
  const button = await page
    .getByRole('button', { name: VIEWS[lang].side, exact: true })
    .evaluate((element) => element.getBoundingClientRect().toJSON());
  const { width, height } = viewport;
  const place = {
    y: (((button.y + button.height / 2) / height) * 100).toFixed(1),
    l: (((button.x + button.width / 2) / width) * 100).toFixed(1),
    r: 0,
  };
  points.set(`${lang}/room-small`, { marks: { 1: place }, size: `${width} / ${height}` });
  await choose(page, lang, 'wide');
  await show('room-wide');
  await choose(page, lang, 'side');
  await show('room-side');
}

/** From the trial console, where every number is an example. */
async function owner(lang, { suffix, viewport }) {
  const names = Object.keys(CONSOLE).filter((name) => wanted(name));
  if (names.length === 0) return;
  const nav = suffix ? 0 : NAV;
  const { width, height } = viewport;
  const page = await (await open(lang, { width: width + nav, height })).newPage();
  // The console shows the address of the server in the line of code. The one of this machine would be of no use.
  // It arrives with the answer to the login and with every later look at the session.
  await page.route(/\/api\/(me|login)$/, async (route) => {
    const response = await route.fetch();
    const json = await response.json().catch(() => null);
    if (json?.publicUrl) await route.fulfill({ response, json: { ...json, publicUrl: PUBLIC_URL } });
    else await route.fulfill({ response });
  });
  await page.goto(`${base}/try/?lang=${lang}#/sites/${LANGS[lang].site}/overview`);
  await page.locator('button[type=submit]').click();
  await page.locator('.shell').waitFor();
  await page.addStyleTag({ content: '.trial-note { display: none !important }' });
  for (const name of names) {
    await page.evaluate((hash) => {
      location.hash = hash;
    }, `#/sites/${LANGS[lang].site}/${name}`);
    await page.waitForTimeout(1200);
    // Every page from its top, whatever the one before left behind.
    await page.evaluate(() => {
      for (const box of document.querySelectorAll('*')) if (box.scrollTop > 0) box.scrollTop = 0;
    });
    if (name === 'live') await page.locator('.live-row').last().click();
    const clip = { x: nav, y: 0, width, height: (suffix && CONSOLE_NARROW[name]) || CONSOLE[name] || height };
    if (MARKS[name]) {
      const marks = MARKS[name](page);
      clip.height = await fit(page, marks, clip, height);
      clip.height = await page.evaluate(cleanCut, clip);
      await mark(page, lang, `${name}${suffix}`, marks, clip);
    }
    await save(page, lang, `${name}${suffix}`, clip);
  }
}

/** What chat tools and social networks show next to a link to the website. */
async function share(lang, png) {
  const { title, note } = LANGS[lang];
  const inter = readFileSync('website/fonts/inter-latin.woff2').toString('base64');
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/woff2;base64,${inter}) }
    body { margin: 0; height: 630px; overflow: hidden; background: #17382d; color: #f1f6f1; position: relative;
      font: 26px/1.4 Inter, "PingFang SC", "Noto Sans CJK SC", sans-serif }
    header { position: absolute; left: 64px; top: 56px; display: flex; gap: 14px; align-items: center;
      font-weight: 700; font-size: 34px }
    svg { fill: #ffe17a }
    h1 { position: absolute; left: 64px; top: 172px; width: 470px; margin: 0; font-size: ${lang === 'zh' ? 48 : 42}px; line-height: 1.3; text-wrap: balance;
      word-break: ${lang === 'zh' ? 'keep-all' : 'normal'} }
    mark { background: #ffe17a; color: #17382d; padding: 0 5px; margin: 0 -5px; border-radius: 4px;
      box-decoration-break: clone; -webkit-box-decoration-break: clone }
    p { position: absolute; left: 64px; bottom: 56px; margin: 0; color: #b9cdc2 }
    figure { position: absolute; left: 580px; top: 64px; width: 620px; height: 566px; margin: 0; overflow: hidden;
      border-radius: 14px 0 0 }
    img { position: absolute; right: 0; top: 0; height: 100% }
  </style><header><svg width="44" height="44" viewBox="0 0 24 24"><path d="M10.7 3h2.6v2.3a8.6 8.6 0 0 1 7.3 8.5H3.4a8.6 8.6 0 0 1 7.3-8.5V3ZM2.5 15.6h19v3h-9L8 22v-3.4H2.5v-3Z"/></svg>Popbell</header>
  <h1>${title}</h1><p>${note}</p><figure><img src="data:image/png;base64,${png.toString('base64')}"></figure>`);
  await page.locator('img').evaluate((image) => Promise.all([image.decode(), document.fonts.ready]));
  writeFileSync(`website/images/${lang}/share.png`, await page.screenshot());
  await page.close();
}

for (const lang of Object.keys(LANGS)) mkdirSync(`website/images/${lang}`, { recursive: true });
// The browser is closed also when a picture fails, so that none is left running.
try {
  await Promise.all(
    Object.keys(LANGS).flatMap((lang) =>
      SIZES.flatMap((size) => [
        answer(lang, size),
        sidebar(lang, size),
        lead(lang, size),
        unknown(lang, size),
        foreign(lang, size),
        screen(lang, size),
        room(lang, size),
        owner(lang, size),
      ]),
    ),
  );
  writePoints();
  writeSizes();
} finally {
  await browser.close();
}
