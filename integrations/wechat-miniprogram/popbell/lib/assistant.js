const { createClient } = require('./request');
const { createConversation } = require('./conversation');
const { createHuman } = require('./human');
const { plainText, parseMarkdown, safeLink } = require('./markdown');
const { solve } = require('./pow');
const { appId, baseInfo } = require('./phone');
const { setupHint } = require('./words');

const MAX_KEPT = 40;
const SAVE_MS = 800;
/** Codes that mean that the mini program is not set up yet. Visitors cannot do anything about them. */
const SETUP = ['domain', 'origin_not_allowed', 'unknown_site', 'missing'];

/** Everything a JWT says is checked by the server. This only tells whether it is about the same person as before. */
function subjectOf(jwt) {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = new Uint8Array(wx.base64ToArrayBuffer(part.padEnd(Math.ceil(part.length / 4) * 4, '=')));
    return String(JSON.parse(String.fromCharCode(...bytes)).sub);
  } catch (_) {
    return '';
  }
}

function read(key) {
  try {
    return wx.getStorageSync(key) || null;
  } catch (_) {
    return null;
  }
}

/** Storage can be full or blocked. The conversation then lasts until the mini program is closed. */
function write(key, value) {
  try {
    if (value === null) wx.removeStorageSync(key);
    else wx.setStorageSync(key, value);
  } catch (_) {}
}

/**
 * One assistant for the whole mini program: the pages show it, but the conversation, its connections and what is kept
 * on the phone live here, so it goes on when the visitor moves to another page.
 */
function createAssistant(server, site) {
  const prefix = `popbell:${site}:`;
  const client = createClient(server);
  const listeners = new Set();
  const kept = read(`${prefix}kept`) || {};
  let token = read(`${prefix}token`);
  /** Who the conversation belongs to. Empty for a visitor who is not signed in. */
  let owner = read(`${prefix}owner`) || '';
  let identity = '';
  let challenge = null;
  let solving = null;
  let creating = null;
  let booting = null;
  let saving = 0;
  let hidden = false;
  let page = { url: '', title: '' };

  const changed = () => {
    for (const listener of Array.from(listeners)) listener();
    if (!saving) saving = setTimeout(save, SAVE_MS);
  };

  function save() {
    clearTimeout(saving);
    saving = 0;
    const data = {
      config: me.config,
      draft: me.draft,
      seen: me.seen,
      human: human.state,
      messages: chat.turns
        .filter((turn) => turn.id && turn.status !== 'error' && !turn.delivery)
        .slice(-MAX_KEPT),
      unsent: chat.turns.filter((turn) => turn.delivery),
    };
    wx.setStorage({ key: `${prefix}kept`, data, fail() {} });
  }

  // ------------------------------------------------------------- the conversation's token

  const prepare = () => {
    if (!token && challenge && !solving) solving = solve(challenge);
  };

  async function create() {
    // The challenge may be too old by now. The refusal carries a new one, which post() solves.
    prepare();
    const body = { site, page, lang: me.lang, pow: solving ? await solving : undefined };
    const res = await client.post('session', body);
    challenge = null;
    solving = null;
    session.set(res.token);
    if (identity) await tie();
    return token;
  }

  const session = {
    get token() {
      return token;
    },
    set(next) {
      token = next;
      write(`${prefix}token`, next);
      if (!next) setOwner('');
    },
    /** Creates the conversation on first use. Concurrent calls share one. */
    ensure() {
      if (token) return Promise.resolve(token);
      if (!creating) {
        const end = () => {
          creating = null;
        };
        creating = create();
        creating.then(end, end);
      }
      return creating;
    },
  };

  const chat = createConversation({
    client,
    session,
    changed,
    lang: () => me.lang,
    page: () => page,
    hidden: () => hidden,
    answered() {
      if (withStaff()) human.watch();
    },
    withHuman: (question) => human.send(question),
  });

  const human = createHuman({
    client,
    session,
    chat,
    changed,
    page: () => page,
    hidden: () => hidden,
    async poll() {
      const { session: now } = await client.post('boot', { site, token, page, lang: me.lang });
      return now ? { human: now.human, messages: now.messages } : { human: null, messages: [] };
    },
  });

  const withStaff = () => !!me.config && me.config.handoff.enabled && me.config.handoff.live;

  // ------------------------------------------------------------- signed-in visitors

  function setOwner(next) {
    owner = next;
    write(`${prefix}owner`, next || null);
  }

  /** Leaves the conversation as it is on the server and starts with an empty one here. */
  function forget() {
    session.set(null);
    human.clear();
    chat.clear();
  }

  /** Tells the server who the visitor is. The answer may be the conversation this person has on another device. */
  async function tie() {
    const jwt = identity;
    try {
      const res = await client.post('identify', { token, identity: jwt });
      if (jwt !== identity) return;
      const moved = res.token !== token;
      if (moved) session.set(res.token);
      setOwner(subjectOf(jwt));
      if (moved) await boot();
    } catch (err) {
      if (err.code === 'invalid_token') forget();
      else console.warn(`[Popbell] identity: ${err.code} (${err.message})`);
    }
  }

  // ------------------------------------------------------------- the server's view

  async function boot() {
    const body = { site, page, lang: me.lang };
    const sent = token;
    if (sent) body.token = sent;
    const res = await client.post('boot', body);
    me.config = res.config;
    me.suggestions = res.suggestions;
    me.problem = null;
    challenge = res.challenge || null;
    solving = null;
    if (res.session) {
      const { messages, activeMessageId } = res.session;
      const last = messages.length ? messages[messages.length - 1].id : undefined;
      // What is there at the first start is not news.
      if (!me.seen) me.seen = last || '';
      human.load(res.session.human, chat.load(messages, activeMessageId) ? last : undefined);
      if (me.canTalk && last) human.watch();
    } else if (sent && sent === token) forget();
    changed();
  }

  const me = {
    chat,
    human,
    config: kept.config || null,
    suggestions: [],
    /** Why it did not start: { code, hint }. `hint` is for whoever builds the mini program. */
    problem: null,
    lang: 'zh',
    draft: kept.draft || '',
    /** Id of the newest message the visitor has seen. */
    seen: kept.seen || '',

    /** A person can be offered now. */
    get canTalk() {
      return withStaff() && me.config.staffOnline && !human.state;
    },

    /** The newest message from a person, or about one, that came while the panel was closed. */
    get unread() {
      const news = ({ mode, text }) => mode === 'human' || (mode === 'notice' && text !== 'human.waiting');
      const from = chat.turns.findIndex((turn) => turn.id === me.seen) + 1;
      return chat.turns.slice(from).filter(news).pop() || null;
    },

    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    markSeen() {
      const known = chat.turns.filter((turn) => !turn.delivery);
      if (known.length) me.seen = known[known.length - 1].id;
    },

    /** Asks the server once. After a failure, the next call tries again. */
    start() {
      if (!booting) {
        booting = (server && site ? boot() : Promise.reject({ code: 'missing', message: '' })).catch(
          (err) => {
            booting = null;
            const setup = SETUP.includes(err.code);
            const where = { server, site, appId: appId() };
            me.problem = { code: err.code, hint: setup ? setupHint(me.lang, err.code, where) : '' };
            console.warn(`[Popbell] ${me.problem.hint || `${err.code}: ${err.message}`}`);
            changed();
          },
        );
      }
      return booting;
    },

    /** The page the visitor is on now. One with an address on the website has questions of its own. */
    async visit(next) {
      const moved = next.url !== page.url && me.config && booting;
      page = next;
      if (!moved) return;
      await booting;
      const res = await client.post('suggest', { site, page: next, lang: me.lang }).catch(() => null);
      if (!res || page !== next) return;
      me.suggestions = res.suggestions;
      me.config = { ...me.config, hidden: res.hidden, staffOnline: res.staffOnline };
      changed();
    },

    /** The panel opens: have the proof of work done by the time the visitor has written a question. */
    prepare() {
      if (identity && !token) session.ensure().catch(() => {});
      else prepare();
    },

    /** A signed token from the owner's server, or an empty one when the visitor signs out. */
    identify(jwt) {
      if (jwt === identity) return;
      identity = jwt || '';
      if (owner && (!jwt || subjectOf(jwt) !== owner)) forget();
      if (identity && token) tie();
    },

    ask(text) {
      const question = text.trim();
      if (!question) return true;
      if (human.state) {
        human.say(question);
        return true;
      }
      return chat.ask(question);
    },

    /** Sends a message again that staff did not get. */
    resend(turn) {
      if (chat.busy && !human.state) return;
      chat.drop(turn);
      me.ask(turn.text);
    },

    /** Returns false when nobody is there: the contact form is the way then. */
    async talk() {
      if (withStaff() && (await human.request())) return true;
      me.config = { ...me.config, staffOnline: false };
      changed();
      return false;
    },

    feedback(turn, rating, reason) {
      turn.rating = rating;
      client.post('feedback', { token, messageId: turn.id, rating, reason }).catch(() => {});
      changed();
    },

    async contact(input) {
      await client.post('contact', { token: await session.ensure(), ...input, page });
      // One is enough, wherever in the conversation it was asked for.
      for (const turn of chat.turns) turn.offerContact = false;
      changed();
    },

    async startOver() {
      const old = token;
      const left = human.leave();
      forget();
      await left;
      if (old) await client.post('reset', { token: old }).catch(() => {});
      await boot().catch(() => {});
    },

    /** The address to copy when a link in an answer is tapped, or null when it is not one of the website's. */
    link(url, sources) {
      const hosts = (sources || []).map(
        (source) => (/^https?:\/\/([^/?#]+)/i.exec(source.url || '') || [])[1],
      );
      return safeLink(url, me.config.linkHosts.concat(hosts.filter(Boolean)));
    },

    /** `text`: what of it is on the screen. */
    answerText(turn, text) {
      const sourceOf = (n) => ((turn.sources || []).some((source) => source.n === n) ? n : 0);
      return plainText(parseMarkdown(text, { link: () => null, sourceOf }));
    },

    /** The mini program went to the background, or is back. */
    show(visible) {
      hidden = !visible;
      if (hidden) {
        human.pause();
        save();
      } else me.reconnect();
    },

    /** Connections may have died without a word, in the background or with the network. */
    reconnect() {
      if (hidden) return;
      if (!me.config || me.problem) me.start();
      chat.reconnect();
      human.resume();
    },
  };

  chat.restore((kept.messages || []).map((message) => ({ ...message })));
  human.restore(kept.human || null);
  for (const turn of kept.unsent || []) chat.queue(turn);
  return me;
}

const assistants = new Map();

/** The same assistant for every page and component that names the same server and site. */
function assistantFor(server, site) {
  const address = String(server || '')
    .trim()
    .replace(/\/+$/, '');
  const key = `${address} ${site}`;
  let found = assistants.get(key);
  if (!found) {
    found = createAssistant(address, site);
    found.key = key;
    assistants.set(key, found);
    wx.onAppShow(() => found.show(true));
    wx.onAppHide(() => found.show(false));
    if (wx.onNetworkStatusChange) {
      wx.onNetworkStatusChange(({ isConnected }) => isConnected && found.reconnect());
    }
  }
  return found;
}

/** For the parts of the component, which get the key from it. */
const assistantOf = (key) => assistants.get(key);

/** Which language to speak: what the page asks for, then the website's setting, then WeChat's. */
function languageOf(wanted, config) {
  if (wanted) return /^zh/i.test(wanted) ? 'zh' : 'en';
  const set = config && config.appearance.lang;
  if (set && set !== 'auto') return set;
  return /^zh|^$/i.test(baseInfo().language || '') ? 'zh' : 'en';
}

module.exports = { assistantFor, assistantOf, languageOf };
