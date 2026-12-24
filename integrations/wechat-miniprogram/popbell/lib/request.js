const { createDecoder } = require('./utf8');
const { createParser } = require('./sse');
const { solve } = require('./pow');

/** The server sends a ping well within this time, so silence means the connection is dead. */
const SILENCE_MS = 45000;
/** Phones that do not pass on pieces deliver the answer when it is complete, and nothing before. */
const WHOLE_MS = 120000;
const REQUEST_MS = 20000;

/** `code` is one of the server's, or "network", or "domain": WeChat does not let this mini program call the server. */
function failure(code, detail = {}) {
  return Object.assign(new Error(detail.message || code), {
    code,
    retryAfter: detail.retryAfter,
    challenge: detail.challenge,
  });
}

/** From `fail` of wx.request. The mistake every new mini program makes gets its own name. */
function refused({ errMsg = '' }) {
  return failure(/domain list/i.test(errMsg) ? 'domain' : 'network', { message: errMsg });
}

function answered(status, body) {
  let data = body;
  try {
    if (typeof body === 'string') data = JSON.parse(body);
  } catch (_) {}
  const error = data && data.error;
  // Without a code it comes from something in between, such as a proxy whose server is being restarted.
  return error ? failure(error.code, error) : failure('network', { message: `HTTP ${status}` });
}

function createClient(server) {
  const options = (path, body) => ({
    url: `${server}/v1/${path}`,
    method: 'POST',
    data: JSON.stringify(body),
    header: { 'content-type': 'text/plain' },
  });

  const once = (path, body) =>
    new Promise((resolve, reject) => {
      wx.request({
        ...options(path, body),
        timeout: REQUEST_MS,
        success: ({ statusCode, data }) =>
          statusCode === 200 ? resolve(data) : reject(answered(statusCode, data)),
        fail: (err) => reject(refused(err)),
      });
    });

  /** Also solves the challenge when the server wants one: a new conversation, or a pace that looks automated. */
  async function post(path, body) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(path, body);
      } catch (err) {
        if (!err.challenge || attempt === 2) throw err;
        body = { ...body, pow: await solve(err.challenge) };
      }
    }
  }

  /**
   * Calls `onEvent` for every event. `done` settles when the server has closed the stream. `isLive()` tells whether
   * anything arrived while the stream was open.
   */
  function stream(path, body, onEvent) {
    const decode = createDecoder();
    const parse = createParser();
    let task;
    let timer;
    let over = false;
    let pieces = 0;
    /** What came without being an event: the server's reason for refusing. */
    let text = '';
    let events = 0;
    let finish;
    const take = (data) => {
      const piece = typeof data === 'string' ? data : decode(data);
      if (!events) text += piece;
      for (const item of parse(piece)) {
        if (over) return;
        events++;
        onEvent(JSON.parse(item));
      }
    };
    const done = new Promise((resolve, reject) => {
      finish = (error) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const wait = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish(failure('network', { message: 'silence' }));
          task.abort();
        }, ms);
      };
      wait(WHOLE_MS);
      task = wx.request({
        ...options(path, body),
        enableChunked: true,
        responseType: 'arraybuffer',
        // The limit covers the whole stream, not the time until the first byte.
        timeout: 600000,
        success({ statusCode, data }) {
          // Without pieces the body is here in one go. With them it is empty or repeats what is already known.
          if (!over && !pieces && data) take(data);
          finish(statusCode === 200 ? null : answered(statusCode, text));
        },
        fail: (err) => finish(refused(err)),
      });
      if (task.onChunkReceived) {
        task.onChunkReceived(({ data }) => {
          if (over) return;
          pieces++;
          wait(SILENCE_MS);
          take(data);
        });
      }
    });
    return {
      done,
      isLive: () => pieces > 0,
      /** Leaves `done` open: whoever aborts does not wait for it any more. */
      abort() {
        over = true;
        clearTimeout(timer);
        task.abort();
      },
    };
  }

  return { post, stream };
}

module.exports = { createClient, failure };
