import { describe, expect, it, vi } from 'vitest';
import { createBridge } from '../../../src/widget/bridge.ts';

const SHOP = 'https://shop.example.com';

/** As much of a window as the bridge looks at. */
function fakeWindow(over: object = {}, userAgent = 'Mozilla/5.0 Chrome/140') {
  const scripts: { src: string; onload(): void }[] = [];
  const win = {
    navigator: { userAgent },
    location: { href: 'https://assistant.example.net/chat/shop', ancestorOrigins: [] as string[] },
    history: { back: vi.fn() },
    document: {
      referrer: '',
      createElement: () => ({}),
      head: { append: (script: (typeof scripts)[number]) => scripts.push(script) },
    },
    open: vi.fn(),
    close: vi.fn(),
    ...over,
  } as unknown as Window & { parent: Window };
  win.parent ??= win;
  return { win, scripts };
}

/** The messages that a host gets, and the object that gets them. */
function host() {
  const heard: unknown[] = [];
  const view = {
    postMessage(message: string) {
      // The real ones fail without their object, or with anything but a string.
      if (this !== view || typeof message !== 'string') throw new TypeError('Illegal invocation');
      heard.push(JSON.parse(message));
    },
  };
  return { view, heard };
}

const HOSTS: [string, (view: object) => object][] = [
  ['iOS', (view) => ({ webkit: { messageHandlers: { PopbellHost: view } } })],
  ['React Native', (view) => ({ ReactNativeWebView: view })],
  ['Android, Flutter, HarmonyOS and Electron', (view) => ({ PopbellHost: view })],
];

describe.each(HOSTS)('the bridge to %s', (_name, around) => {
  it('hands over everything', () => {
    const { view, heard } = host();
    const { win } = fakeWindow(around(view));
    const bridge = createBridge(win, {}, vi.fn());
    expect(bridge.closable).toBe(true);
    bridge.send({ type: 'ready' });
    bridge.open(`${SHOP}/a#:~:text=b`);
    bridge.open('tel:+8610');
    bridge.send({ type: 'unread', count: 1 });
    bridge.close();
    expect(heard).toEqual([
      { source: 'popbell', type: 'ready' },
      { source: 'popbell', type: 'open', url: `${SHOP}/a#:~:text=b` },
      { source: 'popbell', type: 'open', url: 'tel:+8610' },
      { source: 'popbell', type: 'unread', count: 1 },
      { source: 'popbell', type: 'close' },
    ]);
    expect(win.open).not.toHaveBeenCalled();
    expect(win.close).not.toHaveBeenCalled();
  });
});

describe('the bridge', () => {
  it('takes the first host there is, also when it comes late', () => {
    const [ios, flutter] = [host(), host()];
    const { win } = fakeWindow();
    const bridge = createBridge(win, {}, vi.fn());
    expect(bridge.closable).toBe(false);
    Object.assign(win, { PopbellHost: flutter.view });
    bridge.send({ type: 'ready' });
    Object.assign(win, { webkit: { messageHandlers: { PopbellHost: ios.view } } });
    bridge.close();
    expect([flutter.heard, ios.heard]).toMatchObject([[{ type: 'ready' }], [{ type: 'close' }]]);
  });

  it('is not fooled by the message handlers of another app', () => {
    const { win } = fakeWindow({ webkit: { messageHandlers: { other: {} } } });
    expect(createBridge(win, {}, vi.fn()).closable).toBe(false);
  });

  it('obeys the address about the close button', () => {
    expect(createBridge(fakeWindow().win, { close: true }, vi.fn()).closable).toBe(true);
    const { win } = fakeWindow({ PopbellHost: host().view });
    expect(createBridge(win, { close: false }, vi.fn()).closable).toBe(false);
  });

  it('opens links in a new tab when nothing is around, and leaves the page on request', () => {
    const { win } = fakeWindow();
    const bridge = createBridge(win, { close: true }, vi.fn());
    bridge.send({ type: 'ready' });
    bridge.open(`${SHOP}/a`);
    expect(win.open).toHaveBeenCalledWith(`${SHOP}/a`, '_blank', 'noopener');
    bridge.open('mailto:help@example.com');
    expect(win.location.href).toBe('mailto:help@example.com');
    bridge.close();
    expect(win.close).toHaveBeenCalled();
    expect(win.history.back).toHaveBeenCalled();
  });
});

describe('the bridge in a frame', () => {
  const framed = (over: object) => {
    const parent = { postMessage: vi.fn() };
    const { win } = fakeWindow({ parent, ...over });
    return { win, parent, bridge: createBridge(win, {}, vi.fn()) };
  };

  it('tells only the website around it', () => {
    const { parent, bridge } = framed({ location: { ancestorOrigins: [SHOP, 'https://portal.example'] } });
    expect(bridge.closable).toBe(true);
    bridge.close();
    expect(parent.postMessage).toHaveBeenCalledWith('{"source":"popbell","type":"close"}', SHOP);
  });

  it('finds out who that is in Firefox as well', () => {
    const { parent, bridge } = framed({
      location: {},
      document: { referrer: `${SHOP}/help?token=1` },
    });
    bridge.send({ type: 'unread', count: 2 });
    expect(parent.postMessage).toHaveBeenCalledWith(expect.stringContaining('"count":2'), SHOP);
  });

  it('opens links itself, because not every website listens', () => {
    const { win, parent, bridge } = framed({});
    bridge.open(`${SHOP}/a`);
    expect(win.open).toHaveBeenCalled();
    expect(parent.postMessage).not.toHaveBeenCalled();
  });
});

describe('the bridge in a WeChat mini program', () => {
  const PHONE = 'Mozilla/5.0 (iPhone) MicroMessenger/8.0.50 NetType/WIFI miniProgram/wx0123456789abcdef';

  it.each([
    ['its name', {}, PHONE],
    ['its mark', { __wxjs_environment: 'miniprogram' }, 'Mozilla/5.0 MicroMessenger/6.7'],
  ])('knows it by %s, and goes back through the official script', async (_name, over, agent) => {
    const { win, scripts } = fakeWindow(over, agent);
    const bridge = createBridge(win, {}, vi.fn());
    expect(bridge.closable).toBe(true);
    expect(scripts.map((script) => script.src)).toEqual(['https://res.wx.qq.com/open/js/jweixin-1.3.2.js']);
    const navigateBack = vi.fn();
    bridge.close();
    Object.assign(win, { wx: { miniProgram: { navigateBack } } });
    scripts[0]!.onload();
    await vi.waitFor(() => expect(navigateBack).toHaveBeenCalledOnce());
    bridge.close();
    await vi.waitFor(() => expect(navigateBack).toHaveBeenCalledTimes(2));
    expect(scripts).toHaveLength(1);
  });

  it('copies links, without the part that only browsers understand', () => {
    const copy = vi.fn();
    const { win } = fakeWindow({}, PHONE);
    const bridge = createBridge(win, {}, copy);
    bridge.open(`${SHOP}/a#:~:text=b`);
    expect(copy).toHaveBeenCalledWith(`${SHOP}/a`);
    expect(win.open).not.toHaveBeenCalled();
  });

  it('loads the script nowhere else, not even in WeChat itself', () => {
    const { win, scripts } = fakeWindow({}, 'Mozilla/5.0 (iPhone) MicroMessenger/8.0.50 NetType/WIFI');
    expect(createBridge(win, {}, vi.fn()).closable).toBe(false);
    expect(scripts).toEqual([]);
  });
});
