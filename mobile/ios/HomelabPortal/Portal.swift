import Combine
import SwiftUI
import UIKit
import WebKit

/// The portal's address and the one web view that shows it. Pages on the portal's domain and its
/// subdomains (your apps) stay in the app; other links open in Safari.
@MainActor
final class Portal: NSObject, ObservableObject {
    @Published private(set) var home: URL?
    @Published private(set) var isLoading = false
    @Published private(set) var progress = 0.0

    /// What to show in the "change address" box, e.g. example.com.
    private(set) var address = ""
    private var appDomain = ""

    let webView: WKWebView
    private var watchers: [AnyCancellable] = []
    private var downloads: [WKDownload: URL] = [:]

    override init() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        // "HomelabPortalApp" tells the portal it's inside the app, so it opens apps here instead of
        // in a new tab. The Safari part keeps apps like Jellyfin treating this as Safari.
        config.applicationNameForUserAgent = "Mobile/15E148 Safari/604.1 HomelabPortalApp/1.0"
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true   // swipe from the edge to go back
        webView.isOpaque = false
        webView.backgroundColor = UIColor(Theme.background)
        webView.scrollView.backgroundColor = UIColor(Theme.background)
        #if DEBUG
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        #endif

        watchers = [
            webView.publisher(for: \.estimatedProgress).receive(on: RunLoop.main).sink { [weak self] in self?.progress = $0 },
            webView.publisher(for: \.isLoading).receive(on: RunLoop.main).sink { [weak self] in self?.isLoading = $0 },
        ]

        let saved = UserDefaults.standard.string(forKey: "portalAddress")
        let built = Bundle.main.object(forInfoDictionaryKey: "PortalURL") as? String
        if setAddress(saved ?? built ?? "") { goHome() }
    }

    /// Accepts "example.com", "https://example.com/launch" and so on. Returns false if it isn't an address.
    @discardableResult
    func setAddress(_ raw: String) -> Bool {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return false }
        if !text.contains("://") { text = "https://" + text }
        guard let parts = URLComponents(string: text), let host = parts.host?.lowercased(),
              host.contains("."), !host.hasPrefix("."), !host.hasSuffix(".") else { return false }

        // The portal only signs people in over HTTPS, so always use it.
        var url = URLComponents()
        url.scheme = "https"
        url.host = host
        url.port = parts.port
        url.path = "/launch"
        guard let launch = url.url else { return false }

        address = host + (parts.port.map { ":\($0)" } ?? "")
        // portal.example.com keeps *.example.com in the app; example.com keeps *.example.com.
        let labels = host.split(separator: ".")
        appDomain = labels.count >= 3 ? labels.dropFirst().joined(separator: ".") : host
        home = launch
        UserDefaults.standard.set(address, forKey: "portalAddress")
        return true
    }

    func goHome() {
        guard let home else { return }
        webView.load(URLRequest(url: home))
    }

    func reload() {
        if webView.url == nil { goHome() } else { webView.reload() }
    }

    private func isInApp(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host?.lowercased(), !appDomain.isEmpty else { return false }
        return host == appDomain || host.hasSuffix("." + appDomain)
    }

    private func openOutside(_ url: URL) {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }

    private func showOffline() {
        let html = """
        <!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
        <body style="margin:0;background:#0d1216;color:#a3b3bc;font:17px/1.5 -apple-system,sans-serif;
        display:flex;align-items:center;justify-content:center;height:100vh;text-align:center">
        <div style="padding:24px"><p style="color:#e4ecf0;font-size:20px;margin:0 0 8px">Can’t reach the portal</p>
        <p style="margin:0">Check your connection, then tap Launcher to try again.</p></div></body>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    /// Shows a view controller over whatever is on screen. Returns false if there's nowhere to show it.
    @discardableResult
    private func present(_ controller: UIViewController) -> Bool {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard var top = scenes.first(where: { $0.activationState == .foregroundActive })?.keyWindow?.rootViewController
                ?? scenes.first?.keyWindow?.rootViewController else { return false }
        while let next = top.presentedViewController { top = next }
        if let popover = controller.popoverPresentationController {   // iPad
            popover.sourceView = top.view
            popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.maxY - 60, width: 0, height: 0)
        }
        top.present(controller, animated: true)
        return true
    }
}

// MARK: - Navigation

extension Portal: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        if navigationAction.shouldPerformDownload { return .download }
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else { return .cancel }
        if ["about", "data", "blob"].contains(scheme) { return .allow }
        if isInApp(url) { return .allow }
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        if !mainFrame && (scheme == "https" || scheme == "http") { return .allow }   // embedded content
        openOutside(url)   // other websites, mail and phone links
        return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard navigationResponse.isForMainFrame else { return .allow }
        if let http = navigationResponse.response as? HTTPURLResponse,
           let disposition = http.value(forHTTPHeaderField: "Content-Disposition"),
           disposition.lowercased().hasPrefix("attachment") {
            return .download
        }
        return navigationResponse.canShowMIMEType ? .allow : .download
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        // Cancelled loads, and ones we turned into downloads or sent to Safari, aren't real failures.
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return }
        showOffline()
    }
}

// MARK: - New windows and JavaScript dialogs

extension Portal: WKUIDelegate {
    /// Links that ask for a new window open right here instead.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if isInApp(url) { webView.load(navigationAction.request) } else { openOutside(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume() })
            if !present(alert) { done.resume() }
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: true) })
            if !present(alert) { done.resume(returning: false) }
        }
    }
}

// MARK: - Downloads

extension Portal: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent(suggestedFilename.isEmpty ? "download" : suggestedFilename)
        downloads[download] = file
        return file
    }

    /// Hands the finished file to the share sheet, where "Save to Files" puts it on the phone.
    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: download) else { return }
        present(UIActivityViewController(activityItems: [file], applicationActivities: nil))
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: download)
    }
}
