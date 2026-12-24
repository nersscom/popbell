const { written } = require('./conversation');

/** How long "is typing" stays after the last sign of it, and how often the visitor's own typing is reported. */
const TYPING_SHOWN_MS = 6000;
const TYPING_SENT_MS = 3000;
/** After a connection that held this long, the next pause is short again. */
const STABLE_MS = 10000;
const MAX_PAUSE_MS = 30000;
/** How often a connection that only waits for staff to step in is tried again. */
const MAX_WATCH_FAILURES = 4;
/** The server sends the state at once. If nothing arrives, this phone does not pass on pieces: ask from time to time. */
const PIECES_MS = 6000;
const POLL_MS = 4000;
/** Everything else is an answer: trying again would not change it. */
const TEMPORARY = ['network', 'rate_limited', 'busy', 'internal', 'upstream_error'];

/**
 * Talking to a person. The messages are in the conversation; this keeps the state and the connection.
 * `poll()` returns { human, messages } the way /v1/boot does.
 */
function createHuman(opts) {
  const { client, session, chat, changed } = opts;
  /** Null while the assistant answers. */
  let state = null;
  /** `state` may be out of date: the stream begins with the truth. */
  let unsure = false;
  let watching = false;
  /** 'requesting', 'failed', 'offline', 'typing' or ''. */
  let note = '';
  let typingTimer;
  let typedAt = 0;
  let connection = null;
  let polls = false;
  /** Newest message from the stream or a load. Messages that came another way do not count: some may be missing. */
  let cursor;
  let flushing = false;
  let held = [];
  const sleepers = new Set();

  const sleep = (ms) =>
    new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        sleepers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      sleepers.add(wake);
    });
  const rest = (attempt, retryAfter = 0) =>
    sleep(
      Math.max(Math.min(MAX_PAUSE_MS, 1000 * 2 ** attempt) * (0.5 + Math.random() / 2), retryAfter * 1000),
    );
  const wakeAll = () => {
    for (const wake of Array.from(sleepers)) wake();
  };

  const setNote = (next) => {
    if (note === next) return;
    note = next;
    changed();
  };
  const endNote = (which) => {
    if (note === which) setNote('');
  };

  const disconnect = () => {
    if (connection) {
      connection.closed = true;
      if (connection.stream) connection.stream.abort();
    }
    connection = null;
    endNote('offline');
    endNote('typing');
  };

  const setState = (next) => {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    note = '';
    // When it is over the server ends the stream, after the notice that says so.
    if (next) connect();
    changed();
  };

  const take = (message) => {
    // The stream may bring the visitor's own message back before /v1/say has told its id.
    if (flushing && message.role === 'user') {
      held.push(message);
      return;
    }
    if (chat.add(message) && message.mode === 'human') endNote('typing');
  };

  const apply = (event) => {
    if (event.type === 'typing') {
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => endNote('typing'), TYPING_SHOWN_MS);
      if (state && state.stage === 'active') setNote('typing');
    } else if (event.type === 'message') {
      cursor = event.message.id;
      take(event.message);
    } else if (event.type === 'state') {
      unsure = false;
      setState(event.human);
    }
  };

  const online = () => {
    if (note !== 'offline') return;
    setNote('');
    // What could not be sent has no reason to wait any longer.
    wakeAll();
  };

  /** One connection, until the server ends it. */
  async function listen(own) {
    own.stream = client.stream('live', { token: session.token, after: cursor, watch: watching }, (event) => {
      if (own.closed) return;
      online();
      apply(event);
    });
    const { stream } = own;
    const probe = setTimeout(() => {
      if (own.closed || stream.isLive()) return;
      polls = true;
      stream.abort();
      own.stream = null;
      own.skip();
    }, PIECES_MS);
    const skipped = new Promise((resolve) => {
      own.skip = resolve;
    });
    try {
      await Promise.race([stream.done, skipped]);
    } finally {
      clearTimeout(probe);
    }
  }

  async function poll(own) {
    const { human, messages } = await opts.poll();
    if (own.closed) return;
    online();
    for (const message of messages) if (message.mode === 'human' || message.mode === 'notice') take(message);
    apply({ type: 'state', human });
    if (human) await sleep(POLL_MS);
  }

  async function connect() {
    if (connection || opts.hidden()) return;
    const own = { closed: false, stream: null, skip: null };
    connection = own;
    const isTalk = () => !!state || unsure;
    // Without a stream, watching would mean asking for ever.
    for (let failures = 0; (isTalk() || (watching && !polls)) && session.token; failures++) {
      const since = Date.now();
      let retryAfter;
      try {
        if (polls) await poll(own);
        else await listen(own);
        if (own.closed) return;
        if (polls) {
          failures = -1;
          continue;
        }
        // Ended at once: nobody can step in.
        if (Date.now() - since < STABLE_MS) watching = false;
      } catch (err) {
        retryAfter = err.retryAfter;
        if (!own.closed && !TEMPORARY.includes(err.code)) {
          unsure = false;
          watching = false;
          setState(null);
        }
      }
      if (own.closed) return;
      if (Date.now() - since > STABLE_MS) failures = 0;
      if (!isTalk() && (!watching || failures === MAX_WATCH_FAILURES)) break;
      if (failures && isTalk()) setNote('offline');
      await rest(failures, retryAfter);
      if (own.closed) return;
    }
    if (connection === own) connection = null;
  }

  const verify = () => {
    unsure = true;
    connect();
  };

  /** Sends what is waiting, one after the other, so that messages arrive in the order they were written. */
  async function flush() {
    if (flushing) return;
    flushing = true;
    for (let failures = 0; ; ) {
      const turn = chat.turns.find(({ delivery }) => delivery && delivery !== 'failed');
      if (!turn) break;
      try {
        const page = { url: turn.pageUrl || '', title: turn.pageTitle || '' };
        const body = { token: session.token, text: turn.text, clientId: turn.clientId, page };
        const { message } = await client.post('say', body);
        failures = 0;
        // Not after the conversation was deleted in the meantime.
        if (chat.turns.includes(turn)) chat.deliver(turn, message);
      } catch (err) {
        const temporary = TEMPORARY.includes(err.code);
        turn.delivery = temporary ? 'waiting' : 'failed';
        changed();
        if (temporary) await rest(failures++, err.retryAfter);
        // Nobody is there any more. The stream has the notice that says so.
        else if (err.code === 'conflict') verify();
      }
    }
    flushing = false;
    for (const message of held.splice(0)) take(message);
  }

  const send = (turn) => {
    chat.queue({ ...turn, delivery: 'sending' });
    flush();
    if (!state) verify();
  };

  return {
    get state() {
      return state;
    },
    get note() {
      return note;
    },
    send,
    say: (text) => send(written(text, opts.page())),

    /** Puts back what was known before a restart, until load(). */
    restore(next) {
      state = next;
    },

    /** The server's view. `last` is the newest message it came with; undefined when they were not used. */
    load(next, last) {
      if (last) cursor = last;
      // Something may have happened since the server wrote this.
      unsure = !next && !!state;
      state = next || state;
      disconnect();
      connect();
      flush();
      changed();
    },

    /** Asks for a person. False: nobody is available. */
    async request() {
      if (state || note === 'requesting') return true;
      setNote('requesting');
      try {
        const body = { token: await session.ensure(), action: 'request', page: opts.page() };
        const { human } = await client.post('human', body);
        setNote('');
        setState(human);
        return !!human;
      } catch (err) {
        // The next attempt starts a new conversation.
        if (err.code === 'invalid_token') session.set(null);
        setNote('failed');
        return true;
      }
    },

    /** Back to the assistant, from the queue or from a conversation. */
    async leave() {
      setNote('');
      if (!state) return;
      const { token } = session;
      setState(null);
      const body = { token, action: 'leave', page: opts.page() };
      await client.post('human', body).catch(() => session.token === token && verify());
    },

    /** Stays connected while the assistant answers, because staff may step in. */
    watch() {
      watching = true;
      connect();
    },

    typed() {
      if (!state || state.stage !== 'active' || Date.now() - typedAt < TYPING_SENT_MS) return;
      typedAt = Date.now();
      client.post('typing', { token: session.token }).catch(() => {});
    },

    /** The mini program went to the background, where WeChat cuts connections anyway. */
    pause: disconnect,

    resume() {
      disconnect();
      wakeAll();
      connect();
      flush();
    },

    clear() {
      state = null;
      unsure = false;
      watching = false;
      note = '';
      cursor = undefined;
      held = [];
      disconnect();
      wakeAll();
      changed();
    },
  };
}

module.exports = { createHuman };
