import type {
  BootRequest,
  BootResponse,
  ChatMessage,
  PageContext,
  Source,
  SuggestRequest,
  SuggestResponse,
  WidgetConfig,
  WidgetTexts,
} from '../shared/api.ts';
import { type Bridge, createBridge } from './bridge.ts';
import { createClient, RequestError } from './client.ts';
import { createConversation, type TabMessage, type Turn } from './conversation.ts';
import { createDock } from './dock.ts';
import { addStyles, h, listen, safe } from './dom.ts';
import { showPassage } from './highlight.ts';
import { createHuman } from './human.ts';
import { langOf, noticeText, setLang, stateText, t, uiLang } from './i18n.ts';
import { createIdentity } from './identity.ts';
import { safeLink } from './markdown.ts';
import { onNavigate } from './navigation.ts';
import { cleanUrl, describePage, readPage } from './page.ts';
import { copyText } from './patch.ts';
import { nextIdentity, type Screen } from './screen.ts';
import { createSession } from './session.ts';
import { type App, isPhone, pageLabel, readJson, type Snapshot, samePage, type UiState } from './state.ts';
import { cookieStore, webStore } from './storage.ts';
import css from './styles.css';
import { createTheme } from './theme.ts';
import { shownText } from './translation.ts';
import { answerText } from './ui/answer.ts';
import { mountInlineBoxes, updateInlineBoxes } from './ui/inline.ts';
import { createLauncher, type Launcher } from './ui/launcher.ts';
import { createPanel, type Panel, VIEWS, type View } from './ui/panel.ts';
import { createSelectionAsk } from './ui/selection.ts';

export interface Options {
  origin: string;
  site: string;
  lang?: string;
  /** Parent domain for sharing the conversation between subdomains. */
  domain?: string;
  /** No launcher: the site opens the panel itself. */
  hidden: boolean;
  /** Visitors may show the panel beside the page, which narrows the page. */
  sidebar: boolean;
  /** This is the chat page: the panel fills it, and there is no website around it to read. */
  screen?: Screen;
}

export type EventName = 'ready' | 'open' | 'close' | 'ask' | 'answer' | 'human' | 'contact' | 'feedback';
type Handler = (detail?: unknown) => void;

export interface Widget {
  /** `view`: 'small', 'wide' or 'side'. Without it, the way the visitor chose last. */
  open(view?: unknown): void;
  close(): void;
  toggle(): void;
  ask(text: string): void;
  talkToHuman(): void;
  on(name: EventName, handler: Handler): () => void;
  setContext(vars: Record<string, unknown>): void;
  /** A JWT that the website's server has signed, or null when nobody is signed in. */
  identify(jwt: string | null): void;
}

export function createWidget(options: Options): Widget {
  const { screen } = options;
  const prefix = `popbell:${options.site || 'default'}:${screen ? 'page:' : ''}`;
  const tab = webStore('sessionStorage');
  const local = webStore('localStorage');
  const shared = options.domain ? cookieStore(options.domain, local) : local;
  const client = createClient(options.origin);
  const handlers = new Map<EventName, Set<Handler>>();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`${prefix}tabs`) : null;
  const ui: UiState = readJson(tab, `${prefix}ui`) ?? {};
  /** False when this tab only goes on, such as after a reload. */
  const isNew = tab.get(`${prefix}ui`) === null;
  /** The visitor has done something with the chat. Until then nothing is stored in the browser. */
  let isUsed = !!screen || !isNew;
  let vars: Record<string, string> = {};
  let config: WidgetConfig | null = null;
  /** For languages that the widget does not bring along, and what the visitor can choose from. */
  let words: WidgetTexts | undefined;
  let languages: BootResponse['languages'];
  /** The language that the visitor has picked in the menu. */
  let choice = shared.get(`${prefix}lang`);
  /** Any BCP 47 tag. */
  let tag = '';
  let booting: Promise<void> | null = null;
  let ready = false;
  /** The panel and launcher; null until the server has answered once. */
  let view: {
    host: HTMLElement;
    root: HTMLElement;
    panel: Panel;
    launcher: Launcher;
    /** For screen readers. While the window covers a phone, they may read nothing outside of it. */
    live: { inside: HTMLElement; outside: HTMLElement };
    marks: HTMLElement;
    /** Puts the host where the page leaves its place and size alone. */
    attach(): void;
  } | null = null;
  let opener: HTMLElement | null = null;

  const emit = (name: EventName, detail?: unknown) => {
    for (const handler of handlers.get(name) ?? []) safe(handler)(detail);
  };

  const bridge = screen
    ? createBridge(window, screen, (url) => {
        void copyText(url, view!.root).then((done) => view!.panel.toast(done ? t.linkCopied : url));
      })
    : null;
  if (screen) ui.open = true;

  /** Where the visitor is, without its text. */
  const describe = (): PageContext =>
    screen ? { url: screen.url, title: screen.title, headings: [], vars } : describePage(vars);

  const session = createSession({
    client,
    store: shared,
    prefix,
    site: () => config?.siteId ?? options.site,
    describe: () => ({ page: describe(), lang: tag }),
    onToken: (_token, mine) => mine && send({ type: 'token' }),
  });

  const identity = createIdentity({
    client,
    session,
    store: shared,
    prefix,
    forget() {
      // Nor may the next visitor find what was written but not sent.
      ui.draft = ui.quote = undefined;
      view?.panel.draft('');
      view?.panel.setQuote(undefined);
      void putAway(true);
    },
    async bound() {
      send({ type: 'token' });
      view?.panel.update();
      if (chat.turns.length) return;
      await boot();
      render(true);
    },
    refused: () => view?.panel.update(),
  });

  const send = (message: TabMessage) => channel?.postMessage(message);

  /** Ratings on their way to the server: how many, and which one it has. */
  const ratings = new Map<Turn, { count: number; saved: Turn['rating'] }>();
  const rate = (turn: Turn, rating: Turn['rating']) => {
    turn.rating = rating;
    send({ type: 'message', message: turn });
    view?.panel.update();
    rememberSoon();
  };

  const chat = createConversation({
    client,
    session,
    lang: () => tag,
    chosen: () => !options.lang && !!choice,
    page: (quote) => (screen ? describe() : readPage(vars, quote)),
    changed: refresh,
    answered: (turn) => {
      const text = answerText(turn);
      if (!document.hidden) app.announce(text);
      if (!ui.open) view?.launcher.notify();
      emit('answer', {
        question: chat.turns[chat.turns.indexOf(turn) - 1]?.text,
        answered: turn.answered !== false,
      });
      if (withStaff()) human.watch();
      void identity.settle();
    },
    withHuman: (question) => human.send(question),
    broadcast: send,
  });

  const human = createHuman({
    client,
    session,
    chat,
    page: describe,
    changed: refresh,
    moved() {
      void identity.settle();
      if (human.state?.stage === 'waiting') app.announce(stateText(human.state));
      report();
    },
    arrived(message) {
      if (!isNews(message)) return;
      const said = message.mode === 'human';
      if (!document.hidden)
        app.announce(said ? `${message.author}: ${shownText(message)}` : noticeText(message));
      if (said) report();
      if (!inSight()) bridge?.send({ type: 'unread', count: ++missed });
    },
    broadcast: send,
  });

  /** This site has conversations with staff. */
  const withStaff = () => config!.handoff.enabled && config!.handoff.live;

  /** From a person or about one. That the visitor asked for one is not news. */
  const isNews = ({ mode, text }: ChatMessage) =>
    mode === 'human' || (mode === 'notice' && text !== 'human.waiting');

  /** The newest of these that came while the panel was closed. */
  function unread(): ChatMessage | undefined {
    if (ui.open) return undefined;
    const seen = chat.turns.findIndex((turn) => turn.id === ui.seen);
    return chat.turns
      .slice(seen + 1)
      .filter(isNews)
      .pop();
  }

  /** `unread`: a site that opens the panel itself has to show that there is something new. */
  function report(): void {
    emit('human', { state: human.state, unread: !!unread() });
  }

  /** After every change of the conversation. */
  function refresh(): void {
    if (ui.open) ui.seen = chat.turns.filter((turn) => !turn.delivery).pop()?.id;
    view?.panel.update();
    updateInlineBoxes();
    const news = unread();
    if (news) view?.launcher.notify(news);
    rememberSoon();
  }

  // ------------------------------------------------------------- persistence

  const keep = (name: string, value: unknown) => {
    // Whoever has a conversation has used the chat, perhaps in another tab.
    if (isUsed || session.token) tab.set(prefix + name, JSON.stringify(value));
  };
  const save = () => keep('ui', ui);
  const remember = () => {
    if (!config) return save();
    const messages = chat.turns.filter((turn) => turn.id && turn.status !== 'error' && !turn.delivery);
    for (const turn of messages)
      if (turn.quote) ui.quotes = { ...ui.quotes, [turn.id]: turn.quote.slice(0, 300) };
    ui.unsent = chat.turns.filter((turn) => turn.delivery);
    save();
    const last: Snapshot = {
      config,
      tag,
      words,
      languages,
      messages: messages.slice(-40).map(({ contact: _, ...turn }) => turn),
      human: human.state,
    };
    keep('last', last);
  };
  let remembering = false;
  const rememberSoon = () => {
    if (remembering) return;
    remembering = true;
    setTimeout(() => {
      remembering = false;
      remember();
    }, 400);
  };

  // ------------------------------------------------------------- application as seen by the views

  const theme = createTheme(ui);
  const app: App = {
    get config() {
      return config!;
    },
    chat,
    human,
    get canTalk() {
      return withStaff() && config!.staffOnline && !human.state;
    },
    get user() {
      const { owner } = identity;
      if (!screen || !owner) return null;
      return ui.user?.[0] === owner ? ui.user[1] : '';
    },
    theme,
    host: bridge,
    ui,
    save() {
      isUsed = true;
      save();
    },
    suggestions: [],
    get languages() {
      // Where the website has set the language, it stays.
      return (!options.lang && languages) || [];
    },
    async choose(code) {
      const before = choice;
      choice = code;
      await boot().catch(() => {
        choice = before;
        view!.panel.toast(t['error.other']);
      });
      shared.set(`${prefix}lang`, choice);
      view?.panel.focus();
    },
    page: { url: '', label: '' },
    prepare: () => session.prepare(),
    open,
    close,
    ask,
    talk,
    retry(answer) {
      chat.retry(answer);
      view!.panel.follow();
    },
    resend(turn) {
      if (chat.busy && !human.state) return;
      chat.drop(turn);
      ask(turn.text);
    },
    isHere: ({ url }) => !!url && !screen && samePage(url, app.page.url),
    openSource,
    link: (url, sources) => {
      const hosts = new Set(config!.linkHosts);
      for (const source of sources) {
        if (source.url) hosts.add(new URL(source.url, location.href).host);
      }
      // The chat page is not on the website that a relative address belongs to.
      const base = screen ? sources.find((source) => source.url)?.url || screen.url : location.href;
      return safeLink(url, base, hosts);
    },
    async feedback(turn, rating, reason) {
      const { token } = session;
      const own = ratings.get(turn) ?? { count: 0, saved: turn.rating };
      ratings.set(turn, own);
      own.count++;
      rate(turn, rating);
      let isSaved = true;
      try {
        await client.post('feedback', { token, messageId: turn.id, rating, reason });
        own.saved = rating;
        if (rating) emit('feedback', { rating });
      } catch (err) {
        isSaved = false;
        const isGone = (err as RequestError).code === 'invalid_token';
        if (isGone) session.drop(token!);
        view?.panel.toast(isGone ? t['error.unauthorized'] : t.notSaved);
      }
      // As long as others are on their way, the visitor sees the latest choice.
      if (--own.count === 0) {
        ratings.delete(turn);
        rate(turn, own.saved);
      }
      return isSaved;
    },
    async contact(input) {
      for (let isNew = false; ; isNew = true) {
        const token = await session.ensure();
        try {
          await client.post('contact', { token, ...input, page: describe() });
          break;
        } catch (err) {
          if (isNew || (err as RequestError).code !== 'invalid_token') throw err;
          session.drop(token);
          // The next conversation does not know what this is about.
          input.message ||= chat.turns.filter(({ role }) => role === 'user').pop()?.text ?? '';
        }
      }
      // One is enough, wherever in the conversation it was asked for.
      for (const turn of chat.turns) {
        if (!turn.offerContact) continue;
        turn.offerContact = false;
        const { contact: _, ...message } = turn;
        send({ type: 'message', message });
      }
      view?.panel.update();
      rememberSoon();
      emit('contact');
    },
    async startOver() {
      const { token } = session;
      identity.startOver();
      await putAway(false);
      if (token) await client.post('reset', { token }).catch(() => {});
      // A new session needs a new challenge.
      await boot();
      view?.panel.update();
    },
    announce(text) {
      if (!view) return;
      // One element each: several at once, such as after a reconnect, are all read. Gone before anyone finds them twice.
      const line = h('p', { lang: langOf(text) }, text.slice(0, 1200));
      view.live[view.panel.isOpen ? 'inside' : 'outside'].append(line);
      setTimeout(() => line.remove(), 5000);
    },
  };

  /** Forgets the conversation here. `signedOut`: whoever comes next is someone else. */
  async function putAway(signedOut: boolean): Promise<void> {
    const left = human.leave();
    session.set(null);
    human.clear();
    chat.clear();
    ui.quotes = undefined;
    send({ type: 'reset', signedOut });
    remember();
    await left;
  }

  function open(how?: View): void {
    if (!view) return void start().then(() => view && open(how));
    if (config!.hidden) return;
    void lookForStaff();
    if (ui.open && view.panel.isOpen) {
      if (how) view.panel.setView(how);
      return;
    }
    if (how) ui.view = how;
    opener = document.activeElement as HTMLElement | null;
    // Taken out of the page, or caught in a transform that <body> or <html> did not have before.
    if (!view.host.isConnected || view.host.offsetParent) view.attach();
    ui.open = isUsed = true;
    refresh();
    save();
    session.prepare();
    void inquire();
    void identity.settle(true);
    view.launcher.hide();
    view.panel.show(false);
    emit('open');
  }

  function close(): void {
    if (!ui.open) return;
    // The chat page itself never closes. What becomes of it is up to the host.
    if (bridge) {
      bridge.close();
      emit('close');
      return;
    }
    ui.open = false;
    save();
    if (!view) return;
    view.panel.hide();
    if (canLaunch()) view.launcher.show();
    // Back to the button of the page that has opened the window. An ask box, for one, cannot take the keyboard itself.
    if (opener !== document.body) opener?.focus?.({ preventScroll: true });
    if (canLaunch() && (!opener?.matches(':focus') || opener === view.host)) view.launcher.focus();
    emit('close');
  }

  function ask(text: string): void {
    const question = text.trim();
    if (!question) return;
    if (!view) return void start().then(() => view && ask(question));
    open();
    const quote = ui.quote;
    if (human.state) human.say(quoted(question, quote));
    else if (chat.ask(question, quote)) {
      emit('ask', { question });
    } else {
      // Another answer is still being written: keep the question for later.
      view.panel.draft(question);
      return;
    }
    view.panel.setQuote(undefined);
    view.panel.follow();
  }

  /** Staff sees only the text, so the passage it is about goes into it, as far as there is room. */
  function quoted(text: string, quote: string | undefined): string {
    const room = config!.maxQuestionChars - text.length - 3;
    return quote && room > 20 ? `“${quote.slice(0, room)}”\n${text}` : text;
  }

  async function talk(): Promise<void> {
    if (!view) return void start().then(() => view && talk());
    open();
    const { enabled, live } = config!.handoff;
    // Also when nobody seems to be there: `staffOnline` is as old as the page, and the server knows better.
    if (enabled && live && (await human.request())) return view.panel.follow();
    if (!enabled || !ui.open) return;
    config = { ...config!, staffOnline: false };
    view.panel.contact(t.nobody);
    refresh();
  }

  /** Only for pages of this website. The passages of others unfold in the panel. */
  function openSource(source: Source): boolean {
    if (!source.url) return false;
    if (samePage(source.url, location.href)) {
      if (!showPassage(source.snippet, theme.dark, view!.marks, view!.panel.uncover)) return false;
      // On a phone the panel covers the passage.
      if (isPhone()) close();
      return true;
    }
    const { href } = new URL(source.url, location.href);
    ui.target = { url: href, snippet: source.snippet };
    if (isPhone()) ui.open = false;
    remember();
    location.assign(href);
    return true;
  }

  /** After navigating to a source: the page may still be rendering, so try for a few seconds. */
  function showTarget(): void {
    const { target } = ui;
    if (!target) return;
    ui.target = undefined;
    save();
    if (!samePage(target.url, location.href)) return;
    let attempts = 0;
    const attempt = safe(() => {
      const { panel, marks } = view!;
      const isShown = showPassage(target.snippet, theme.dark, marks, panel.uncover);
      if (!isShown && ++attempts < 12) setTimeout(attempt, 300);
    });
    attempt();
  }

  // ------------------------------------------------------------- mounting

  /** The ask boxes of the page that can be seen. The launcher would only offer the same again. */
  const boxes = new Set<Element>();
  const boxSight = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) boxes[isIntersecting ? 'add' : 'delete'](target);
    view?.launcher.stepAside(boxes.size > 0);
  });

  /** The questions below a box have to be there when it appears. */
  const showBoxes = safe(async () => {
    await inquire();
    mountInlineBoxes(app, boxSight);
  });

  const canLaunch = () => !options.hidden && !config?.hidden;

  /** Links must not take the place of the chat page, and an app may not open new tabs. */
  function openLinks(to: Bridge, root: HTMLElement): void {
    listen(root, 'click', (event: MouseEvent) => {
      const link = (event.target as Element).closest('a');
      if (!link || event.defaultPrevented) return;
      event.preventDefault();
      to.open(link.href);
    });
  }

  /** Whoever puts the page out of sight wants to know about news. */
  let isShown = true;
  let missed = 0;
  /** Firefox tells a frame that is hidden nothing, but gives it no width. */
  const inSight = () => isShown && innerWidth > 0;
  function watchSight(to: Bridge, el: HTMLElement): void {
    const look = () => {
      if (!inSight() || !missed) return;
      missed = 0;
      to.send({ type: 'unread', count: 0 });
    };
    new IntersectionObserver((entries) => {
      isShown = entries[entries.length - 1]!.isIntersecting;
      look();
    }).observe(el);
    listen(window, 'resize', look);
  }

  /**
   * Outside <body> only when the body traps fixed elements, such as a grey filter over the whole page, or changes
   * their size. A fixed element has an offsetParent only when something traps it. Where <html> does so as well, the
   * way out is the browser's top layer, where dialogs are.
   */
  function settleIn(host: HTMLElement): HTMLElement {
    const { body, documentElement: page } = document;
    host.popover = null;
    body.append(host);
    const { transform, filter, perspective, zoom } = getComputedStyle(body);
    const isFree = [transform, filter, perspective].every((value) => !value || value === 'none');
    if (isFree && !host.offsetParent && /^(1|normal|undefined)$/.test(zoom)) return body;
    page.append(host);
    if (host.offsetParent && host.showPopover) {
      host.popover = 'manual';
      host.showPopover();
    }
    return page;
  }

  function mount(): void {
    const host = document.createElement('div');
    // Inline and important: nothing in the host's stylesheets can win over it.
    for (const rule of ['all:initial', 'position:fixed', 'inset:0 auto auto 0', 'z-index:2147483647']) {
      host.style.cssText += `${rule}!important;`;
    }
    host.setAttribute('data-popbell-ignore', '');
    const shadow = host.attachShadow({ mode: 'closed' });
    addStyles(shadow, css);
    const { appearance } = config!;
    const root = h('div', {
      class: 'popbell',
      lang: uiLang,
      'data-side': appearance.position,
    });
    root.style.setProperty('--ox', `${appearance.offsetX}px`);
    root.style.setProperty('--oy', `${appearance.offsetY}px`);
    theme.configure(appearance, !!last);
    theme.attach(root);
    const dock = createDock(appearance.position, options.sidebar, host, () => panel.fit());
    const panel = createPanel(app, dock);
    const launcher = createLauncher(app);
    const region = () =>
      h('div', { class: 'sr', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'false' });
    const live = { inside: region(), outside: region() };
    panel.el.append(live.inside);
    const marks = h('div');
    const pick = createSelectionAsk(
      host,
      () => !!config?.selectionAsk && !config.hidden && !screen,
      (quote) => {
        open();
        panel.setQuote(quote);
      },
    );
    root.append(dock.el, marks, launcher.el, panel.el, pick, live.outside);
    if (bridge) {
      openLinks(bridge, root);
      watchSight(bridge, panel.el);
    }
    shadow.append(root);
    // Typing here must not trigger the host's shortcuts or focus traps.
    listen(shadow, 'keydown keypress keyup focusin focusout input paste', (event: KeyboardEvent) => {
      // Combinations such as Ctrl+K belong to the host, even while the visitor is typing here.
      if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
    });
    const attach = () => {
      const target = settleIn(host);
      observer.observe(document.documentElement, { childList: true });
      observer.observe(target, { childList: true });
    };
    view = { host, root, panel, launcher, live, marks, attach };

    // Focus rings only for people who use the keyboard: focus also moves after clicks.
    listen(
      window,
      'keydown pointerdown',
      (event: Event) => root.toggleAttribute('data-keys', event.type === 'keydown'),
      {
        capture: true,
        passive: true,
      },
    );

    // Turbo, PJAX and some frameworks replace <body> or its content: move along with the page.
    let lost = 0;
    const observer = new MutationObserver(
      safe(() => {
        if (host.isConnected || !document.body || view?.host !== host) return;
        // Whoever takes it out this often, such as an ad blocker, means it. Going on would freeze the page.
        if (lost > 9) return close();
        lost++;
        setTimeout(() => lost--, 10_000);
        attach();
        if (ui.open) panel.restore();
      }),
    );
    attach();
  }

  /** Shows what the current config and state call for. */
  function render(instant: boolean): void {
    if (!config) return;
    if (!view) mount();
    const { panel, launcher } = view!;
    panel.update();
    if (config.hidden) {
      launcher.hide();
      panel.hide();
    } else if (ui.open) {
      launcher.hide();
      if (!panel.isOpen) panel.show(instant);
      session.prepare();
    } else if (canLaunch()) {
      launcher.show();
      const news = unread();
      if (news) launcher.notify(news);
      else launcher.propose(proactiveQuestion());
    }
  }

  /** The visitor's choice, what the owner has set, the page, the browser. An attribute of the script wins over all of them. */
  function speak(): void {
    const own = options.lang || choice;
    const { lang = 'auto' } = config?.appearance ?? {};
    const isSet = !own && lang !== 'auto';
    // The chat page is in the language of the browser, or in English if it does not have that.
    const found = (!screen && document.documentElement.lang) || navigator.language || 'en';
    tag = own || (isSet ? lang : found);
    setLang(tag, isSet ? undefined : words);
    if (!view || view.root.lang === uiLang) return;
    // In another language it is made anew. The old one is out of the page and hidden, so it does nothing any more.
    const { host, panel } = view;
    panel.hide();
    view = null;
    host.remove();
    mountInlineBoxes(app, boxSight, true);
    render(true);
  }

  function proactiveQuestion(): string | undefined {
    if (!config?.proactive || ui.quiet || ui.open || chat.busy || human.state) return undefined;
    const asked = new Set(chat.turns.map((turn) => turn.text));
    return app.suggestions.find((s) => s.kind !== 'starter' && !asked.has(s.text))?.text;
  }

  function setPage({ url, title }: { url: string; title: string }): void {
    const label = pageLabel(title, config?.siteName ?? '') || (url && new URL(url).pathname);
    app.page = { url, label };
  }

  // ------------------------------------------------------------- server round trips

  /** One call per page load: config, suggestions and the conversation so far. */
  async function boot(): Promise<void> {
    const page = describe();
    const body: BootRequest = { page: bare(page), lang: options.lang || choice || tag };
    if (options.site) body.site = options.site;
    const token = session.refresh();
    if (token) body.token = token;
    const { said } = chat;
    const res = await client.post<BootResponse>('boot', body);
    config = res.config;
    lookedAt = Date.now();
    // Where the assistant stays hidden is about pages of the website, and the look comes with the chat page.
    if (screen) config = { ...config, hidden: false, appearance: { ...config.appearance, theme: 'auto' } };
    ({ words, languages } = res);
    setPage(page);
    speak();
    if (told !== page.url) app.suggestions = res.suggestions;
    session.setChallenge(res.challenge);
    // The visitor may have gone on in the meantime. Some pages change their address all the time.
    for (let i = 0; i < 3 && !screen && app.page.url !== cleanUrl(location.href); i++) await learn(arrive());
    // Another visitor may have signed in while the answer was on its way.
    if (token && session.token !== token) return;
    if (res.session) {
      if (res.session.token !== token) session.set(res.session.token);
      const { messages, activeMessageId } = res.session;
      const last = messages[messages.length - 1]?.id;
      // What is there on the first page of a visit is not news.
      ui.seen ??= last;
      human.load(res.session.human, chat.load(messages, activeMessageId, said) ? last : undefined);
      if (app.canTalk && last) human.watch();
    } else if (token) {
      session.set(null);
      human.clear();
      if (!chat.busy) chat.clear();
    }
  }

  /** The chat page has words ready for the case that nothing else appears. Without us it shows them after a while. */
  function showExcuse(on: boolean): void {
    const excuse = screen && document.getElementById('popbell-down');
    if (!excuse) return;
    excuse.hidden = !on;
    excuse.style.animation = 'none';
  }

  /** A server that is just being restarted is back after this many ms, or a little later. */
  const pauses = [2000, 5000, 15_000, 30_000];

  /** Boots once; a failed attempt may be repeated by the next navigation or API call. */
  function start(): Promise<void> {
    booting ??= boot()
      .then(() => {
        render(true);
        theme.configure(config!.appearance);
        showBoxes();
        showTarget();
        remember();
        ready = true;
        showExcuse(false);
        emit('ready');
        bridge?.send({ type: 'ready' });
        return identity.settle(ui.open);
      })
      .catch((err) => {
        booting = null;
        const pause = pauses.shift();
        if (pause && err.code === 'network') setTimeout(start, pause);
        // Without a server there is nothing to offer: stay invisible and leave a hint for the site owner.
        const reason = err instanceof RequestError ? `${err.code}: ${err.message}` : err;
        console.warn(`[Popbell] not available on ${location.origin} (${reason})`);
        if (!view) showExcuse(true);
        human.resume();
      });
    return booting;
  }

  /** The visitor is on another page now. */
  function arrive(): PageContext {
    const page = describePage(vars);
    setPage(page);
    app.suggestions = [];
    told = '';
    return page;
  }

  /** Whether the assistant is hidden on a page depends on its address, so at first the server gets no more than that. */
  const bare = ({ url }: PageContext): PageContext => ({ url, title: '' });
  /** The address of the page whose headings the server has got. */
  let told = '';

  /**
   * For a page that the server has not read, questions are made from the headings. They are sent only when the visitor
   * may see such a question, and never where the assistant is hidden.
   */
  async function inquire(): Promise<void> {
    const { url } = app.page;
    const isWanted =
      ui.open ||
      (config!.proactive && !ui.quiet && canLaunch()) ||
      document.querySelector('[data-popbell-ask]');
    if (screen || !isWanted || config!.hidden || told === url) return;
    if (app.suggestions.some(({ kind }) => kind === 'page')) return;
    told = url;
    if (await learn(describe(), true)) render(false);
  }

  /** When the server last said whether staff is there. */
  let lookedAt = 0;

  /** Staff may have come since the page was opened. Called when the visitor opens the window or asks something. */
  async function lookForStaff(): Promise<void> {
    if (!withStaff() || config!.staffOnline || Date.now() - lookedAt < 60_000) return;
    lookedAt = Date.now();
    const body: SuggestRequest = { site: config!.siteId, page: bare(describe()), lang: tag };
    const res = await client.post<SuggestResponse>('suggest', body).catch(() => null);
    if (!res?.staffOnline) return;
    config = { ...config!, staffOnline: true };
    refresh();
  }

  /** Asks the server about this page. False: the visitor has gone on in the meantime. */
  async function learn(page: PageContext, isFull = false): Promise<boolean> {
    const body: SuggestRequest = { site: config!.siteId, page: isFull ? page : bare(page), lang: tag };
    const res = await client.post<SuggestResponse>('suggest', body).catch(() => null);
    if (app.page.url !== page.url) return false;
    if (res) {
      config = { ...config!, hidden: res.hidden, staffOnline: res.staffOnline };
      app.suggestions = res.suggestions;
    }
    // Some routers set the title only after their data has arrived.
    setPage({ ...page, title: document.title || page.title });
    return true;
  }

  async function navigated(): Promise<void> {
    if (!config || !view) return void start();
    const page = arrive();
    render(false);
    showTarget();
    if (!(await learn(page))) return;
    theme.configure(config.appearance);
    render(false);
    showBoxes();
  }

  function setContext(next: Record<string, unknown>): void {
    vars = {};
    for (const [name, value] of Object.entries(next ?? {}).slice(0, 20)) {
      if (value !== null && value !== undefined) vars[name.slice(0, 40)] = String(value).slice(0, 200);
    }
  }

  function identify(jwt: string | null, isTrusted = true): void {
    identity.set(jwt, isTrusted);
    if (screen) {
      ui.user = identity.owner ? [identity.owner, identity.name] : undefined;
      save();
      view?.panel.update();
    }
    if (ready) void identity.settle(ui.open);
  }

  function followScreen({ vars, identity: jwt, ask: question }: Screen): void {
    setContext(vars);
    // Opened anew without an identity, nobody is signed in: the last visitor may have been.
    if (jwt !== null || isNew) identify(jwt || null, false);
    listen(window, 'hashchange', () => {
      const next = nextIdentity();
      if (next !== null) identify(next || null, false);
    });
    if (!question) return;
    // Anybody can make such a link. Only the visitor may speak to a person in their name.
    void start().then(() => (human.state ? view?.panel.draft(question) : view && ask(question)));
  }

  // ------------------------------------------------------------- start

  const kept = ui.open ? readJson<Snapshot>(tab, `${prefix}last`) : null;
  config = kept?.config ?? null;
  speak();
  // This page may be in another language than the one before. Then only the server has the words for it.
  const last = kept?.tag === tag ? kept : null;
  if (!last) config = null;
  else {
    // The panel was open a moment ago on the previous page: put it back before the first paint.
    ({ words, languages } = last);
    speak();
    setPage(describe());
    // Not followed yet: the boot call tells whether the answer is still being written.
    // Without a token the browser has deleted what it had stored, such as a shared screen between two customers.
    // Then the copy in this tab belongs to somebody else.
    if (session.token) {
      chat.restore(last.messages);
      human.restore(last.human);
    }
  }
  ui.unsent?.forEach(chat.queue);
  if (last) render(true);
  if (screen) followScreen(screen);
  // The page has to be parsed before its text can be read.
  if (document.readyState === 'loading') listen(document, 'DOMContentLoaded', start, { once: true });
  else void start();

  if (!screen) onNavigate(() => void navigated().catch(() => {}));
  listen(window, 'pagehide', remember);
  listen(window, 'pageshow', (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    // Back from the browser's page cache: the conversation may have moved on elsewhere.
    Object.assign(ui, { open: false, view: undefined }, readJson(tab, `${prefix}ui`));
    if (ui.open && !config?.hidden) view?.panel.show(true);
    else view?.panel.hide();
    booting = null;
    return start();
  });
  listen(window, 'online', () => {
    if (!ready) return start();
    chat.follow();
    human.resume();
  });
  listen(document, 'visibilitychange', () => {
    if (document.hidden) return human.pause();
    const known = session.token;
    if (session.refresh() !== known)
      void boot().then(
        () => render(true),
        () => {},
      );
    else {
      chat.follow();
      human.resume();
    }
  });
  if (screen)
    // Another tab has signed the visitor in or out. Its message can be here before what it has stored.
    listen(window, 'storage', () => {
      session.refresh();
      view?.panel.update();
    });
  listen(channel, 'message', (event: MessageEvent<TabMessage>) => {
    const message = event.data;
    if (message.type === 'token') session.refresh();
    else {
      if (message.type === 'reset') {
        session.refresh();
        identity.putAway(message.signedOut === true);
        if (message.signedOut) view?.panel.draft('');
      }
      human.receive(message);
      chat.receive(message);
    }
  });

  return {
    // Used as an event handler, it is called with the event.
    open: (how) => open(VIEWS.find((name) => name === how)),
    close,
    toggle: () => (ui.open ? close() : open()),
    ask,
    talkToHuman: safe(talk),
    on(name, handler) {
      const set = handlers.get(name) ?? new Set();
      handlers.set(name, set.add(handler));
      if (name === 'ready' && ready) safe(handler)();
      return () => void set.delete(handler);
    },
    setContext,
    identify,
  };
}
