/** What the pages do beyond plain HTML. Nothing here is needed to read them. */
window.Popbell ||= [];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Buttons that put a question to the assistant, open it, or lead to a person. Calls made before popbell.js has
// loaded wait in the queue.
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-ask], [data-person], [data-open]');
  if (!button) return;
  const { ask, open } = button.dataset;
  // `open` names the view, as in the button that opens the sidebar.
  window.Popbell.push(
    ask ? ['ask', ask] : open === undefined ? ['talkToHuman'] : ['open', open || undefined],
  );
});

/** Calls back once, when `share` of the element can be seen. */
function whenSeen(element, callback, share = 0.6) {
  const sight = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return;
      sight.disconnect();
      callback();
    },
    { threshold: share },
  );
  sight.observe(element);
}

/** Chinese takes about a token per character, other scripts one for three or four letters: as the assistant counts. */
const DENSE = /[\u2e80-\u9fff\uff00-\uffef]/;
/** The assistant types a ready answer at 300 tokens a second. Here it is slower, so that the eye can follow. */
const TOKENS_PER_MS = 0.045;
/** What happens in the demonstration, in this order. The style sheet says what each step looks like. */
const STEPS = ['open', 'ask', 'answer', 'cite', 'press', 'jump', 'duck', 'mark'];

/**
 * The demonstration on the first screen: a visitor opens the assistant, types a question, the answer is typed, and a
 * click on its source scrolls the page to the sentence and marks it. It plays once, when it is seen.
 */
function stage(el) {
  const part = (selector) => el.querySelector(selector);
  const view = part('.st-view');
  const roll = part('.st-roll');
  const hand = part('.st-hand');
  const source = part('.st-src');
  const field = part('.st-in b');
  const mark = part('.st-mark');
  /** The number of the source behind the sentence, and the same number in the list of sources. */
  const numbers = [part('.st-text .st-n'), part('.st-src .st-n')];
  const again = el.parentElement.querySelector('[data-replay]');
  const question = part('.st-q span').textContent;
  const words = inWords(part('.st-a'));
  /** Every run has a number, so that an older one stops at its next pause when a newer one begins. */
  let run = 0;
  let strokes = [];
  let width = 0;

  const pause = (ms, mine) => new Promise((go, stop) => setTimeout(() => (mine === run ? go() : stop()), ms));
  const frame = (mine) =>
    new Promise((go, stop) => requestAnimationFrame((now) => (mine === run ? go(now) : stop())));
  /** `step` and all that follows it has not happened yet. Without one, everything has. */
  const before = (step) => {
    if (step) el.dataset.before = STEPS.slice(STEPS.indexOf(step)).join(' ');
    else delete el.dataset.before;
  };
  const reach = (step) => {
    el.dataset.before = STEPS.slice(STEPS.indexOf(step) + 1).join(' ');
  };
  const clear = () => {
    for (const stroke of strokes) stroke.remove();
    strokes = [];
  };
  /** Goes to a state without the movement that leads there. */
  const cut = (step) => {
    el.classList.add('cut');
    el.classList.remove('typing', 'ping', 'self');
    field.textContent = '';
    clear();
    for (const word of words) word.className = step ? 'st-w' : 'st-w on';
    before(step);
    void el.offsetWidth;
    el.classList.remove('cut');
  };
  /** Moves the pointer to a place in `target`, given as shares of its width and height. */
  const point = (target, x = 0.5, y = 0.5) => {
    const from = view.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    hand.style.transform = `translate(${to.left - from.left + to.width * x}px, ${to.top - from.top + to.height * y}px)`;
  };
  const middle = (box) => box.top + box.height / 2;
  /** Changes where the page comes to rest, without moving it now. */
  const rest = (at) => {
    el.classList.add('cut');
    if (at) view.style.setProperty('--st-at', `${at}px`);
    else view.style.removeProperty('--st-at');
    void el.offsetWidth;
    el.classList.remove('cut');
  };
  const tap = () => {
    hand.classList.remove('tap');
    void hand.offsetWidth;
    hand.classList.add('tap');
  };

  /** Wraps each word, so that they can appear one after another while the lines stay as they are. */
  function inWords(answer) {
    const spans = [];
    for (const node of [...answer.childNodes]) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const pieces = node.data.match(/[\u2e80-\u9fff\uff00-\uffef]|[^\s\u2e80-\u9fff\uff00-\uffef]+\s*|\s+/g);
      node.replaceWith(
        ...(pieces ?? []).map((piece) => {
          const span = document.createElement('span');
          span.className = 'st-w on';
          span.textContent = piece;
          spans.push(span);
          return span;
        }),
      );
    }
    return spans;
  }

  async function write(mine) {
    let budget = 0;
    let last = await frame(mine);
    for (let i = 0; i < words.length; ) {
      const now = await frame(mine);
      // A window that was in the background for a while does not write everything at once.
      budget += Math.min(now - last, 50) * TOKENS_PER_MS;
      last = now;
      words[i - 1]?.classList.remove('at');
      for (; i < words.length && budget > 0; i++) {
        const { classList, textContent } = words[i];
        classList.add('on');
        budget -= DENSE.test(textContent) ? 1 : textContent.length * 0.3;
      }
      words[i - 1].classList.add('at');
    }
    words.at(-1).classList.remove('at');
  }

  /**
   * Draws the mark like a pen: line by line, each from left to right. The strokes lie exactly where the background
   * of the sentence appears afterwards, which also fits when the lines break anew.
   */
  async function draw(mine) {
    const origin = roll.getBoundingClientRect();
    let delay = 0;
    const drawn = [...mark.getClientRects()].map((line) => {
      const stroke = document.createElement('i');
      stroke.className = 'st-pen';
      stroke.style.cssText = `left:${line.left - origin.left}px;top:${line.top - origin.top}px;width:${line.width}px;height:${line.height}px`;
      roll.append(stroke);
      strokes.push(stroke);
      const duration = 180 + line.width * 0.6;
      const pen = stroke.animate(
        { transform: ['scaleX(0)', 'scaleX(1)'] },
        { duration, delay, easing: 'cubic-bezier(0.4, 0, 0.3, 1)', fill: 'both' },
      );
      delay += duration + 70;
      return pen.finished;
    });
    await Promise.all(drawn);
    await pause(0, mine);
  }

  /**
   * Where the sentence comes to stand beside the window, the page scrolls so far that the number behind the sentence
   * is level with the same number in the list of sources, and a straight line can join the two.
   */
  function level() {
    rest();
    if (!getComputedStyle(view).getPropertyValue('--st-beside')) return;
    const [here, there] = numbers.map((number) => middle(number.getBoundingClientRect()));
    const { top, height } = view.getBoundingClientRect();
    const at = there - top + roll.getBoundingClientRect().bottom - here;
    if (at > height * 0.3 && at < height * 0.85) rest(at);
  }

  function tie() {
    const [from, to] = numbers.map((number) => number.getBoundingClientRect());
    if (to.left - from.right < 24 || Math.abs(middle(from) - middle(to)) > 2) return;
    const origin = view.getBoundingClientRect();
    const line = document.createElement('i');
    line.className = 'st-tie';
    line.style.cssText = `left:${from.right - origin.left + 4}px;top:${middle(from) - origin.top - 1}px;width:${to.left - from.right - 8}px`;
    view.append(line);
    strokes.push(line);
    line.animate(
      { transform: ['scaleX(0)', 'scaleX(1)'] },
      { duration: 380, delay: 120, easing: 'cubic-bezier(0.4, 0, 0.3, 1)', fill: 'both' },
    );
  }

  /** From the click on the source to the marked sentence. */
  async function jump(mine) {
    reach('press');
    level();
    await pause(260, mine);
    reach('jump');
    await pause(880, mine);
    reach('duck');
    await pause(380, mine);
    await draw(mine);
    // The sentence takes its own background, and the strokes that lie on it are no longer needed.
    reach('mark');
    clear();
    delete el.dataset.before;
    el.classList.add('ping');
    tie();
    again.hidden = false;
  }

  async function play() {
    const mine = ++run;
    cut('open');
    hand.style.transform = `translate(${view.clientWidth * 0.46}px, ${view.clientHeight * 0.6}px)`;
    await pause(500, mine);
    point(part('.st-bell'));
    await pause(780, mine);
    tap();
    reach('open');
    await pause(250, mine);
    // Out of the way of what is typed and answered.
    point(part('.st-list'), 0.8, 0.72);
    await pause(450, mine);
    el.classList.add('typing');
    const each = Math.min(140, Math.max(36, 1400 / question.length));
    for (const letter of question) {
      field.textContent += letter;
      await pause(each, mine);
    }
    await pause(320, mine);
    el.classList.remove('typing');
    field.textContent = '';
    reach('ask');
    await pause(450, mine);
    reach('answer');
    await write(mine);
    await pause(150, mine);
    reach('cite');
    await pause(550, mine);
    point(source, 0.4);
    await pause(780, mine);
    tap();
    await jump(mine);
  }
  /** A run that a newer one has stopped ends with a rejection, which is nothing to report. */
  const start = (action) => action().catch(() => {});

  cut('open');
  whenSeen(el, () => start(play), 0.75);
  again.addEventListener('click', () => start(play));
  // A click on the source in the picture does what it does in the real assistant.
  source.addEventListener('click', () => {
    if (el.dataset.before) return;
    const mine = ++run;
    cut('press');
    el.classList.add('self');
    start(() => jump(mine));
  });
  // The pointer, the strokes of the pen and the line were measured for one width. At another, the picture goes to
  // its end as the style sheet alone shows it.
  new ResizeObserver(() => {
    if (width && width !== view.clientWidth) {
      if (el.dataset.before) {
        run++;
        again.hidden = false;
      }
      cut();
      rest();
    }
    width = view.clientWidth;
  }).observe(view);
}

/**
 * A visitor changes the small window into a sidebar with a button in its head. That is played once: the picture
 * of the small window, a pointer that goes to that button, and the picture of the sidebar. A choice made by hand
 * ends it.
 */
function room(el) {
  const [small, , side] = el.querySelectorAll('input');
  const hand = document.createElement('i');
  hand.className = 'room-hand';
  el.querySelector('.room-pics').append(hand);
  let touched = false;
  el.addEventListener('change', () => {
    touched = true;
    hand.remove();
  });
  // Setting `checked` here is no "change", so only the visitor counts as having chosen.
  const steps = [
    [900, () => hand.classList.add('go')],
    [1000, () => hand.classList.add('tap')],
    [
      260,
      () => {
        side.checked = true;
      },
    ],
    [700, () => hand.classList.remove('go')],
  ];
  const next = () => {
    const [wait, step] = steps.shift() ?? [];
    if (!step || touched) return;
    setTimeout(() => {
      if (touched) return;
      step();
      next();
    }, wait);
  };
  small.checked = true;
  whenSeen(el, next);
}

/** The squares fill up one after another. */
function tally(el) {
  const squares = [...el.children];
  squares.forEach((square, i) => {
    square.style.transitionDelay = `${i * 9}ms`;
  });
  el.classList.add('wait');
  whenSeen(el, () => el.classList.remove('wait'));
}

/**
 * The list of contents of a page of text. Beside the text it says which part is being read. Above the text, on a
 * narrow screen, it folds behind a button with its own name, so that the text begins on the first screen.
 */
function contents(nav) {
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const places = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))));
  let asked = false;
  const mark = () => {
    asked = false;
    // The part whose beginning has passed the upper third of the window is the one that is being read.
    const read = places.filter((place) => place && place.getBoundingClientRect().top < innerHeight / 3).pop();
    links.forEach((link, i) => {
      if (places[i] === read) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  };
  addEventListener(
    'scroll',
    () => {
      if (!asked) requestAnimationFrame(mark);
      asked = true;
    },
    { passive: true },
  );
  mark();

  const fold = document.createElement('button');
  fold.type = 'button';
  fold.className = 'page-nav-fold';
  fold.textContent = nav.getAttribute('aria-label');
  fold.setAttribute('aria-expanded', 'false');
  fold.addEventListener('click', () => {
    fold.setAttribute('aria-expanded', String(fold.getAttribute('aria-expanded') !== 'true'));
  });
  // After the jump the list would stand between the reader and the part that was chosen.
  nav.addEventListener('click', (event) => {
    if (event.target.closest('a')) fold.setAttribute('aria-expanded', 'false');
  });
  nav.prepend(fold);
}
document.querySelectorAll('.page-nav').forEach(contents);

/** The way back up from far down a page, also after a jump to one of its parts. It stays away on the first screens. */
function wayUp(head) {
  const label = document.documentElement.lang.startsWith('zh') ? '回到顶部' : 'Back to top';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'to-top';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>';
  button.hidden = true;
  button.addEventListener('click', () => {
    scrollTo({ top: 0 });
    // The button is about to disappear. Whoever uses the keyboard goes on from the top as well.
    head.querySelector('a').focus({ preventScroll: true });
  });
  document.body.append(button);
  // The head of the page counts as near until it is a whole window further up.
  new IntersectionObserver(
    ([entry]) => {
      button.hidden = entry.isIntersecting;
    },
    { rootMargin: '100% 0px 0px' },
  ).observe(head);
}
if ('IntersectionObserver' in window) wayUp(document.querySelector('.top'));

/** A button on every block of code of a page of text that copies it. Browsers copy only on pages with HTTPS. */
function copyButton(pre) {
  const [copy, copied] = document.documentElement.lang.startsWith('zh')
    ? ['复制', '已复制']
    : ['Copy', 'Copied'];
  const box = document.createElement('div');
  box.className = 'code-box';
  pre.replaceWith(box);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy';
  button.textContent = copy;
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(pre.textContent);
    button.textContent = copied;
    button.dataset.done = '';
    setTimeout(() => {
      button.textContent = copy;
      delete button.dataset.done;
    }, 1600);
  });
  box.append(pre, button);
}
if (navigator.clipboard) document.querySelectorAll('.page pre').forEach(copyButton);

if (!calm && 'IntersectionObserver' in window) {
  document.querySelectorAll('[data-stage]').forEach(stage);
  document.querySelectorAll('[data-room]').forEach(room);
  document.querySelectorAll('.tally').forEach(tally);
}
