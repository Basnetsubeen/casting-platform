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

final class RoomController: UIViewController, WKNavigationDelegate, URLSessionTaskDelegate {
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

    /// Device management supplies the serial number and the hotel's setup key. Without both, staff enter a code instead.
    private func claimRoom(at endpoint: URL, then open: @escaping () -> Void) {
        let settings = UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed")
        guard let serial = settings?["SerialNumber"] as? String, let key = settings?["SetupKey"] as? String,
              !serial.isEmpty, !key.isEmpty else { return open() }
        var system = utsname()
        uname(&system)
        let model = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        let url = endpoint.deletingLastPathComponent().appendingPathComponent("casting-api/api/tablet/setup")
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "key": key, "serial": serial, "model": model, "system": "iPadOS " + UIDevice.current.systemVersion
        ])
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
        session.dataTask(with: request) { _, response, _ in
            session.finishTasksAndInvalidate()
            // Any other answer means this iPad already has its room or was not entered. The page then shows which.
            guard let response = response as? HTTPURLResponse, response.statusCode == 204,
                  let header = response.value(forHTTPHeaderField: "Set-Cookie"),
                  let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: endpoint)
                    .first(where: { $0.name == "hotelTablet" && $0.isSecure }) else { return open() }
            WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie, completionHandler: open)
        }.resume()
    }

    /// The setup key goes only to the configured hotel address.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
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
        claimRoom(at: endpoint) { [weak self, weak web] in
            guard let web, web === self?.browser else { return }
            web.load(URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
        }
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
