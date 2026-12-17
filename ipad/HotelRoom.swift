import UIKit
import WebKit

@main
final class HotelRoomApp: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = RoomController()
        window.makeKeyAndVisible()
        self.window = window
        application.isIdleTimerDisabled = true
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        (window?.rootViewController as? RoomController)?.conceal()
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        (window?.rootViewController as? RoomController)?.resume()
    }
}

final class RoomController: UIViewController, WKNavigationDelegate {
    private var browser: WKWebView?
    private var endpoint: URL?
    private var retry: Timer?
    private var needsRefresh = true
    private let message = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        message.textAlignment = .center
        message.numberOfLines = 0
        message.font = .preferredFont(forTextStyle: .title2)
        message.frame = view.bounds.insetBy(dx: 40, dy: 40)
        message.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(message)
        NotificationCenter.default.addObserver(self, selector: #selector(configurationChanged(_:)),
                                               name: UserDefaults.didChangeNotification, object: nil)
        resume()
    }

    private func managedURL() -> URL? {
        let settings = UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed")
        guard let value = settings?["HotelOrigin"] as? String,
              let origin = URL(string: value), origin.scheme == "https", origin.host != nil,
              origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
              ["", "/"].contains(origin.path) else { return nil }
        return origin.appendingPathComponent("tablet")
    }

    @objc private func configurationChanged(_ notification: Notification) {
        if managedURL() != endpoint {
            conceal()
            resume()
        }
    }

    func conceal() {
        retry?.invalidate()
        browser?.navigationDelegate = nil
        browser?.stopLoading()
        browser?.removeFromSuperview()
        browser = nil
        message.text = "Hotel room"
        needsRefresh = true
    }

    func resume() {
        guard needsRefresh else { return }
        endpoint = managedURL()
        guard let endpoint else {
            message.text = "Waiting for hotel configuration.\nContact the front desk."
            return
        }
        needsRefresh = false
        message.text = "Connecting to the hotel…"
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: view.bounds, configuration: configuration)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.allowsBackForwardNavigationGestures = false
        web.allowsLinkPreview = false
        web.navigationDelegate = self
        web.isHidden = true
        view.addSubview(web)
        browser = web
        web.load(URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
    }

    private func reconnect() {
        conceal()
        message.text = "Reconnecting to the hotel…"
        retry = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
            self?.resume()
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = navigationAction.targetFrame?.isMainFrame == true && navigationAction.request.url == endpoint
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let response = navigationResponse.response as? HTTPURLResponse
        let allowed = response?.url == endpoint && response?.statusCode == 200 && response?.mimeType == "text/html"
        decisionHandler(allowed ? .allow : .cancel)
        if !allowed { reconnect() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { webView.isHidden = false }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { reconnect() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { reconnect() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reconnect() }
}
