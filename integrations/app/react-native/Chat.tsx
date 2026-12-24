import { Linking, Modal } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

const SERVER = 'https://popbell.example.com';
const SITE = 'site_xxx';

type Props = {
  visible: boolean;
  onClose: () => void;
  /** What the visitor is looking at in the app. */
  title?: string;
  /** Signed token from your server when the visitor is signed in. */
  identity?: string;
};

/**
 * The chat page of Popbell: <Chat visible={open} onClose={() => setOpen(false)} title="G2 drum roaster" />
 *
 * Turn on the chat page in the console first. Needs react-native-webview and React Native 0.81. In an older version, leave
 * out `allowSwipeDismissal`.
 */
export function Chat({ visible, onClose, title = '', identity }: Props) {
  // Behind "#", so that the token never appears in a server's log.
  const fragment = identity ? `#identity=${identity}` : '';
  const uri = `${SERVER}/chat/${SITE}?title=${encodeURIComponent(title)}${fragment}`;

  const receive = ({ nativeEvent }: WebViewMessageEvent) => {
    let data: { source?: unknown; type?: unknown; url?: unknown } | null = null;
    try {
      data = JSON.parse(nativeEvent.data);
    } catch {}
    if (data?.source !== 'popbell') return;
    if (data.type === 'close') onClose();
    if (data.type === 'open' && typeof data.url === 'string' && data.url.startsWith('https://')) {
      Linking.openURL(data.url).catch(() => {});
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      allowSwipeDismissal
      onRequestClose={onClose}
    >
      <WebView source={{ uri }} onMessage={receive} />
    </Modal>
  );
}
