import WebKit

/// Opens a shared address the way a browser would, so a share that brought only the address can
/// still send the page. Sign-ins made here stay in this extension's own web data on the iPhone.
@MainActor
final class PageCapture: NSObject, WKNavigationDelegate {
    // The script Safari and the Chrome extension run, so every client sends the same page.
    static let script = Bundle(for: PageCapture.self).url(forResource: "Capture", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""

    let web: WKWebView
    // The site answered with an error, such as a sign-in wall or a check for people.
    private(set) var refused = false
    // Nothing to read: the load failed, or the address is a file and not a page.
    private var unreadable = false

    override init() {
        let options = WKWebViewConfiguration()
        options.mediaTypesRequiringUserActionForPlayback = .all
        // The size of a phone screen, so the page lays out and loads photos as it would in a browser.
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: options)
        super.init()
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true
    }

    func open(_ url: URL) {
        (refused, unreadable) = (false, false)
        web.load(URLRequest(url: url))
    }

    /// Waits for the page to finish arriving, then returns it as the capture script sees it.
    func page(within seconds: TimeInterval = 12) async -> SharedPage? {
        let limit = Date.now.addingTimeInterval(seconds)
        var last = -1
        while true {
            if unreadable || refused || Task.isCancelled { return nil }
            let state = try? await web.evaluateJavaScript(
                "[document.readyState, document.body ? document.body.innerText.length : 0]",
                in: nil, contentWorld: .defaultClient) as? [Any]
            let length = state?.last as? Int ?? 0
            // Loaded, with no redirect under way, and the text stopped growing between two looks.
            if !web.isLoading, state?.first as? String == "complete", length > 0, length == last { break }
            if Date.now >= limit {
                // A page still fetching extras is worth taking once it has something to read.
                if length > 0 { break }
                return nil
            }
            last = length
            try? await Task.sleep(for: .milliseconds(400))
        }
        return await capture()
    }

    /// The page as it stands now.
    func capture() async -> SharedPage? {
        guard let values = try? await web.evaluateJavaScript(
            Self.script + "\nExtensionPreprocessingJS.capture()",
            in: nil, contentWorld: .defaultClient) as? [String: Any],
              let href = values["url"] as? String, let url = URL(string: href) else { return nil }
        return SharedPage(url, title: values["title"] as? String, html: values["html"] as? String)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        unreadable = false
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        unreadable = true
    }

    // One load giving way to the next is a redirect, not a failure.
    private func failed(_ error: Error) {
        if (error as? URLError)?.code != .cancelled { unreadable = true }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        let web = ["http", "https"].contains(action.request.url?.scheme?.lowercased())
        guard let frame = action.targetFrame else {
            // A link meant for a new window opens here. This is the only one.
            if web { webView.load(action.request) }
            return .cancel
        }
        // Only web pages. A link into another app has nowhere to go from here.
        return web || !frame.isMainFrame ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor answer: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard answer.isForMainFrame else { return .allow }
        refused = ((answer.response as? HTTPURLResponse)?.statusCode ?? 200) >= 400
        // A file is saved as a link. Only a page can be read here.
        guard let type = answer.response.mimeType?.lowercased(),
              ["text/html", "application/xhtml+xml"].contains(type) else {
            unreadable = true
            return .cancel
        }
        return .allow
    }
}

extension SharedPage {
    /// This page under the address that was shared, when that is where it loaded. A site that sends
    /// a visitor elsewhere, to sign in for one, is showing some other page, and gets nil.
    func at(_ shared: URL) -> SharedPage? {
        // The same place with or without "www.", a closing slash, or anything after the path.
        func place(_ url: URL) -> String {
            let host = url.host?.lowercased() ?? ""
            let path = url.path.hasSuffix("/") ? String(url.path.dropLast()) : url.path
            return (host.hasPrefix("www.") ? String(host.dropFirst(4)) : host) + path
        }
        return place(url) == place(shared) ? SharedPage(shared, title: title, html: html) : nil
    }
}
