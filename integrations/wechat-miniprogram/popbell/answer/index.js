const { assistantOf } = require('../lib/assistant');
const { changes } = require('../lib/changes');
const { copy, copyLink } = require('../lib/clipboard');
const { parseMarkdown } = require('../lib/markdown');
const { markPassage } = require('../lib/passage');
const { nextLength } = require('../lib/reveal');
const { citedSources, mergeSources } = require('../lib/sources');
const { readingView } = require('../lib/translation');
const { createWait } = require('../lib/wait');
const { errorText, wordsFor } = require('../lib/words');

const FRAME_MS = 60;
/** How long the panel takes to move above the keyboard. */
const KEYBOARD_MS = 320;
const VISIBLE_SOURCES = 3;

/** One answer: its text while it is being written, then the sources, the buttons and what to do when it failed. */
Component({
  properties: {
    /** Which assistant, and which of its turns. The text does not travel through the page. */
    home: String,
    turn: String,
    /** The panel is on the screen. */
    awake: { type: Boolean, value: true },
  },
  data: {
    t: {},
    /** What the visitor is waiting for before there is text, and what a screen reader is told about it. */
    stage: '',
    leave: false,
    said: '',
    stalled: false,
    rows: [],
    live: false,
    sources: [],
    more: '',
    failure: null,
    actions: null,
    why: '',
    lead: null,
    offer: null,
    line: '',
    button: '',
  },
  observers: {
    awake(awake) {
      if (!this.app) return;
      if (awake) this.render();
      else {
        clearTimeout(this.timer);
        this.timer = 0;
      }
    },
  },
  lifetimes: {
    attached() {
      this.app = assistantOf(this.properties.home);
      this.view = this.data;
      this.openSources = new Set();
      this.showsAll = false;
      this.why = '';
      this.wantsOriginal = false;
      /** The field for a contact: what is in it, and what became of it. */
      this.lead = { value: null, error: '', sending: false, sent: '' };
      // Text that is already there when the answer appears was read before.
      const turn = this.find();
      this.length = turn ? turn.text.length : 0;
      this.last = Date.now();
      this.wait = createWait();
      this.said = '';
      this.unlisten = this.app.listen(() => this.renderSoon());
      this.render();
    },
    detached() {
      clearTimeout(this.timer);
      this.timer = -1;
      this.unlisten();
    },
  },
  methods: {
    find() {
      return this.app.chat.turns.find((turn) => turn.key === this.properties.turn);
    },

    renderSoon(delay = FRAME_MS) {
      if (this.timer < 0 || !this.properties.awake) return;
      const due = Date.now() + delay;
      // One that only looks how long it takes must not hold up what has just arrived.
      if (this.timer && this.due <= due) return;
      clearTimeout(this.timer);
      this.due = due;
      this.timer = setTimeout(() => {
        this.timer = 0;
        this.render();
      }, delay);
    },

    render() {
      const turn = this.find();
      if (!turn || !this.properties.awake) return;
      const now = Date.now();
      const { text, status } = turn;
      const streaming = status === 'streaming';
      if (status === 'stopped' || this.length > text.length) this.length = text.length;
      else this.length = nextLength(text, this.length, Math.min(200, now - this.last), streaming);
      this.last = now;
      turn.shown = this.length;
      const live = streaming || this.length < text.length;
      const wasLive = this.view.live;
      const waiting = this.wait.look(turn);
      const view = this.viewOf(turn, live, waiting);
      const patch = changes(this.view, view);
      this.view = view;
      if (Object.keys(patch).length) this.setData(patch);
      if (this.length < text.length) this.renderSoon();
      else if (view.failure && view.failure.wait) this.renderSoon(1000);
      else if (waiting.next) this.renderSoon(waiting.next);
      if (wasLive && !live) this.triggerEvent('settled');
    },

    viewOf(turn, live, { phase, say }) {
      const { app } = this;
      const t = wordsFor(app.lang);
      const sources = turn.sources || [];
      const failed = turn.status === 'error';
      const done = !live && !failed;
      const merged = mergeSources(sources, turn.text);
      const cited = done ? listedSources(turn, merged) : [];
      const visible = this.showsAll || cited.length <= VISIBLE_SOURCES + 1 ? cited.length : VISIBLE_SOURCES;
      const reading = readingView(t, turn, this.wantsOriginal);
      const text = live ? reading.text.slice(0, this.length) : reading.text;
      const key = `${this.length} ${live} ${sources.length} ${reading.button}`;
      if (key !== this.parsed) {
        this.parsed = key;
        this.rows = parseMarkdown(text, {
          live,
          link: (url) => app.link(url, sources),
          sourceOf: (n) => (merged.has(n) ? merged.get(n).n : 0),
        });
      }
      if (say) this.said = phaseText(t, app, turn, say);
      else if (!live) this.said = '';
      return {
        t: t.page,
        stage: phase && phase !== 'stalled' ? phaseText(t, app, turn, phase) : '',
        leave: phase === 'long' && mayLeave(app),
        said: this.said,
        stalled: phase === 'stalled',
        rows: this.rows,
        live,
        line: done ? reading.line : '',
        button: done ? reading.button : '',
        sources: cited.slice(0, visible).map((source) => this.sourceView(source, turn)),
        more: visible < cited.length ? t.moreSources(cited.length - visible) : '',
        failure: failed ? failureView(t, turn.failure) : null,
        actions: done
          ? {
              copy: !!turn.text,
              rate: !!turn.id && turn.status === 'done',
              rating: turn.rating || 0,
              stopped: turn.status === 'stopped',
            }
          : null,
        why: done ? this.why : '',
        lead: done ? this.leadView(t, turn) : null,
        offer: done && !this.asksContact(turn) ? offerView(app, t, turn) : null,
      };
    },

    /** The visitor may want to buy, so the answer is followed by a field for a way to reach them. */
    asksContact(turn) {
      return !!this.lead.sent || (!!turn.offerContact && !this.app.human.state);
    },

    leadView(t, turn) {
      const { lead, app } = this;
      if (!this.asksContact(turn)) return null;
      if (lead.value === null) lead.value = turn.contact || '';
      const { value, error, sending, sent } = lead;
      return { text: app.config.leadText || t.lead, value, error, sending, sent, talk: app.canTalk };
    },

    sourceView(source, turn) {
      const { n, url } = source;
      const open = this.openSources.has(n);
      const heading = (source.heading || '').split(' › ').pop();
      const title = pageLabel(source.title, this.app.config.siteName);
      return {
        n,
        title: heading && heading !== title ? `${title} · ${heading}` : title,
        open,
        parts: open ? markPassage(source.snippet, turn.text) : [],
        address: open && url ? url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') : '',
      };
    },

    // ----------------------------------------------------------- taps

    tapSpan({ currentTarget: { dataset } }) {
      const { app } = this;
      if (dataset.url) copyLink(app, dataset.url);
      else if (dataset.n) {
        this.showsAll = true;
        this.openSources.add(dataset.n);
        this.render();
        this.triggerEvent('reveal', { selector: `src${dataset.n}` });
      }
    },

    toggleSource({ currentTarget: { dataset } }) {
      const { n } = dataset;
      if (!this.openSources.delete(n)) this.openSources.add(n);
      this.render();
    },

    switchReading() {
      this.wantsOriginal = !this.wantsOriginal;
      this.render();
    },

    showSources() {
      this.showsAll = true;
      this.render();
    },

    copySource({ currentTarget: { dataset } }) {
      const source = this.find().sources.find(({ n }) => n === dataset.n);
      copyLink(this.app, source.url);
    },

    copyCode({ currentTarget: { dataset } }) {
      copy(this.app, this.view.rows[dataset.row].code);
    },

    copyAnswer() {
      const { app } = this;
      const t = wordsFor(app.lang);
      const turn = this.find();
      copy(app, app.answerText(turn, readingView(t, turn, this.wantsOriginal).text) + t.copiedNotice);
    },

    rate({ currentTarget: { dataset } }) {
      const turn = this.find();
      const rating = turn.rating === dataset.rating ? null : dataset.rating;
      this.why = rating === -1 ? 'ask' : '';
      this.app.feedback(turn, rating);
      this.render();
    },

    giveReason({ currentTarget: { dataset } }) {
      const { app } = this;
      const send = (reason) => {
        if (reason) app.feedback(this.find(), -1, reason);
        this.why = 'thanks';
        this.render();
      };
      if (dataset.reason) {
        send(dataset.reason);
        return;
      }
      const t = wordsFor(app.lang);
      wx.showModal({
        title: t.page.why,
        editable: true,
        placeholderText: t.reasonText,
        cancelText: t.cancel,
        confirmText: t.page.send,
        success: ({ confirm, content }) => confirm && send((content || '').trim().slice(0, 300)),
      });
    },

    onLeadInput({ detail }) {
      this.lead.value = detail.value;
    },
    onLeadFocus() {
      this.triggerEvent('reveal', { selector: 'lead' });
    },
    /** The panel makes room for the keyboard. Then the field may have to move up. */
    onLeadKeyboard({ detail }) {
      this.triggerEvent('keyboard', { height: detail.height });
      if (detail.height) setTimeout(() => this.onLeadFocus(), KEYBOARD_MS);
    },
    async sendLead() {
      const { app, lead } = this;
      const t = wordsFor(app.lang);
      const contact = lead.value.trim();
      if (lead.sending) return;
      lead.error = isReachable(contact) ? '' : t.leadInvalid;
      lead.sending = !lead.error;
      this.render();
      if (lead.error) return;
      try {
        // The server adds the question this is about.
        await app.contact({ contact, message: '', name: '' });
        lead.sent = t.leadDone(contact);
        wx.hideKeyboard({ fail() {} });
      } catch (err) {
        lead.error = errorText(t, { code: err.code });
      }
      lead.sending = false;
      this.render();
    },

    retry() {
      this.app.chat.retry(this.find());
    },
    talk() {
      this.triggerEvent('talk');
    },
    leaveMessage() {
      this.triggerEvent('contact');
    },
    contactUs() {
      const url = this.app.config.handoff.url.trim();
      if (/^tel:/i.test(url)) wx.makePhoneCall({ phoneNumber: url.slice(4), fail() {} });
      else copyLink(this.app, url.replace(/^mailto:/i, ''));
    },
  },
});

/** Whoever is talking to a person needs no form. */
const mayLeave = ({ config, human }) => config.handoff.enabled && !human.state;

function phaseText(t, app, turn, phase) {
  if (phase === 'reconnecting') return t.reconnecting;
  if (phase === 'reading') {
    // Naming the sources shows what the answer will be based on.
    const titles = Array.from(new Set(turn.sources.map(({ title }) => pageLabel(title, ''))));
    return `${t.reading} ${titles.slice(0, 2).join(t.comma)}`;
  }
  if (phase !== 'long') return t.phases[phase];
  // Without an id nothing has come from the server yet, so nobody can say that it is at work.
  const text = turn.id ? t.phases.long : t.phases.slow;
  // With a person in the conversation, the button that stops an answer sends messages.
  if (app.human.state) return text;
  return text + t.space + (mayLeave(app) ? t.mayLeave : t.mayStop);
}

/** "Pricing | Gulu Roast" on the site "Gulu Roast (demo)" is "Pricing". */
function pageLabel(title, siteName) {
  const parts = title.split(/\s+[|·•–—-]\s+|\s*[|｜_]\s*/).filter(Boolean);
  const rest = parts.filter((part) => !siteName.toLowerCase().includes(part.toLowerCase()));
  return (rest.length ? rest : parts).join(' · ').slice(0, 120);
}

/** An answer that cites nothing still names what it was based on. */
function listedSources(turn, merged) {
  const cited = citedSources(merged, turn.text);
  if (cited.length || turn.answered === false) return cited;
  return Array.from(new Set(merged.values())).slice(0, VISIBLE_SOURCES);
}

function failureView(t, failure) {
  const { code, retryAt } = failure || { code: 'internal', retryAt: 0 };
  const left = Math.ceil((retryAt - Date.now()) / 1000);
  return {
    text: errorText(t, { code, retryAt }),
    wait: left > 0 ? t.wait(left) : '',
    retry: code !== 'unauthorized' && code !== 'too_long',
  };
}

/** Catches slips such as an empty field or "ok". */
const isReachable = (contact) => (contact.match(/[0-9a-z\u00c0-\uffff]/gi) || []).length >= 4;

/** A person can still help when there is no answer. Not while one is involved already. */
function offerView({ config, human, canTalk }, t, turn) {
  const missed = turn.answered === false;
  if (!(missed || turn.offerHuman) || !config.handoff.enabled || human.state) return null;
  return {
    text: config.handoff.text || (missed ? t.notFound : ''),
    talk: canTalk,
    contact: /^(https?:|mailto:|tel:)/i.test(config.handoff.url.trim()),
  };
}
