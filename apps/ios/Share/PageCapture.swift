import WebKit
import Combine

/// What the share sheet and library need from a page that opens off screen.
@MainActor
protocol BackgroundPage: AnyObject {
    var first: PageCapture.Showing? { get }
    var taken: PageCapture.Showing? { get }
    var unreadable: Bool { get }
    func open(_ url: URL)
    func page(at url: URL, within seconds: TimeInterval) async -> SharedPage?
    func fuller(at url: URL, within seconds: TimeInterval, than earlier: PageCapture.Showing) async -> SharedPage?
    func stopLoading()
}

/// Opens a shared address the way a browser would, so a share that brought only the address can
/// still send the page.
@MainActor
final class PageCapture: NSObject, WKNavigationDelegate, WKUIDelegate, BackgroundPage {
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
    @Published private(set) var unreadable = false
    // Every host a page here was asked of, through sign-ins and redirects.
    private(set) var visited = Set<String>()
    // What the page showed when it was first taken, and when it was last taken for showing more.
    private(set) var first: Showing?
    private(set) var taken: Showing?
    // The page on screen, once it has arrived. An address still on its way is not it.
    @Published private(set) var shown: URL?
    // A window the page opened, as sites do to hand a sign-in to another service. Only a page
    // someone is looking at has one. It is shown over the page and can answer it.
    @Published private(set) var window: PageWindow?
    // Hosts such a window went to. What they keep is theirs, not the publisher's.
    private(set) var apart = Set<String>()
    // What the page and its window did, for telling afterwards why a sign-in got stuck.
    @Published private(set) var trail = [String]()
    private let began = Date.now

    private let secureOnly: Bool
    private let windows: Bool

    init(sites: WKWebsiteDataStore, secureOnly: Bool = false, unseen: Bool = false, windows: Bool = false) {
        self.secureOnly = secureOnly
        self.windows = windows
        let options = WKWebViewConfiguration()
        options.websiteDataStore = sites
        options.mediaTypesRequiringUserActionForPlayback = .all
        // The share sheet closes before the page has loaded, and the app finishes a share with no
        // page shown at all. The page goes on loading on no screen.
        if !secureOnly || unseen { options.preferences.inactiveSchedulingPolicy = .none }
        // The size of a phone screen, so the page lays out and loads photos as it would in a browser.
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: options)
        super.init()
        web.navigationDelegate = self
        if windows { web.uiDelegate = self }
        web.allowsBackForwardNavigationGestures = true
    }

    /// Adds to the trail of a page on screen.
    func note(_ what: String, _ url: URL? = nil) {
        guard windows, trail.count < 400 else { return }
        trail.append(String(format: "%6.1f  ", Date.now.timeIntervalSince(began)) + what + (url.map { "  " + Self.trace($0) } ?? ""))
    }

    /// An address without what a site may have put a secret in: no query, and no long part of its path.
    static func trace(_ url: URL) -> String {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme) else { return (url.scheme ?? "") + ":" }
        let parts = url.path.split(separator: "/").prefix(4).map { $0.count > 20 ? "…" : String($0) }
        return (scheme == "https" ? "" : "http://") + (url.host ?? "") + "/" + parts.joined(separator: "/")
    }

    func open(_ url: URL) {
        (refused, unreadable) = (false, false)
        web.load(URLRequest(url: url))
    }

    func stopLoading() { web.stopLoading() }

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
        first = await showing()
        guard let shown = await capture(), !moving, !unreadable, !refused, !Task.isCancelled else { return nil }
        return page(shown, at: shared)
    }

    /// What a page says of itself and shows of its text.
    struct Showing: Equatable {
        // It marks itself, or a part of itself, as not free to read.
        let paid: Bool
        // Words in the article's visible paragraphs.
        let words: Int
        // Words in the part it names as paid, or nil when it names none.
        let part: Int?

        // The rest of the article has arrived: the part the page calls paid has appeared, or the
        // text is half as long again.
        func fuller(than earlier: Showing) -> Bool {
            (earlier.part == 0 && (part ?? 0) >= 50) || (words >= earlier.words + 150 && words * 2 >= earlier.words * 3)
        }
    }

    // The marking is the one sites publish for search engines, so no site needs naming here.
    private func showing() async -> Showing? {
        guard let found = try? await web.evaluateJavaScript("""
            (() => {
                const parts = [];
                let paid = false;
                const walk = (value) => {
                    if (Array.isArray(value)) return value.forEach(walk);
                    if (!value || typeof value !== "object") return;
                    if (String(value.isAccessibleForFree).toLowerCase() === "false") {
                        paid = true;
                        parts.push(...[].concat(value.cssSelector || []).filter((selector) => typeof selector === "string"));
                    }
                    Object.values(value).forEach(walk);
                };
                for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
                    try { walk(JSON.parse(script.textContent)); } catch {}
                }
                const words = (elements) => elements.filter((element) => element.getClientRects().length > 0)
                    .reduce((count, element) => count + (element.innerText.trim().match(/\\S+/g) || []).length, 0);
                const article = document.querySelector("article") || document.querySelector("main") || document.body;
                let part = -1;
                for (const selector of parts) {
                    try { part = Math.max(part, 0) + words([...document.querySelectorAll(selector)]); } catch {}
                }
                return [paid, article ? words([...article.querySelectorAll("p")]) : 0, part];
            })()
            """, in: nil, contentWorld: .defaultClient) as? [Any],
              found.count == 3, let paid = found[0] as? Bool, let words = found[1] as? Int,
              let part = found[2] as? Int else { return nil }
        return Showing(paid: paid, words: words, part: part < 0 ? nil : part)
    }

    /// A page for subscribers can show its opening first and the rest once the site knows its
    /// reader. Waits for more than `earlier` showed, and returns the page once that has arrived
    /// and come to rest. Nil when it never does or the task is cancelled.
    func fuller(at shared: URL, within seconds: TimeInterval, than earlier: Showing) async -> SharedPage? {
        let limit = Date.now.addingTimeInterval(seconds)
        var last: Showing?
        var still = 0
        while Date.now < limit, !unreadable, !refused, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(400))
            let now = moving ? nil : await showing()
            still = now.map { $0.fuller(than: earlier) && $0 == last } == true ? still + 1 : 0
            last = now
            if still >= 2 {
                guard let shown = await capture(), !moving, !unreadable, !refused,
                      !Task.isCancelled else { return nil }
                taken = now
                return page(shown, at: shared)
            }
        }
        return nil
    }

    /// The page as it stands now, under its own address.
    func capture(avoidLogin: Bool = false) async -> SharedPage? {
        let check = avoidLogin ? """
        Array.from(document.querySelectorAll('input[type="password"],input[autocomplete="one-time-code"]'))
            .some(input => input.getClientRects().length > 0) ? null :
        """ : ""
        guard let values = try? await web.evaluateJavaScript(
            Self.script + "\n" + check + "ExtensionPreprocessingJS.capture()",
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

    // A reader upgrade can only update the article the user opened. Never send
    // a sign-in redirect, a different story or a page still changing location.
    func readerPage(at original: URL) async -> SharedPage? {
        guard !moving, !refused, !unreadable, !web.isLoading,
              let served, Self.readerMatches(original, served),
              let current = web.url, Self.readerMatches(original, current),
              let shown = await capture(avoidLogin: true), !Task.isCancelled,
              !moving, !refused, !unreadable, !web.isLoading,
              self.served == served, web.url == current, shown.url == current, shown.html != nil else { return nil }
        return SharedPage(original, title: shown.title, html: shown.html)
    }

    /// For a page someone is looking at, who asked for this article in full. Waits, through sign-in
    /// pages and any others, until the article at its own address shows more than `earlier` and has
    /// come to rest, and returns it as the reader's button would. Nil once the wait is cancelled.
    func readerFuller(at original: URL, than earlier: Showing) async -> SharedPage? {
        var last: Showing?
        var still = 0
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(500))
            guard !moving, !refused, !unreadable, !web.isLoading, window == nil,
                  let current = web.url, Self.readerMatches(original, current) else {
                (last, still) = (nil, 0)
                continue
            }
            let now = await showing()
            still = now.map { $0.fuller(than: earlier) && $0 == last } == true ? still + 1 : 0
            last = now
            if still >= 2, !Task.isCancelled, let page = await readerPage(at: original) {
                taken = now
                return page
            }
        }
        return nil
    }

    // A sign-in can return to the canonical article without the NYT app's share
    // tag. Preserve every other query item, including article selectors.
    static func readerMatches(_ original: URL, _ address: URL) -> Bool {
        original.scheme == address.scheme && original.port == address.port &&
            place(original) == place(address) &&
            original.articleAddress.query == address.articleAddress.query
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
        note("asked for", webView.url)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        moving = false
        shown = webView.url
        note("shown", webView.url)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        unreadable = true
        note("page stopped")
    }

    // One load giving way to the next is a redirect, not a failure.
    private func failed(_ error: Error) {
        note("failed \((error as NSError).domain) \((error as NSError).code)")
        if (error as? URLError)?.code != .cancelled { (moving, unreadable) = (false, true) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        let url = action.request.url
        let web = ["http", "https"].contains(url?.scheme?.lowercased())
        guard let frame = action.targetFrame else {
            // A form sent to a new window goes there whole when someone is looking, as a window the
            // page's script opens does without asking here.
            if windows, action.navigationType != .linkActivated {
                note("sends a form to a window", url)
                return PageWindow.allowed(url, secureOnly: secureOnly, empty: false) ? .allow : .cancel
            }
            if secureOnly, url?.scheme != "https" { return .cancel }
            // A plain link meant for a new window opens here. This is the only one.
            if web { webView.load(action.request) }
            return .cancel
        }
        guard frame.isMainFrame else { return .allow }
        if web, let host = url?.host { visited.insert(host.lowercased()) }
        // Only web pages. A link into another app has nowhere to go from here.
        guard web, !secureOnly || url?.scheme == "https" else {
            note("refused", url)
            return .cancel
        }
        return .allow
    }

    // A page on screen opens its windows as a browser does, so a sign-in it hands to another service
    // can answer it. Loaded over the page instead, that sign-in has nobody left to answer.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard windows, PageWindow.allowed(action.request.url, secureOnly: secureOnly, empty: true) else { return nil }
        // One at a time. Another takes the place of the first.
        let opened = PageWindow(for: self, configuration: configuration, size: web.bounds.size, secureOnly: secureOnly)
        note("window opened", action.request.url)
        window = opened
        return opened.web
    }

    /// Closes the window the page opened. The page finds it closed, as it would in a browser.
    func closeWindow() {
        guard let window else { return }
        note("window closed")
        window.web.stopLoading()
        self.window = nil
    }

    fileprivate func went(_ host: String) { apart.insert(host) }

    func webView(_ webView: WKWebView, decidePolicyFor answer: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard answer.isForMainFrame else { return .allow }
        served = answer.response.url
        refused = ((answer.response as? HTTPURLResponse)?.statusCode ?? 200) >= 400
        if refused { note("answered \((answer.response as? HTTPURLResponse)?.statusCode ?? 0)", answer.response.url) }
        // A file is saved as a link. Only a page can be read here.
        guard let type = answer.response.mimeType?.lowercased(),
              ["text/html", "application/xhtml+xml"].contains(type) else {
            (moving, unreadable) = (false, true)
            return .cancel
        }
        return .allow
    }
}

/// A window a page on screen opened, usually another service's sign-in. It goes where a browser's
/// would and nowhere else, and it closes when its own page says so.
@MainActor
final class PageWindow: NSObject, WKNavigationDelegate, WKUIDelegate {
    let web: WKWebView
    // The page showing in it, once it has arrived.
    @Published private(set) var shown: URL?
    private weak var page: PageCapture?
    private let secureOnly: Bool

    fileprivate init(for page: PageCapture, configuration: WKWebViewConfiguration, size: CGSize, secureOnly: Bool) {
        (self.page, self.secureOnly) = (page, secureOnly)
        // WebKit ties the window to the page that opened it through this configuration.
        web = WKWebView(frame: CGRect(origin: .zero, size: size), configuration: configuration)
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
    }

    /// Whether a window may show this address. An empty one is what a page opens before filling it in.
    static func allowed(_ url: URL?, secureOnly: Bool, empty: Bool) -> Bool {
        guard let url, !url.absoluteString.isEmpty else { return empty }
        switch url.scheme?.lowercased() {
        case "https": return true
        case "http": return !secureOnly
        case "about": return empty && url.absoluteString == "about:blank"
        default: return false
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        let url = action.request.url
        guard let frame = action.targetFrame else {
            // A window opens none of its own. A link of its for one opens in it.
            if Self.allowed(url, secureOnly: secureOnly, empty: false) { webView.load(action.request) }
            return .cancel
        }
        guard frame.isMainFrame else { return .allow }
        guard Self.allowed(url, secureOnly: secureOnly, empty: true) else {
            page?.note("window refused", url)
            return .cancel
        }
        if let host = url?.host?.lowercased() { page?.went(host) }
        page?.note("window asked for", url)
        return .allow
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        shown = webView.url
        page?.note("window shown", webView.url)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        page?.note("window failed \((error as NSError).domain) \((error as NSError).code)")
    }

    func webViewDidClose(_ webView: WKWebView) {
        page?.note("window closed itself")
        page?.closeWindow()
    }
}

extension WKWebsiteDataStore {
    /// Where sites keep a visitor signed in between shares. It belongs to one sign-in to URL Keep,
    /// as the downloads in the app do, and is emptied once the person asks in Settings.
    static func sites(for library: UUID, settings: UserDefaults? = nil) async -> WKWebsiteDataStore {
        let settings = settings ?? KeepAppearance.store
        let sites = await librarySites(for: library)
        if settings.bool(forKey: KeepAppearance.forgetSites) {
            await sites.removeData(ofTypes: allWebsiteDataTypes(), modifiedSince: .distantPast)
            settings.removeObject(forKey: KeepAppearance.forgetSites)
        }
        return sites
    }

    // Each process has its own WebKit sandbox. Only the share extension consumes
    // the deferred reset request. The app can clear its own data immediately.
    static func librarySites(for library: UUID) async -> WKWebsiteDataStore {
        // Made first: WebKit crashes when asked to list what it holds before anything of its is in use.
        let sites = WKWebsiteDataStore(forIdentifier: library)
        // Another sign-in's sites are never opened again, so removing them is only tidying up.
        for id in await allDataStoreIdentifiers where id != library { try? await remove(forIdentifier: id) }
        return sites
    }
}
