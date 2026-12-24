import AVFoundation
import UIKit
import WebKit

/// The published phone; a debug build takes another address from its launch arguments, and keeps it: -site http://localhost:8742/
private let site: URL = {
    #if DEBUG
    if let s = UserDefaults.standard.string(forKey: "site"), let u = URL(string: s) {
        UserDefaults.standard.set(s, forKey: "site")
        return u
    }
    #endif
    return URL(string: "https://android-in-browser.vercel.app/")!
}()

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: session.role)
        c.delegateClass = SceneDelegate.self
        return c
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        window!.rootViewController = PhoneController()
        window!.makeKeyAndVisible()
    }
    func sceneDidEnterBackground(_ scene: UIScene) { (window?.rootViewController as? PhoneController)?.save() }
}

/// The whole screen below the iPhone's status bar is the page.
final class PhoneController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let network = PhoneNetwork(host: site.host()!)
    private let devices = PhoneDevices(host: site.host()!)
    private var web: WKWebView!
    private let retry = UIButton(type: .system)
    private var lastCrash = Date.distantPast
    private var edge: NSKeyValueObservation?
    private var statusBar = UIStatusBarStyle.default

    override var preferredStatusBarStyle: UIStatusBarStyle { statusBar }
    /// A swipe from an edge is Android's first; the second one is the iPhone's.
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }

    override func viewDidLoad() {
        view.backgroundColor = UIColor(named: "Back")
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        c.userContentController.add(network, name: "network")
        c.userContentController.add(devices, name: "devices")
        web = WKWebView(frame: view.bounds, configuration: c)
        network.page = web
        devices.page = web
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        web.isInspectable = true
        #endif
        // The page's theme colour is that of Android's upper edge: the iPhone's status bar continues it.
        edge = web.observe(\.themeColor) { [weak self] web, _ in
            MainActor.assumeIsolated { self?.follow(web.themeColor) }
        }
        let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
        var look = UIButton.Configuration.filled()
        look.title = chinese ? "重试" : "Try again"
        look.subtitle = chinese ? "Android 没能载入，请检查网络。" : "Android could not be loaded. Check your connection."
        look.titleAlignment = .center
        look.cornerStyle = .large
        look.baseBackgroundColor = UIColor(red: 0.043, green: 0.42, blue: 0.373, alpha: 1)
        look.contentInsets = .init(top: 14, leading: 22, bottom: 14, trailing: 22)
        retry.configuration = look
        retry.isHidden = true
        retry.addAction(UIAction { [weak self] _ in self?.load() }, for: .touchUpInside)
        for v in [web!, retry] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor), web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            retry.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
            retry.centerXAnchor.constraint(equalTo: view.centerXAnchor), retry.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        load()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        UIApplication.shared.isIdleTimerDisabled = true
        // Both of iOS's questions at the first start, one after the other, instead of in the middle of a call or a picture.
        Task {
            for kind in [AVMediaType.audio, .video] where AVCaptureDevice.authorizationStatus(for: kind) == .notDetermined {
                _ = await AVCaptureDevice.requestAccess(for: kind)
            }
        }
    }

    private func follow(_ colour: UIColor?) {
        var white: CGFloat = 0
        let back = colour ?? UIColor(named: "Back")!
        back.resolvedColor(with: traitCollection).getWhite(&white, alpha: nil)
        statusBar = white > 0.5 ? .darkContent : .lightContent
        UIView.animate(withDuration: 0.25) {
            self.view.backgroundColor = back
            self.setNeedsStatusBarAppearanceUpdate()
        }
    }

    private func load() {
        retry.isHidden = true
        web.isHidden = false
        var to = site
        // The switch in the iPhone's settings; the page asks before it empties the phone.
        if UserDefaults.standard.bool(forKey: "reset") {
            UserDefaults.standard.set(false, forKey: "reset")
            to.append(queryItems: [URLQueryItem(name: "reset", value: nil)])
        }
        web.load(URLRequest(url: to))
    }

    /// Saves the phone before iOS stops the page: a page alone is stopped at once.
    func save() {
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            app.endBackgroundTask(task)
            task = .invalid
        }
        task = app.beginBackgroundTask(expirationHandler: end)
        web.callAsyncJavaScript("await globalThis.saver?.save()", arguments: [:], in: nil, in: .page) { _ in end() }
    }

    private func stop() {
        network.stop()
        devices.stop()
    }

    private func failed() {
        stop()
        web.isHidden = true
        follow(nil)
        retry.isHidden = false
    }

    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url?.host() == site.host() ? .allow : .cancel
    }
    func webView(_ w: WKWebView, didStartProvisionalNavigation n: WKNavigation!) { stop() }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        // The page moves on by itself (again.html), which cancels a load.
        if (e as NSError).code != NSURLErrorCancelled { failed() }
    }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
        // iOS ends a page that takes too much memory. Start over, but not in a circle.
        defer { lastCrash = .now }
        if lastCrash.timeIntervalSinceNow > -60 { failed() } else { stop(); load() }
    }

    /// iOS asks the user for the microphone and the camera; the web view would ask a second time.
    func webView(_ w: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy f: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
        f.isMainFrame && origin.host == site.host() ? .grant : .deny
    }
    /// Without this a page's question is answered with no.
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage text: String, initiatedByFrame f: WKFrameInfo) async -> Bool {
        await withCheckedContinuation { done in
            let a = UIAlertController(title: nil, message: text, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: true) })
            present(a, animated: true)
        }
    }
}
