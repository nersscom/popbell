/**
 * The chat page inside something else: a mini program, the web view of an app, a frame. Hosts get one JSON string per
 * message, such as {"source":"popbell","type":"close"}. docs/API.md has the list.
 */
import type { Screen } from './screen.ts';

export type HostMessage =
  { type: 'ready' } | { type: 'close' } | { type: 'open'; url: string } | { type: 'unread'; count: number };

interface WebView {
  postMessage(message: string): void;
}
interface WeChat {
  miniProgram: { navigateBack(): void };
}
declare global {
  interface Window {
    webkit?: { messageHandlers?: { PopbellHost?: WebView } };
    ReactNativeWebView?: WebView;
    PopbellHost?: WebView;
    __wxjs_environment?: string;
    wx?: WeChat;
  }
}

/** Named in the page's Content-Security-Policy as well. */
const WECHAT_SDK = 'https://res.wx.qq.com/open/js/jweixin-1.3.2.js';

export interface Bridge {
  /** Something around the page can take it away. */
  readonly closable: boolean;
  send(message: HostMessage): void;
  close(): void;
  open(url: string): void;
}

/** `copy` is for hosts that cannot open other websites. */
export function createBridge(
  win: Window,
  { close }: Pick<Screen, 'close'>,
  copy: (url: string) => void,
): Bridge {
  const inWeChat = () =>
    win.__wxjs_environment === 'miniprogram' || /miniprogram/i.test(win.navigator.userAgent);
  /** Looked up each time: some hosts put their object there late. */
  const app = () => win.webkit?.messageHandlers?.PopbellHost ?? win.ReactNativeWebView ?? win.PopbellHost;
  const isFramed = () => win.parent !== win;

  let sdk: Promise<WeChat | undefined> | undefined;
  const loadSdk = () => {
    sdk ??= new Promise((resolve) => {
      const script = win.document.createElement('script');
      script.src = WECHAT_SDK;
      script.onload = script.onerror = () => resolve(win.wx);
      win.document.head.append(script);
    });
    return sdk;
  };

  /** The page around the frame, which is one of the allowed websites. Firefox does not tell it directly. */
  const framer = () => {
    const [origin] = Array.from(win.location.ancestorOrigins ?? []);
    const { referrer } = win.document;
    return origin ?? (referrer ? new URL(referrer).origin : '*');
  };

  function send(message: HostMessage): void {
    // WeChat hands messages over only when the page is left, so there is no use in sending any.
    if (inWeChat()) return;
    const text = JSON.stringify({ source: 'popbell', ...message });
    const host = app();
    if (host) host.postMessage(text);
    else if (isFramed()) win.parent.postMessage(text, framer());
  }

  if (inWeChat()) void loadSdk();

  return {
    get closable() {
      return close ?? (inWeChat() || !!app() || isFramed());
    },
    send,

    close() {
      if (inWeChat()) return void loadSdk().then((wx) => wx?.miniProgram.navigateBack());
      if (app() || isFramed()) return send({ type: 'close' });
      // Works only for a tab that a script has opened. In any other the visitor came from somewhere.
      win.close();
      win.history.back();
    },

    open(url) {
      if (inWeChat()) copy(url.replace(/#?:~:text=.*$/, ''));
      else if (app()) send({ type: 'open', url });
      // Also in a frame: a new tab works there, while a website that does not listen would leave the link dead.
      else if (/^https?:/i.test(url)) win.open(url, '_blank', 'noopener');
      else win.location.href = url;
    },
  };
}
