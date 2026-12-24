const { assistantFor, languageOf } = require('./lib/assistant');
const { changes } = require('./lib/changes');
const { copyLink } = require('./lib/clipboard');
const { accentStyle } = require('./lib/color');
const { linkAddresses } = require('./lib/markdown');
const { baseInfo, isOld, isReleased, room } = require('./lib/phone');
const { isTranslated, readingsOf, readingView } = require('./lib/translation');
const { errorText, noticeText, setupHint, wordsFor } = require('./lib/words');

const RENDER_MS = 60;
/** A message to staff that is on its way for longer than this gets a sign that says so. */
const SENDING_MS = 1000;
/** Farther from the end than this, a button leads back to it. */
const FAR = 160;
const MAX_VARS = 20;

/**
 * <popbell server="https://popbell.example.com" site="site_xxx" page-title="{{title}}" />
 *
 * What a page shows of the assistant: the button and the panel. The conversation itself lives in lib/assistant.js and
 * is the same on every page.
 *
 * All of this component is copied into other people's projects, and not every project compiles its code for old
 * phones. So it stays with the JavaScript of 2018, without "?." and "??".
 */
Component({
  properties: {
    /** Address of the Popbell server, and the site id from its console. */
    server: String,
    site: String,
    /** What the visitor is looking at. `page-url` is the same content on the website, when there is such a page. */
    pageTitle: String,
    pageUrl: String,
    /** Facts about this page for the assistant, such as { sku: 'G2' }. */
    vars: { type: Object, value: null },
    /** Signed token of a visitor who is signed in. Empty when they are not. */
    identity: String,
    /** Everything below is optional and wins over the settings of the website. */
    position: String,
    launcher: String,
    label: String,
    accent: String,
    theme: String,
    lang: String,
    /** Distance of the button from the bottom, in pixels. More when the page has a bar there. */
    bottom: { type: Number, value: 24 },
  },

  data: {
    t: {},
    look: '',
    dark: false,
    home: '',
    // The button
    button: '',
    side: 'right',
    buttonLabel: '',
    unread: false,
    tip: null,
    // The panel
    mounted: false,
    awake: false,
    level: 'closed',
    keyboard: 0,
    title: '',
    now: '',
    form: false,
    problem: '',
    // The conversation
    hello: null,
    groups: [],
    next: [],
    strip: null,
    reserve: 0,
    into: '',
    end: 0,
    glide: false,
    far: false,
    // The field
    draft: '',
    busy: false,
    ready: false,
    left: '',
    over: false,
    human: false,
    placeholder: '',
    notice: '',
    disclosure: '',
    branding: false,
    // The contact form
    intro: '',
    contact: '',
    message: '',
    name: '',
    formError: '',
    sending: false,
    sent: false,
    formInto: '',
  },

  observers: {
    'server, site'() {
      if (this.app) this.connect();
    },
    'pageTitle, pageUrl, vars'() {
      if (this.onScreen) this.app.visit(this.page());
    },
    identity(jwt) {
      // Empty until the page has asked its own server, so only a change says that somebody signed out.
      if (this.app && (jwt || this.signedIn)) this.app.identify(jwt);
      this.signedIn = !!jwt;
    },
    'position, launcher, label, accent, theme, lang'() {
      if (this.app) this.render();
    },
  },

  lifetimes: {
    attached() {
      this.view = this.data;
      this.newest = '';
      /** Keys of the messages that the visitor reads in the original. */
      this.originals = new Set();
      this.onScreen = true;
      this.onTheme = () => this.render();
      if (wx.onThemeChange) wx.onThemeChange(this.onTheme);
      this.connect();
    },
    detached() {
      clearTimeout(this.timer);
      clearTimeout(this.slow);
      this.timer = -1;
      this.unlisten();
      if (wx.offThemeChange) wx.offThemeChange(this.onTheme);
    },
  },

  pageLifetimes: {
    show() {
      this.onScreen = true;
      this.app.visit(this.page());
      this.setData({ awake: this.data.level !== 'closed' });
      this.render();
    },
    hide() {
      this.onScreen = false;
      clearTimeout(this.slow);
      this.setData({ awake: false });
    },
  },

  methods: {
    noop() {},

    // ----------------------------------------------------------- for the page: selectComponent('#popbell').open()

    open() {
      if (this.data.level !== 'closed') return;
      if (isOld()) {
        const t = wordsFor(this.app.lang);
        console.warn(`[Popbell] ${setupHint(this.app.lang, 'library', {})}`);
        wx.showModal({ title: t.oldTitle, content: t.oldText, showCancel: false });
        return;
      }
      if (!this.app.config || this.app.problem) this.app.start();
      this.app.prepare();
      this.setData({ mounted: true, awake: true, glide: false }, () => {
        this.setLevel('half');
        this.triggerEvent('open');
      });
    },

    close() {
      this.setLevel('closed');
    },

    ask(text) {
      this.open();
      if (this.app.ask(String(text))) {
        this.setData({ glide: true });
        this.render();
        this.showNewest();
      } else this.setDraft(String(text));
    },

    async talkToHuman() {
      this.open();
      if (await this.app.talk()) {
        this.render();
        this.toEnd();
      } else if (this.app.config && this.app.config.handoff.enabled) {
        this.openForm(wordsFor(this.app.lang).nobody);
      }
    },

    /** A signed token, or null when the visitor signs out. */
    identify(jwt) {
      this.app.identify(jwt);
    },

    // ----------------------------------------------------------- the assistant behind it

    connect() {
      const { server, site, identity } = this.properties;
      const app = assistantFor(server, site);
      if (app === this.app) return;
      if (this.unlisten) this.unlisten();
      this.app = app;
      this.unlisten = app.listen(() => this.renderSoon());
      app.lang = languageOf(this.properties.lang, app.config);
      app.visit(this.page());
      this.signedIn = !!identity;
      if (identity) app.identify(identity);
      app.start();
      this.setData({ draft: app.draft });
      this.render();
    },

    page() {
      const { pageTitle, pageUrl, vars } = this.properties;
      const page = { url: pageUrl, title: pageTitle.slice(0, 200) };
      const facts = Object.entries(vars || {}).filter(([, value]) => value !== null && value !== undefined);
      if (facts.length) {
        page.vars = {};
        for (const [name, value] of facts.slice(0, MAX_VARS))
          page.vars[name.slice(0, 40)] = String(value).slice(0, 200);
      }
      return page;
    },

    renderSoon() {
      if (this.timer || !this.onScreen) return;
      this.timer = setTimeout(() => {
        this.timer = 0;
        this.render();
      }, RENDER_MS);
    },

    render() {
      if (this.timer === -1) return;
      const { app } = this;
      app.lang = languageOf(this.properties.lang, app.config);
      if (this.data.awake) app.markSeen();
      const view = { ...this.lookView(), ...this.buttonView(), ...this.chatView(), ...this.fieldView() };
      const patch = changes(this.view, view);
      this.view = { ...this.view, ...view };
      if (Object.keys(patch).length) this.setData(patch);
      clearTimeout(this.slow);
      const fresh = app.chat.turns.find((turn) => turn.delivery === 'sending' && !isSlow(turn));
      if (fresh && this.onScreen) {
        this.slow = setTimeout(() => this.render(), fresh.createdAt + SENDING_MS - Date.now());
      }
      this.followStaff();
      this.report();
    },

    lookView() {
      const { config } = this.app;
      const set = (config && config.appearance) || {};
      const theme = this.properties.theme || set.theme;
      const dark = theme === 'auto' || !theme ? baseInfo().theme === 'dark' : theme === 'dark';
      const accent = this.properties.accent || set.accent || 'auto';
      const key = `${accent} ${dark}`;
      if (key !== this.painted) {
        this.painted = key;
        this.look = accentStyle(accent, dark);
      }
      return { t: wordsFor(this.app.lang).page, look: this.look, dark, home: this.app.key };
    },

    buttonView() {
      const { app, properties } = this;
      const { config, problem } = app;
      const t = wordsFor(app.lang);
      const set = config ? config.appearance : {};
      const kind = properties.launcher || set.launcher || 'bubble';
      // Without a server there is nothing to offer visitors. Whoever builds the mini program gets to see why.
      const usable = config ? !config.hidden : !!problem && !isReleased();
      const news = this.data.awake ? null : app.unread;
      return {
        button: usable && kind !== 'none' ? kind : '',
        side: (properties.position || set.position) === 'left' ? 'left' : 'right',
        buttonLabel: properties.label || set.launcherLabel || (kind === 'bar' ? t.placeholder : t.page.open),
        unread: !!news,
        tip: news && {
          title: (news.mode === 'human' && news.author) || t.unread,
          text: news.mode === 'human' ? readingsOf(news).text : noticeText(t, news),
        },
      };
    },

    chatView() {
      const { app } = this;
      const t = wordsFor(app.lang);
      const { chat, human, config } = app;
      const { turns } = chat;
      const newest = turns[turns.length - 1];
      const withPerson = !!human.state || (!!newest && ['human', 'notice'].includes(newest.mode));
      const empty = !turns.length && !human.state;
      const { title = '', welcome = '', subtitle = '' } = (config && config.appearance) || {};
      return {
        title: title || (config ? config.siteName : ''),
        now: this.properties.pageTitle,
        problem: config ? '' : problemText(t, app.problem),
        hello: config && empty ? helloView(t, app.suggestions, welcome, subtitle) : null,
        groups: groupsView(t, app, this.originals),
        next: withPerson ? [] : nextQuestions(turns),
        strip: stripView(t, human),
        // Keeps the newest question at the top of the panel while the answer grows below it, without any scrolling.
        reserve: withPerson || empty ? 0 : this.room || 0,
      };
    },

    fieldView() {
      const { app } = this;
      const { config, human, chat } = app;
      const t = wordsFor(app.lang);
      const max = config ? config.maxQuestionChars : 500;
      const newest = chat.turns.filter(({ role, mode }) => role === 'assistant' && mode !== 'notice').pop();
      const length = Array.from(app.draft.trim()).length;
      // An answer that is still being written does not keep the visitor from writing to a person.
      const busy = chat.busy && !human.state;
      return {
        busy,
        ready: !busy && length > 0 && length <= max,
        left: length > max * 0.8 ? String(max - length) : '',
        over: length > max,
        human: !!human.state,
        placeholder: human.state ? t.placeholderHuman : t.placeholder,
        notice: newest && isTranslated(newest) ? t.page.noticeTranslated : t.page.notice,
        disclosure: config ? config.appearance.disclosure : '',
        branding: !!config && config.appearance.showBranding,
      };
    },

    /** For pages with a button of their own, which has to show that somebody wrote. */
    report() {
      const { human, unread } = this.app;
      const detail = { stage: human.state ? human.state.stage : '', unread: !!unread };
      const key = JSON.stringify(detail);
      if (this.reported && key !== this.reported) this.triggerEvent('human', detail);
      this.reported = key;
    },

    // ----------------------------------------------------------- scrolling

    /** A question goes to the top, so that its answer is read from the start. Talk with a person stays at the end. */
    showNewest() {
      const { groups } = this.view;
      const group = groups[groups.length - 1];
      if (!group) return;
      this.pinned = true;
      if (this.view.reserve) this.scrollTo(`g-${group.key}`);
      else this.toEnd();
    },

    scrollTo(into) {
      this.atEnd = false;
      // The same value again would do nothing.
      this.setData({ into: '' }, () => this.setData({ into }));
    },

    toEnd() {
      this.atEnd = true;
      this.setData({ into: '', end: this.data.end + 100000 });
    },

    /** New messages from a person come into view, unless the visitor has scrolled away to read something. */
    followStaff() {
      const { turns } = this.app.chat;
      const newest = turns.length ? turns[turns.length - 1].key : '';
      if (newest === this.newest) return;
      this.newest = newest;
      if (this.data.awake && !this.view.reserve && (this.atEnd || !this.data.far)) this.toEnd();
    },

    /** The visitor scrolls: from now on the conversation stays where they leave it. */
    unpin() {
      this.pinned = false;
      this.atEnd = false;
    },

    onScroll({ detail }) {
      this.top = detail.scrollTop;
      const far = detail.scrollHeight - detail.scrollTop - (this.room || 0) > FAR;
      if (far !== this.data.far) this.setData({ far });
    },

    /** The panel is about to come up: the conversation is where the visitor left it, or at the newest question. */
    onShown() {
      const { left } = this;
      this.measure(() => {
        if (left && left.newest === this.newest) this.setData({ into: '', end: left.top });
        else this.showNewest();
      });
    },

    onSettled() {
      if (this.data.level === 'closed') return;
      if (this.data.form) {
        this.showField();
        return;
      }
      this.measure(() => {
        this.setData({ glide: true });
        // More or less room, for example because the keyboard is gone, may have moved the question.
        if (this.pinned) this.showNewest();
      });
    },

    onAnswered() {
      this.render();
      if (this.atEnd) this.toEnd();
    },

    /** How much room the conversation has. */
    measure(then) {
      const query = this.createSelectorQuery();
      query.select('.list').boundingClientRect((box) => {
        if (!box || !box.height) return;
        this.room = Math.floor(box.height);
        this.render();
        then();
      });
      query.exec();
    },

    /** An answer opened one of its sources because its number was tapped. */
    onReveal({ detail, currentTarget }) {
      const answer = this.selectComponent(`#a-${currentTarget.dataset.key}`);
      if (!answer) return;
      const query = answer.createSelectorQuery();
      query.select(`#${detail.selector}`).boundingClientRect();
      this.createSelectorQuery()
        .select('.list')
        .fields({ rect: true, scrollOffset: true, size: true }, (list) => {
          query.exec(([source]) => {
            if (!source || !list) return;
            const hidden = source.bottom - list.top - list.height + 24;
            if (hidden > 0) this.setData({ into: '', end: list.scrollTop + hidden });
          });
        })
        .exec();
    },

    // ----------------------------------------------------------- the panel

    onLevel({ detail }) {
      this.setLevel(detail.level);
    },

    setLevel(level) {
      if (level === this.data.level) return;
      const closed = level === 'closed';
      if (closed) this.left = { top: this.top || 0, newest: this.newest };
      this.setData({ level, awake: !closed, keyboard: 0 });
      this.render();
      if (!closed) return;
      wx.hideKeyboard({ fail() {} });
      this.triggerEvent('close');
    },

    openMenu() {
      const { app } = this;
      const t = wordsFor(app.lang).page;
      const items = [];
      if (app.chat.turns.length) items.push([t.newChat, () => this.confirmRestart()]);
      if (app.canTalk) items.push([t.talk, () => this.talkToHuman()]);
      if (app.config && app.config.handoff.enabled) items.push([t.leaveMessage, () => this.openForm()]);
      if (!items.length) return;
      wx.showActionSheet({
        itemList: items.map(([text]) => text),
        success: ({ tapIndex }) => items[tapIndex][1](),
        fail() {},
      });
    },

    confirmRestart() {
      const t = wordsFor(this.app.lang);
      wx.showModal({
        title: t.newChatConfirm,
        content: t.newChatText,
        cancelText: t.cancel,
        confirmText: t.newChatYes,
        success: ({ confirm }) => confirm && this.app.startOver(),
      });
    },

    onKeyboard({ detail }) {
      const keyboard = Math.max(0, detail.height - room().below);
      if (keyboard !== this.data.keyboard) this.setData({ keyboard });
    },

    hideKeyboard() {
      if (this.data.keyboard) wx.hideKeyboard({ fail() {} });
    },

    // ----------------------------------------------------------- the conversation

    setDraft(draft) {
      this.app.draft = draft;
      this.setData({ draft });
      this.render();
    },

    onInput({ detail }) {
      this.app.draft = detail.value;
      if (detail.value.trim()) {
        this.app.prepare();
        this.app.human.typed();
      }
      this.renderSoon();
    },

    submit() {
      const { app } = this;
      if (this.view.busy) {
        app.chat.stop();
        return;
      }
      const { ready } = this.fieldView();
      if (!ready) return;
      const text = app.draft;
      this.setDraft('');
      this.send(text);
    },

    tapQuestion({ currentTarget: { dataset } }) {
      this.send(dataset.text);
    },

    send(text) {
      const { app } = this;
      app.ask(text);
      this.render();
      this.showNewest();
      if (!app.human.state) wx.hideKeyboard({ fail() {} });
    },

    resend({ currentTarget: { dataset } }) {
      const { app } = this;
      app.resend(app.chat.turns.find((turn) => turn.key === dataset.key));
    },

    switchReading({ currentTarget: { dataset } }) {
      if (!this.originals.delete(dataset.key)) this.originals.add(dataset.key);
      this.render();
    },

    tapSpan({ currentTarget: { dataset } }) {
      if (dataset.url) copyLink(this.app, dataset.url);
    },

    leave() {
      this.app.human.leave();
    },

    retryStart() {
      this.app.start();
    },

    // ----------------------------------------------------------- the contact form

    openForm(intro) {
      const { app } = this;
      const asked = app.chat.turns.filter((turn) => turn.role === 'user').pop();
      this.setData({
        form: true,
        level: 'full',
        intro: typeof intro === 'string' ? intro : wordsFor(app.lang).contactIntro,
        message: this.data.message || (asked ? asked.text : ''),
        formError: '',
        sent: false,
      });
    },

    closeForm() {
      this.focused = '';
      wx.hideKeyboard({ fail() {} });
      this.setData({ form: false }, () => this.onSettled());
    },

    onFocus({ currentTarget }) {
      this.focused = currentTarget.dataset.label;
      // Otherwise there is room above the keyboard only once the panel has moved.
      if (this.data.keyboard) this.showField();
    },

    showField() {
      if (this.focused) this.setData({ formInto: '' }, () => this.setData({ formInto: this.focused }));
    },

    onBlur() {
      this.focused = '';
    },

    async submitForm() {
      const { app } = this;
      const { contact, message, name, sending } = this.data;
      const t = wordsFor(app.lang);
      if (sending) return;
      if (!contact.trim() || !message.trim()) {
        this.setData({ formError: t.required });
        return;
      }
      this.setData({ sending: true, formError: '' });
      try {
        await app.contact({ contact: contact.trim(), message: message.trim(), name: name.trim() });
        wx.hideKeyboard({ fail() {} });
        this.setData({ sent: true, message: '' });
      } catch (err) {
        this.setData({ formError: errorText(t, { code: err.code }) });
      }
      this.setData({ sending: false });
    },
  },
});

function problemText(t, problem) {
  if (!problem) return '';
  // Visitors cannot change the settings of a mini program.
  return (!isReleased() && problem.hint) || t.start[problem.code] || t.start.other;
}

function helloView(t, suggestions, welcome, subtitle) {
  const pick = (starter) =>
    suggestions.filter(({ kind }) => (kind === 'starter') === starter).map(({ text }) => text);
  return {
    title: welcome || t.page.greeting,
    text: subtitle || t.page.intro,
    page: pick(false),
    starters: pick(true),
  };
}

const isSlow = ({ createdAt }) => Date.now() - createdAt >= SENDING_MS;

/** A group is a question and everything until the next one. */
function groupsView(t, app, originals) {
  const { turns } = app.chat;
  const titles = turns.filter(({ role, pageTitle }) => role === 'user' && pageTitle).map((x) => x.pageTitle);
  const travelled = new Set(titles).size > 1;
  const groups = [];
  let title = '';
  let author = '';
  for (const turn of turns) {
    const view = {
      key: turn.key,
      kind: 'answer',
      text: '',
      note: '',
      sending: false,
      again: false,
      spans: [],
      line: '',
      button: '',
      author: '',
      face: '',
    };
    if (turn.role === 'user') {
      view.kind = 'question';
      view.text = turn.text;
      // A message that is just being sent looks at first as if it had arrived: it nearly always does.
      view.sending = turn.delivery === 'sending' && isSlow(turn);
      if (turn.delivery && turn.delivery !== 'sending') view.note = t.page.notSent;
      view.again = turn.delivery === 'failed';
    } else if (turn.mode === 'human') {
      view.kind = 'staff';
      const { text, line, button } = readingView(t, turn, originals.has(turn.key));
      Object.assign(view, { line, button });
      view.spans = linkAddresses(text, (url) => app.link(url, []));
      view.author = author === turn.author ? '' : turn.author || '';
      view.face = (Array.from(view.author)[0] || '').toUpperCase();
    } else if (turn.mode === 'notice') {
      view.kind = turn.text === 'human.missed' && app.config.handoff.enabled ? 'missed' : 'notice';
      view.text = noticeText(t, turn);
    }
    author = turn.mode === 'human' ? turn.author : '';
    const last = groups[groups.length - 1];
    if (last && view.kind !== 'question') {
      last.turns.push(view);
      continue;
    }
    const where = travelled && turn.pageTitle && turn.pageTitle !== title ? turn.pageTitle : '';
    title = turn.pageTitle || title;
    groups.push({ key: turn.key, where, turns: [view] });
  }
  return groups;
}

/** Below the newest answer, once it is complete. */
function nextQuestions(turns) {
  const newest = turns[turns.length - 1];
  if (!newest || newest.status !== 'done' || newest.shown < newest.text.length) return [];
  const asked = new Set(turns.map(({ text }) => text));
  return (newest.followups || []).filter((text) => !asked.has(text)).slice(0, 3);
}

/** What is going on with a person. Stays in view above the conversation. */
function stripView(t, { state, note }) {
  if (!state && !note) return null;
  const agent = state && state.stage === 'active' ? state.agent : '';
  const ahead = state && state.position > 1 ? t.ahead(state.position - 1) : '';
  const texts = { failed: t.errors.other, offline: t.reconnecting, typing: t.typing };
  return {
    face: note === 'offline' ? '' : (Array.from(agent)[0] || '').toUpperCase(),
    name: note === 'offline' ? '' : agent,
    text: texts[note] || (agent ? t.serving : t.connecting + ahead),
    // Something is going on: waiting, or a reply that is being written.
    busy: note !== 'failed' && (!agent || !!note),
    failed: note === 'failed',
    // There is nothing to leave before the server has answered.
    leave: state || note === 'failed' ? (agent ? t.end : t.cancel) : '',
  };
}
