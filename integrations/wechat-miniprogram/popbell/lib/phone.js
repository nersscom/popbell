/** What this phone and this WeChat are like. Older versions lack some of the calls. */

const ask = (name, fallback) => {
  try {
    return wx[name]();
  } catch (_) {
    return fallback;
  }
};

const baseInfo = () => ask('getAppBaseInfo') || ask('getSystemInfoSync', {});
const windowInfo = () => ask('getWindowInfo') || ask('getSystemInfoSync', {});
const program = () => (ask('getAccountInfoSync') || {}).miniProgram || {};

const appId = () => program().appId || '';
/** False for the versions that only developers and testers see. */
const isReleased = () => (program().envVersion || 'release') === 'release';

/** The oldest base library this is written for. root-portal, which lifts the panel out of the page, came in 2.25.2. */
function isOld() {
  const [major = 0, minor = 0, patch = 0] = String(baseInfo().SDKVersion || '99')
    .split('.')
    .map(Number);
  return major * 1e6 + minor * 1e3 + patch < 2026001;
}

/**
 * The room the panel may take: `full` is the height of the page, without WeChat's own buttons when there is no title
 * bar. `below` is what lies under the page, such as a tab bar. The keyboard's height includes that.
 */
function room() {
  const info = windowInfo();
  const height = info.windowHeight || 640;
  const below = Math.max(0, info.screenHeight - (info.screenTop || 0) - height) || 0;
  // A title bar of its own: the page begins below it.
  if (info.screenTop !== 0) return { height, full: height - 12, below: info.screenTop ? below : 0 };
  const buttons = ask('getMenuButtonBoundingClientRect');
  const top = buttons && buttons.bottom ? buttons.bottom : (info.statusBarHeight || 20) + 44;
  return { height, full: height - top - 8, below };
}

module.exports = { appId, baseInfo, isOld, isReleased, room };
