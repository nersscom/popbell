const { failure } = require('./request');
const { solve } = require('./pow');

const RESUME_DELAYS = [300, 1000, 2500, 5000];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The server only needs it to be unique within one conversation, so Math.random is enough. */
function newId() {
  const part = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');
  return `${Date.now().toString(36)}-${part()}-${part()}`;
}

/** A message of the visitor, before the server has given it an id. */
function written(text, page) {
  const clientId = newId();
  return {
    key: clientId,
    id: clientId,
    clientId,
    role: 'user',
    text,
    status: 'done',
    createdAt: Date.now(),
    pageUrl: page.url || null,
    pageTitle: page.title || null,
  };
}

/**
 * Questions and answers. A turn is a message of the server plus what only this phone knows: `key`, which stays when
 * the server gives the message its id, `stage`, `failure`, and `delivery` of a message to staff that is on its way.
 */
function createConversation(opts) {
  const { client, session, changed } = opts;
  let turns = [];
  let running = null;

  const writing = () => turns.find((turn) => turn.status === 'streaming');
  const cancel = () => {
    if (!running) return;
    running.stopped = true;
    if (running.stream) running.stream.abort();
    running = null;
  };

  const fail = (answer, { code, retryAfter }) => {
    answer.status = 'error';
    answer.stage = '';
    answer.failure = { code, retryAt: retryAfter ? Date.now() + retryAfter * 1000 : 0 };
  };

  const apply = (answer, event) => {
    if (event.type === 'meta') {
      answer.id = event.messageId;
      // The phone's clock may be wrong, and messages from staff are placed by time.
      answer.createdAt = event.userMessage.createdAt;
    } else if (event.type === 'status') answer.stage = event.stage;
    else if (event.type === 'sources') answer.sources = event.sources;
    else if (event.type === 'error') fail(answer, event);
    else if (event.type === 'delta') {
      answer.stage = '';
      answer.text += event.text;
    } else if (event.message) {
      // `contact` is what the visitor typed as a way to reach them. Only this phone has it.
      Object.assign(answer, event.message, { contact: event.contact });
      if (answer.status === 'error') fail(answer, { code: 'upstream_error' });
      else {
        answer.stage = '';
        if (answer.status !== 'streaming') opts.answered(answer);
      }
    }
    changed();
  };

  const stopOnServer = (messageId) => {
    client.post('stop', { token: session.token, messageId }).catch(() => {});
  };

  /** `open(onEvent, own)` starts the stream and returns a promise for its end. */
  async function run(answer, asked, open) {
    const own = { turn: answer, asked, stopping: false, stopped: false, stream: null };
    running = own;
    const onEvent = (event) => {
      if (own.stopped || answer.status !== 'streaming') {
        // Stopped before the server had named the answer: now it can be told.
        if (own.stopping && event.type === 'meta') {
          own.stopping = false;
          own.stream.abort();
          stopOnServer(event.messageId);
        }
        return;
      }
      if (event.type === 'delta') own.failures = 0;
      apply(answer, event);
      if (answer.status !== 'streaming' && running === own) running = null;
    };
    for (own.failures = 0; ; own.failures++) {
      let error = failure('network');
      try {
        await open(onEvent, own);
      } catch (err) {
        error = err;
      }
      if (own.stopped || own.stopping || answer.status !== 'streaming') return;
      const { code } = error;
      if (code === 'with_human') {
        running = null;
        const [question] = turns.splice(turns.indexOf(answer) - 1, 2);
        opts.withHuman(question);
        return;
      }
      // WeChat cuts connections in the background. The server keeps writing; follow() continues when the visitor is back.
      if (answer.id && code === 'network' && opts.hidden()) {
        running = null;
        return;
      }
      if (!answer.id || code !== 'network' || own.failures >= RESUME_DELAYS.length) {
        running = null;
        fail(answer, error);
        changed();
        return;
      }
      // That mostly works at once.
      if (own.failures) {
        answer.stage = 'reconnecting';
        changed();
      }
      await pause(RESUME_DELAYS[own.failures]);
      if (own.stopped) return;
      open = resume(answer);
    }
  }

  const openStream = (own, path, body, onEvent) => {
    own.stream = client.stream(path, body, onEvent);
    return own.stream.done;
  };

  const resume = (answer) => (onEvent, own) =>
    openStream(own, 'resume', { token: session.token, messageId: answer.id }, onEvent);

  const follow = () => {
    const answer = writing();
    if (answer && answer.id && !running && !opts.hidden()) run(answer, false, resume(answer));
  };

  const request = (user, answer, page) => async (onEvent, own) => {
    let pow;
    for (let attempt = 0; ; attempt++) {
      try {
        const token = await session.ensure();
        if (own.stopped) return;
        const body = { token, text: user.text, clientId: user.clientId, page, lang: opts.lang(), pow };
        await openStream(own, 'ask', body, (event) => {
          if (event.type === 'meta') Object.assign(user, event.userMessage);
          onEvent(event);
        });
        return;
      } catch (err) {
        if (attempt === 2) throw err;
        if (err.code === 'invalid_token') session.set(null);
        else if (err.code === 'challenge_required' && err.challenge) {
          answer.stage = 'verifying';
          changed();
          pow = await solve(err.challenge);
          answer.stage = 'sending';
          changed();
        } else throw err;
      }
    }
  };

  const start = (user, page) => {
    const answer = {
      ...user,
      key: newId(),
      id: '',
      role: 'assistant',
      text: '',
      status: 'streaming',
      stage: 'sending',
    };
    turns.push(answer);
    changed();
    run(answer, true, request(user, answer, page));
  };

  return {
    get turns() {
      return turns;
    },
    get busy() {
      return !!writing();
    },
    follow,

    /** After a while in the background the old connection may be dead without knowing it. */
    reconnect() {
      if (running && running.turn.id) cancel();
      follow();
    },

    /** Shows what was kept on the phone until load() brings the server's view. */
    restore(messages) {
      turns = messages.map((message) => ({ ...message, key: message.id, stage: '' }));
    },

    /** Returns false when the visitor was faster, so that the server's list does not have the question yet. */
    load(messages, activeId) {
      if (running && running.asked) return false;
      cancel();
      const known = new Map(turns.map((turn) => [turn.id, turn]));
      const unsent = turns.filter((turn) => turn.delivery);
      turns = messages.map((message) => {
        const old = known.get(message.id);
        const turn = { ...message };
        if (old && turn.status === 'streaming' && old.text.length > turn.text.length) turn.text = old.text;
        if (turn.status === 'streaming' && turn.id !== activeId) turn.status = 'stopped';
        return Object.assign(old || { key: turn.id }, turn);
      });
      turns.push(...unsent);
      changed();
      follow();
      return true;
    },

    /** Returns false while another answer is being written. */
    ask(text) {
      if (writing()) return false;
      const page = opts.page();
      const user = written(text, page);
      turns.push(user);
      start(user, page);
      return true;
    },

    /** Asks the question behind a failed answer again. */
    retry(answer) {
      const at = turns.indexOf(answer);
      const user = turns[at - 1];
      if (writing() || !user) return;
      if (answer.id && answer.failure.code === 'network') {
        answer.status = 'streaming';
        answer.stage = 'reconnecting';
        changed();
        follow();
        return;
      }
      // Without a server id the question may or may not have arrived: the same client id cannot duplicate it.
      if (answer.id) user.clientId = newId();
      turns.splice(at - 1, 2);
      turns.push(user);
      start(user, opts.page());
    },

    /** `shown` of a turn is how much of its text is on the screen: stopping must not make more appear. */
    stop() {
      const answer = writing();
      if (!answer) return;
      const own = running;
      running = null;
      answer.status = 'stopped';
      answer.stage = '';
      answer.text = answer.text.slice(0, answer.shown);
      if (own && answer.id) {
        own.stopped = true;
        own.stream.abort();
        stopOnServer(answer.id);
      } else if (own) own.stopping = true;
      changed();
    },

    /** Takes in a message that was not asked for here, such as one from staff. Returns false when it is known. */
    add(message) {
      const same = turns.find((turn) => turn.id === message.id);
      if (same) {
        // The translation of a message can come later than the message.
        if (message.translation) {
          Object.assign(same, message);
          changed();
        }
        return false;
      }
      // Unsent messages stay last. Others keep the server's order, also when they arrive late.
      let at = turns.length;
      for (; at > 0; at--) {
        const { delivery, id, clientId, createdAt } = turns[at - 1];
        const known = id && id !== clientId;
        if (!delivery && !(known && createdAt > message.createdAt)) break;
      }
      turns.splice(at, 0, { ...message, key: message.id });
      changed();
      follow();
      return true;
    },

    /** Shows a message to staff that is still to be sent. */
    queue(turn) {
      turns.push(turn);
      changed();
    },

    /** The server has a queued message and calls it this. */
    deliver(turn, message) {
      // After a lost response it may be here already, from the stream.
      turns = turns.filter((other) => other === turn || other.id !== message.id);
      Object.assign(turn, message, { delivery: '' });
      changed();
    },

    drop(turn) {
      turns = turns.filter((other) => other !== turn);
      changed();
    },

    clear() {
      cancel();
      turns = [];
      changed();
    },
  };
}

module.exports = { createConversation, written };
