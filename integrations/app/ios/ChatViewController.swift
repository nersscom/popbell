import UIKit
import WebKit

/// The chat page of Popbell, for iOS 14 and newer:
///
///     present(ChatViewController(title: "G2 drum roaster"), animated: true)
///
/// Turn on the chat page in the console first.
final class ChatViewController: UIViewController {
    private static let server = "https://popbell.example.com"
    private static let site = "site_xxx"

    private let address: URL

    /// - Parameters:
    ///   - title: What the visitor is looking at in the app.
    ///   - identity: Signed token from your server when the visitor is signed in.
    init(title: String = "", identity: String? = nil) {
        var parts = URLComponents(string: "\(Self.server)/chat/\(Self.site)")!
        parts.queryItems = [URLQueryItem(name: "title", value: title)]
        // URLComponents leaves "+" alone, which web pages read as a space.
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        // Behind "#", so that it never appears in a server's log.
        parts.fragment = identity.map { "identity=\($0)" }
        address = parts.url!
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("Create it with init(title:identity:)") }

    override func loadView() {
        let relay = Relay()
        relay.chat = self
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(relay, name: "PopbellHost")
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.load(URLRequest(url: address))
        view = web
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let text = message.body as? String,
              let data = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              data["source"] as? String == "popbell"
        else { return }
        switch data["type"] as? String {
        case "close":
            dismiss(animated: true)
        case "open":
            guard let link = data["url"] as? String, let url = URL(string: link), url.scheme == "https" else { return }
            UIApplication.shared.open(url)
        default:
            break
        }
    }
}

/// WebKit keeps its handlers alive. With the controller itself as the handler, neither would ever be released.
private final class Relay: NSObject, WKScriptMessageHandler {
    weak var chat: ChatViewController?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        chat?.receive(message)
    }
}
