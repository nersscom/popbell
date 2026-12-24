const { appId, isReleased } = require('./phone');
const { setupHint, wordsFor } = require('./words');

function put(app, data, done) {
  const t = wordsFor(app.lang);
  const say = (title) => wx.showToast({ title, icon: 'none' });
  wx.setClipboardData({
    data,
    // Replaces WeChat's own message, which does not say what to do with a link.
    success: () => say(done),
    fail({ errMsg = '' }) {
      if (!isReleased() || /privacy/i.test(errMsg)) {
        console.warn(`[Popbell] ${setupHint(app.lang, 'clipboard', { appId: appId() })} (${errMsg})`);
      }
      say(t.notCopied);
    },
  });
}

const copy = (app, text) => put(app, text, wordsFor(app.lang).copied);
/** A mini program cannot open other websites, so a link can only be taken along. */
const copyLink = (app, url) => put(app, url, wordsFor(app.lang).linkCopied);

module.exports = { copy, copyLink };
