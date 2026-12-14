import WebKit

/// Opens a shared address the way a browser would, so a share that brought only the address can
/// still send the page.
@MainActor
final class PageCapture: NSObject, WKNavigationDelegate {
    // The script Safari and the Chrome extension run, so every client sends the same page.
    static let script = Bundle(for: PageCapture.self).url(forResource: "Capture", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""

    let web: WKWebView
    // Where the page on screen was served from, after the site's own redirects.
    private var served: URL?
    // On the way to another page, so what is on screen is about to go.
    private var moving = false
    // The site answered with an error, such as a sign-in wall or a check for people.
    private(set) var refused = false
    // Nothing to read: the load failed, or the address is a file and not a page.
    private var unreadable = false

    init(sites: WKWebsiteDataStore) {
        let options = WKWebViewConfiguration()
        options.websiteDataStore = sites
        options.mediaTypesRequiringUserActionForPlayback = .all
        // The share sheet closes before the page has loaded. The page goes on loading on no screen.
        options.preferences.inactiveSchedulingPolicy = .none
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

    /// Waits for the page to arrive and returns it under the shared address, when that is the page it is.
    func page(at shared: URL, within seconds: TimeInterval = 12) async -> SharedPage? {
        let limit = Date.now.addingTimeInterval(seconds)
        var last = -1
        var still = 0
        while true {
            if unreadable || refused || Task.isCancelled { return nil }
            let state = try? await web.evaluateJavaScript(
                "[document.readyState, document.body ? document.body.innerText.length : 0]",
                in: nil, contentWorld: .defaultClient) as? [Any]
            guard !unreadable, !refused, !Task.isCancelled else { return nil }
            let ready = !moving && (state?.first as? String) != "loading"
            let length = state?.last as? Int ?? 0
            // Even a "complete" document can still be waiting for the article below its headline.
            // Require three matching samples of the committed page, 400 ms apart.
            still = ready && length > 0 && length == last ? still + 1 : 0
            if still >= 2 { break }
            if Date.now >= limit {
                // Still changing, but worth taking once it has something to read.
                if !moving && length > 0 { break }
                return nil
            }
            last = ready ? length : -1
            try? await Task.sleep(for: .milliseconds(400))
        }
        guard let shown = await capture(), !moving, !unreadable, !refused, !Task.isCancelled else { return nil }
        return page(shown, at: shared)
    }

    /// The page as it stands now, under its own address.
    func capture() async -> SharedPage? {
        guard let values = try? await web.evaluateJavaScript(
            Self.script + "\nExtensionPreprocessingJS.capture()",
            in: nil, contentWorld: .defaultClient) as? [String: Any],
              let href = values["url"] as? String, let url = URL(string: href) else { return nil }
        return SharedPage(url, title: values["title"] as? String, html: values["html"] as? String)
    }

    /// A captured page under the address that was shared, when that is the page it is: served from
    /// that address, and not moved on since. A site that sends a visitor elsewhere, to sign in for
    /// one, is showing some other page, and gets nil.
    func page(_ shown: SharedPage, at shared: URL) -> SharedPage? {
        guard let served, Self.same(shared, servedFrom: served),
              Self.place(shown.url) == Self.place(shared) else { return nil }
        return SharedPage(shared, title: shown.title, html: shown.html)
    }

    /// Whether a page served from one address is the page asked for at another: the same place, with
    /// nothing that was asked for in the query changed or left out. What the site adds to the query
    /// does not make it another page.
    static func same(_ shared: URL, servedFrom served: URL) -> Bool {
        func query(_ url: URL) -> Set<URLQueryItem> {
            Set(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [])
        }
        return place(shared) == place(served) && query(shared).isSubset(of: query(served))
    }

    // The host and path, with or without "www." and a closing slash.
    private static func place(_ url: URL) -> String {
        let host = url.host?.lowercased() ?? ""
        let path = url.path.hasSuffix("/") ? String(url.path.dropLast()) : url.path
        return (host.hasPrefix("www.") ? String(host.dropFirst(4)) : host) + path
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        (moving, unreadable) = (true, false)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        moving = false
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
        if (error as? URLError)?.code != .cancelled { (moving, unreadable) = (false, true) }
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
        served = answer.response.url
        refused = ((answer.response as? HTTPURLResponse)?.statusCode ?? 200) >= 400
        // A file is saved as a link. Only a page can be read here.
        guard let type = answer.response.mimeType?.lowercased(),
              ["text/html", "application/xhtml+xml"].contains(type) else {
            (moving, unreadable) = (false, true)
            return .cancel
        }
        return .allow
    }
}

extension WKWebsiteDataStore {
    /// Where sites keep a visitor signed in between shares. It belongs to one sign-in to URL Keep,
    /// as the downloads in the app do, and is emptied once the person asks in Settings.
    static func sites(for library: UUID, settings: UserDefaults? = nil) async -> WKWebsiteDataStore {
        let settings = settings ?? KeepAppearance.store
        // Made first: WebKit crashes when asked to list what it holds before anything of its is in use.
        let sites = WKWebsiteDataStore(forIdentifier: library)
        // Another sign-in's sites are never opened again, so removing them is only tidying up.
        for id in await allDataStoreIdentifiers where id != library { try? await remove(forIdentifier: id) }
        if settings.bool(forKey: KeepAppearance.forgetSites) {
            await sites.removeData(ofTypes: allWebsiteDataTypes(), modifiedSince: .distantPast)
            settings.removeObject(forKey: KeepAppearance.forgetSites)
        }
        return sites
    }
}
