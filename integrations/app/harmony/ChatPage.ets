import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';

const SERVER: string = 'https://popbell.example.com';
const SITE: string = 'site_xxx';

export class ChatParams {
  /** What the visitor is looking at in the app. */
  title: string = '';
  /** Signed token from your server when the visitor is signed in. */
  identity: string = '';
}

interface Message {
  source?: string;
  type?: string;
  url?: string;
}

/** What the page sees as window.PopbellHost. */
class Host {
  private receive: (text: string) => void;

  constructor(receive: (text: string) => void) {
    this.receive = receive;
  }

  postMessage(text: string): void {
    this.receive(text);
  }
}

/**
 * The chat page of Popbell, for HarmonyOS 5 (API 12) and newer:
 *
 *   this.getUIContext().getRouter().pushUrl({ url: 'pages/ChatPage', params: params })   // params: ChatParams
 *
 * Turn on the chat page in the console first. Needs the permission ohos.permission.INTERNET.
 */
@Entry
@Component
struct ChatPage {
  private controller: webview.WebviewController = new webview.WebviewController();
  private host: Host = new Host((text: string) => this.receive(text));

  aboutToDisappear(): void {
    try {
      // Otherwise the page is kept in memory.
      this.controller.deleteJavaScriptRegister('PopbellHost');
    } catch (_) {
      // The web view is gone already.
    }
  }

  private address(): string {
    const params = this.getUIContext().getRouter().getParams() as ChatParams | undefined;
    const title = encodeURIComponent(params?.title ?? '');
    // Behind "#", so that the token never appears in a server's log.
    const fragment = params?.identity ? `#identity=${params.identity}` : '';
    return `${SERVER}/chat/${SITE}?title=${title}${fragment}`;
  }

  private receive(text: string): void {
    let message: Message = {};
    try {
      message = JSON.parse(text) as Message;
    } catch (_) {
      return;
    }
    if (message.source !== 'popbell') {
      return;
    }
    if (message.type === 'close') {
      this.getUIContext().getRouter().back();
    } else if (message.type === 'open' && message.url?.startsWith('https://')) {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      context.openLink(message.url).catch(() => {});
    }
  }

  build() {
    Web({ src: this.address(), controller: this.controller })
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .javaScriptProxy({
        object: this.host,
        name: 'PopbellHost',
        methodList: ['postMessage'],
        controller: this.controller
      })
      .width('100%')
      .height('100%')
  }
}
