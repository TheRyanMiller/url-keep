import Network
import WebKit
import XCTest
import UniformTypeIdentifiers

/// A site on this machine: each path answers with a status, headers and a body.
private final class Site {
    typealias Answer = (status: Int, headers: [String: String], body: String)
    private let listener: NWListener

    init(_ pages: [String: Answer]) async throws {
        listener = try NWListener(using: .tcp)
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
                let request = String(decoding: data ?? Data(), as: UTF8.self).split(separator: " ")
                let answer = pages[request.count > 1 ? String(request[1]) : ""] ?? (404, [:], "missing")
                let head = (["HTTP/1.1 \(answer.status) -", "Content-Length: \(answer.body.utf8.count)",
                             "Connection: close"] + answer.headers.map { "\($0): \($1)" }).joined(separator: "\r\n")
                connection.send(content: Data((head + "\r\n\r\n" + answer.body).utf8),
                                completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        listener.start(queue: .global())
        // The port reads 0 until the listener is ready.
        for _ in 0..<100 where (listener.port?.rawValue ?? 0) == 0 { try await Task.sleep(for: .milliseconds(20)) }
    }

    func url(_ path: String) -> URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)\(path)")! }
    deinit { listener.cancel() }
}

/// Drive upload, outbox and retry cases from the page the browser would have read.
/// The publisher tests below exercise WebKit, including a real opening and delayed full article.
@MainActor
private final class FixturePage: BackgroundPage {
    enum Story { case missing, free, preview, subscriber }
    let story: (URL) async -> Story
    private var address: URL?
    private(set) var first: PageCapture.Showing?
    private(set) var taken: PageCapture.Showing?
    private(set) var unreadable = false
    private var hasRest = false

    init(_ story: @escaping (URL) async -> Story) { self.story = story }

    func open(_ url: URL) { address = url }
    func stopLoading() {}

    func page(at url: URL, within seconds: TimeInterval) async -> SharedPage? {
        XCTAssertEqual(address, url)
        let content = await story(url)
        if content == .missing { unreadable = true; return nil }
        let paid = content != .free
        first = .init(paid: paid, words: 234, part: paid ? 0 : nil)
        hasRest = content == .subscriber
        return SharedPage(url, html: paid ? Publishers.opening : "<p>Text of the story.</p>")
    }

    func fuller(at url: URL, within seconds: TimeInterval, than earlier: PageCapture.Showing) async -> SharedPage? {
        XCTAssertEqual(address, url)
        let full = PageCapture.Showing(paid: true, words: 1400, part: 1400)
        guard hasRest, taken == nil, seconds > 0, full.fuller(than: earlier) else { return nil }
        taken = full
        return SharedPage(url, html: Publishers.full)
    }
}

class ShareTestCase: XCTestCase {
    let session = Session(
        origin: URL(string: "https://keep.example")!,
        instance: Instance(capabilities: .init(narration: false, public_sharing: false, x_threads: false),
                           id: String(repeating: "a", count: 32), epoch: String(repeating: "e", count: 32),
                           protocol: 1, setup_required: false, limits: .init(capture_bytes: 5_242_880)),
        libraryID: UUID(), token: "fixture", user: .init(id: "u", email: "reader@example.com"))

    func response(_ outcome: String = "queued", base: String? = nil) -> String {
        let article = base.map { #"{"id":"\#($0)","status":"complete","preview":false}"# } ?? "null"
        return #"{"item":{"bookmark":{"id":"b"},"article":\#(article)},"outcome":"\#(outcome)"}"#
    }

    func sent(_ request: URLRequest?) -> String { String(decoding: request?.httpBody ?? Data(), as: UTF8.self) }
}

/// Integration checks that open WebKit pages or work with the browser's website data.
final class WebKitTests: ShareTestCase {
    @MainActor
    func testAnAddressIsOpenedHereAndItsPageSentUnderThatAddress() async throws {
        let html = ["Content-Type": "text/html; charset=utf-8"]
        let story = "<html><head><title>Loaded story</title></head><body><article>Story</article></body></html>"
        let site = try await Site([
            "/story": (200, html, story),
            "/story?ref=mail": (200, html, """
                <html><head><title>Loaded story</title></head><body><article><h1>Loaded story</h1><p id="late"></p>
                <input value="secret-draft"></article><script>
                history.replaceState(null, '', '/story')
                setTimeout(() => {
                  document.getElementById("late").textContent = "Text the page fetched after it arrived. ".repeat(40)
                }, 600)
                </script></body></html>
                """),
            "/written": (200, html, "<html><body><script>location.replace('/story')</script></body></html>"),
            "/item?id=1": (302, ["Location": "/item?id=2"], ""),
            "/item?id=2": (200, html, story),
            "/wall": (403, html, "<html><head><title>Check</title></head><body><p>Are you a person?</p></body></html>"),
            "/paper.pdf": (200, ["Content-Type": "application/pdf"], "%PDF-1.4\n" + String(repeating: "% filler\n", count: 300)),
        ])
        let capture = PageCapture(sites: .nonPersistent())
        // Start WebKit on the blank page before timing the publisher navigation.
        // A cold simulator can take minutes to launch the web content process.
        _ = try await capture.web.evaluateJavaScript("document.readyState")
        // A site may drop its campaign tags while the article loads. Keep the original address.
        let original = site.url("/story?ref=mail")
        capture.open(original)
        let loaded = await capture.page(at: original, within: 40)
        let page = try XCTUnwrap(loaded)
        XCTAssertEqual(page.url, original)
        XCTAssertTrue(page.html?.contains("Text the page fetched after it arrived.") == true)
        XCTAssertFalse(page.html?.contains("secret-draft") == true)

        // Both script and HTTP redirects can lead to a different article.
        for (start, end) in [("/written", "/story"), ("/item?id=1", "/item?id=2")] {
            capture.open(site.url(start))
            let loaded = await capture.page(at: site.url(start), within: 40)
            XCTAssertNil(loaded, start)
            XCTAssertFalse(capture.refused)
            let shown = await capture.capture()
            XCTAssertEqual(shown?.url, site.url(end), start)
            XCTAssertEqual(shown?.title, "Loaded story")
        }
        // A site that answers with an error is not read, until the person has seen to it.
        capture.open(site.url("/wall"))
        let unread = await capture.page(at: site.url("/wall"), within: 40)
        XCTAssertNil(unread)
        XCTAssertTrue(capture.refused)
        // Automatic capture stops at the 403 headers. The person can only read the document
        // after WebKit has committed it and rendered the challenge.
        for _ in 0..<400 where capture.web.isLoading {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertFalse(capture.web.isLoading)
        let shown = await capture.capture()
        XCTAssertEqual(shown?.title, "Check")
        // A file stays a link, and so does an address nothing answers at.
        for address in [site.url("/paper.pdf"), URL(string: "http://127.0.0.1:9/")!] {
            capture.open(address)
            let nothing = await capture.page(at: address, within: 40)
            XCTAssertNil(nothing, address.path)
            XCTAssertFalse(capture.refused)
        }
    }
}

final class ShareTests: ShareTestCase {
    let url = URL(string: "https://example.com/story")!

    @MainActor
    func testAPageServedFromAnotherAddressIsNotTheOneShared() {
        func same(_ shared: String, _ served: String) -> Bool {
            PageCapture.same(URL(string: shared)!, servedFrom: URL(string: served)!)
        }
        XCTAssertTrue(same("https://example.com/story", "https://example.com/story"))
        XCTAssertTrue(same("http://EXAMPLE.com/story", "https://www.example.com/story/"))
        XCTAssertTrue(same("https://example.com/story#part", "https://example.com/story"))
        // What the site adds does not change which page it is.
        XCTAssertTrue(same("https://example.com/article?id=123", "https://example.com/article?gi=abc&id=123"))
        // What was asked for, changed or gone, does.
        XCTAssertFalse(same("https://example.com/article?id=123", "https://example.com/article?id=456"))
        XCTAssertFalse(same("https://example.com/index.php?topic=5", "https://example.com/index.php?action=login"))
        XCTAssertFalse(same("https://example.com/article?id=123", "https://example.com/article"))
        // Sent off to sign in, or led on from a short link.
        XCTAssertFalse(same("https://example.com/story", "https://example.com/login?next=/story"))
        XCTAssertFalse(same("https://example.com/story", "https://accounts.example.com/story"))
        XCTAssertFalse(same("https://short.example/abc", "https://example.com/story"))

        // In the reader only the app’s share tag may disappear.
        let story = URL(string: "https://www.nytimes.com/2026/12/14/news/story.html?smid=nytcore-ios-share")!
        XCTAssertTrue(PageCapture.readerMatches(story, URL(string: "https://www.nytimes.com/2026/12/14/news/story.html")!))
        for other in ["http://www.nytimes.com/2026/12/14/news/story.html", "https://www.nytimes.com/2026/12/14/news/story.html?id=1",
                      "https://www.nytimes.com:7777/2026/12/14/news/story.html", "https://accounts.nytimes.com/login"] {
            XCTAssertFalse(PageCapture.readerMatches(story, URL(string: other)!))
        }
    }
}

extension WebKitTests {
    @MainActor
    func testWebsiteSignInsBelongToOneSignInAndCanBeForgotten() async throws {
        let name = "share-tests-\(UUID().uuidString)"
        let settings = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { settings.removePersistentDomain(forName: name) }
        // Each share opens a fresh web view. Let the publisher check its own cookie
        // and sign the visitor in, just as it does on the first visit in the sheet.
        let paper = try await Site(["/story": (200, ["Content-Type": "text/html", "Cache-Control": "no-store"], """
            <html><body><script>
            const returning = document.cookie.split("; ").includes("subscriber=1")
            document.cookie = "subscriber=1; Path=/; Max-Age=3600"
            document.title = returning ? "Welcome back" : "Welcome"
            </script></body></html>
            """)])
        func signedIn(_ library: UUID) async throws -> Bool {
            let sites = await WKWebsiteDataStore.sites(for: library, settings: settings)
            XCTAssertEqual(sites.identifier, library)
            let page = PageCapture(sites: sites)
            page.open(paper.url("/story"))
            for _ in 0..<400 {
                if page.web.title == "Welcome back" { return true }
                if page.web.title == "Welcome" { return false }
                try await Task.sleep(for: .milliseconds(50))
            }
            XCTFail("The publisher did not finish checking the subscription")
            return false
        }
        let first = UUID(), second = UUID()
        var known = try await signedIn(first)
        XCTAssertFalse(known)
        known = try await signedIn(first)
        XCTAssertTrue(known, "a sign-in lasts from one share to the next")
        // Another sign-in to URL Keep starts clean. The first one's sites are removed as well, once
        // nothing in the process still holds them, which a test that just used them cannot promise.
        known = try await signedIn(second)
        XCTAssertFalse(known)
        // Asked in Settings to forget: the next share starts clean, once.
        settings.set(true, forKey: KeepAppearance.forgetSites)
        known = try await signedIn(second)
        XCTAssertFalse(known)
        XCTAssertFalse(settings.bool(forKey: KeepAppearance.forgetSites))
        known = try await signedIn(second)
        XCTAssertTrue(known)
    }

    @MainActor
    func testSafariSendsRenderedSubscriberTextWithoutFormValues() async throws {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let article = URL(string: "https://news.example/private-page")!
        web.loadHTMLString("<html><head><title>Loaded story</title></head><body><article><h1>Loaded story</h1><p id='reader'></p><input value='secret-draft'></article></body></html>",baseURL:article)
        for _ in 0..<100 {
            if try await web.evaluateJavaScript("document.title") as? String == "Loaded story" { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "Capture", withExtension: "js"))
        let js = try String(contentsOf: file, encoding: .utf8)
        let result = try await web.evaluateJavaScript(js + """
        document.getElementById('reader').textContent='Subscriber-only text loaded after sign in. '.repeat(60);
        var captured = null;
        ExtensionPreprocessingJS.run({completionFunction: value=>{captured=value}});
        captured
        """)
        let item = NSExtensionItem()
        let plist: NSDictionary = [NSExtensionJavaScriptPreprocessingResultsKey: try XCTUnwrap(result)]
        item.attachments = [NSItemProvider(object: article as NSURL),
            NSItemProvider(item:plist,typeIdentifier:UTType.propertyList.identifier)]
        let page = try await ShareInput.read([item])
        XCTAssertEqual(page.url, article)
        XCTAssertEqual(page.title, "Loaded story")
        XCTAssertTrue(page.html?.contains("Subscriber-only text") == true)
        XCTAssertFalse(page.html?.contains("secret-draft") == true)
    }
}

extension ShareTests {
    func testURLAndText() async throws {
        let item = NSExtensionItem()
        item.attachments = [NSItemProvider(object: url as NSURL)]
        let page = try await ShareInput.read([item])
        XCTAssertEqual(page.url, url)
        XCTAssertNil(page.html)
        item.attachments = [NSItemProvider(object: "Look at https://example.com/story" as NSString)]
        let fromProvider = try await ShareInput.read([item])
        XCTAssertEqual(fromProvider.url, url)
        XCTAssertEqual(ShareInput.fromText("Read this (https://example.com/story).")?.url, url)
        XCTAssertNil(ShareInput.fromText("just some private text"))
        XCTAssertNil(SharedPage(URL(filePath: "/tmp/file")))
        XCTAssertNil(SharedPage(URL(string: "https://user:pass@example.com")!))
        XCTAssertNil(SharedPage(url, html: String(repeating: "é", count: SharedPage.maxBytes / 2 + 1))?.html)
    }

    private var preview: String {
        #"{"item":{"bookmark":{"id":"b"},"article":{"id":"previous","status":"complete","word_count":250,"preview":true}},"outcome":"preserved"}"#
    }

    // One share through the sheet, against a server that gives these answers in turn. `before` runs
    // as each request reaches the server, before it answers.
    @MainActor
    private func share(_ page: SharedPage, _ answers: [String], outbox: Outbox, save: ShareSave? = nil,
                       story: FixturePage.Story = .free, waitForRequest: Bool = false,
                       before: @escaping (Int) async throws -> Void = { _ in })
        async -> (save: ShareSave, requests: [URLRequest], kept: [Int], closed: Bool) {
        var requests = [URLRequest](), kept = [Int](), closed = false
        // For a refusal before the sheet lands, let the link reach the mock before presentation.
        let requested = waitForRequest ? expectation(description: "Link reaches the server") : nil
        let client = KeepClient(origin: session.origin) { request in
            // What the phone holds by the time each request leaves.
            kept.append(await outbox.items(for: self.session).count)
            guard requests.count < answers.count else { XCTFail("extra request"); throw KeepError.server }
            let body = answers[requests.count]
            requests.append(request)
            try await before(requests.count - 1)
            if requests.count == 1 { requested?.fulfill() }
            let status = ["expired": 401, "refused": 400, "error": 500][body] ?? 200
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        let save = save ?? ShareSave()
        if let requested { save.appeared = { await self.fulfillment(of: [requested], timeout: 10) } }
        save.browser = { _ in FixturePage { _ in story } }
        let onClose = save.close
        save.close = { saved in
            closed = true
            onClose(saved)
        }
        await save.send(page, session: session, outbox: outbox, client: client, sites: .nonPersistent())
        return (save, requests, kept, closed)
    }

    @MainActor
    func testAShareIsKeptFirstThenClosesAndItsPageFollows() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(url)!

        // The sheet closes once the link is answered. The page goes against the copy the bookmark
        // had then, never one found later, and the share leaves the phone once it has arrived.
        let run = await share(shared, [response("preserved", base: "previous"), response("captured")], outbox: outbox)
        XCTAssertTrue(run.closed)
        XCTAssertEqual(run.save.stage, .saved)
        XCTAssertTrue(run.save.placed)
        XCTAssertEqual(run.kept, [1, 1], "on the phone before anything is sent")
        XCTAssertEqual(run.requests.map { "\($0.httpMethod!) \($0.url!.path)" },
                       ["POST /api/bookmarks", "PUT /api/bookmarks/b/capture"])
        XCTAssertEqual(run.requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"), "previous")
        let json = try XCTUnwrap(run.requests.first?.httpBody)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: json),
                       ["url": url.absoluteString, "saved_via": "ios_share"])
        XCTAssertTrue(run.requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer fixture" })
        XCTAssertEqual(run.requests.last?.value(forHTTPHeaderField: "Content-Type"), "text/html; charset=utf-8")
        XCTAssertTrue(sent(run.requests.last).contains("Text of the story."))
        let left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
        XCTAssertTrue(outbox.upgrades(for: session).all().isEmpty)
    }

    @MainActor
    func testTheSheetOnlyAsksForReviewOfPagesTheReaderSaw() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let upgrades = outbox.upgrades(for: session)
        let nowhere = SharedPage(URL(string: "http://127.0.0.1:9/story")!)!
        func left() async -> [QueuedSave] { await outbox.items(for: session) }
        // The sheet closes even if a previously saved preview never loads.
        let missing = await share(nowhere, [preview], outbox: outbox, story: .missing)
        XCTAssertTrue(missing.closed)
        XCTAssertEqual(missing.save.stage, .saved)
        XCTAssertEqual(missing.requests.count, 1)
        var waiting = await left()
        XCTAssertTrue(waiting.isEmpty)
        // The app is asked to finish the article, whichever of its anchors is shared next.
        XCTAssertEqual(upgrades.all().map(\.bookmark), ["b"])
        XCTAssertNil(upgrades.all().first?.words)
        XCTAssertNil(upgrades.all().first?.claimed)
        XCTAssertNotNil(upgrades.get(URL(string: "http://127.0.0.1:9/story#later")!))
        XCTAssertNil(upgrades.get(URL(string: "http://127.0.0.1:9/story?id=2")!), "a query can select another article")
        upgrades.clear()
        // Only a link that could not be saved keeps the sheet, to say so. Nothing waits to send.
        var run = await share(nowhere, ["expired"], outbox: outbox, story: .missing, waitForRequest: true)
        XCTAssertFalse(run.closed)
        XCTAssertFalse(run.save.kept)
        XCTAssertFalse(run.save.placed)
        XCTAssertEqual(run.save.stage, .failed(KeepError.signIn.localizedDescription))
        waiting = await left()
        XCTAssertTrue(waiting.isEmpty)
        XCTAssertTrue(upgrades.all().isEmpty)

        // The article is saved whole already, and the page the sheet opened shows much less of it.
        // The saved copy stands, and nothing is held for a person who never saw that page.
        let shared = SharedPage(url)!
        let shorter = #"{"item":{"bookmark":{"id":"b"},"article":{"id":"full","status":"complete","preview":false}},"outcome":"review","review":{"text":"teaser","saved_chars":9000,"approval":"proof"}}"#
        run = await share(shared, [response("preserved", base: "full"), shorter], outbox: outbox)
        XCTAssertTrue(run.closed)
        XCTAssertEqual(run.requests.map(\.httpMethod), ["POST", "PUT"])
        waiting = await left()
        XCTAssertTrue(waiting.isEmpty)
        XCTAssertTrue(upgrades.all().isEmpty)
        // The page a person had on screen in Safari is theirs to decide about, as before.
        run = await share(SharedPage(shared.url, html: "<p>What Safari showed.</p>")!,
                          [response("preserved", base: "full"), shorter], outbox: outbox)
        XCTAssertTrue(run.closed)
        waiting = await left()
        XCTAssertEqual(waiting.map(\.held), [.conflict])
        waiting.forEach(outbox.discard)
    }

    @MainActor
    func testTheAppLeavesAShareTheSheetIsStillSending() async throws {
        let shared = SharedPage(url)!
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        // The person opens URL Keep while the sheet is still at work, and the sheet's upload then fails.
        // The app sends nothing of it, and the page stays on the phone for the next try.
        var sentByApp = [Int]()
        let app = KeepClient(origin: session.origin) { _ in
            XCTFail("the app sent a share the sheet was sending")
            throw KeepError.server
        }
        let upgrades = outbox.upgrades(for: session)
        func claims() async -> [Date] {
            await outbox.items(for: session).compactMap(\.claimed) + upgrades.all().compactMap(\.claimed)
        }
        let run = await share(shared, [response(), "error"], outbox: outbox) { request in
            sentByApp.append(await outbox.deliver(as: self.session, client: app))
            guard request == 1 else { return }
            // Both the page and its upgrade must stay claimed during a slow upload.
            let initial = await claims()
            XCTAssertEqual(initial.count, 2)
            XCTAssertTrue(initial.allSatisfy { $0 <= .now + Outbox.sheetClaim })
            let limit = Date.now + Outbox.sheetClaim
            while Date.now < limit {
                try await Task.sleep(for: .milliseconds(100))
                let renewed = await claims()
                if renewed.count == 2 && zip(initial, renewed).allSatisfy({ $0 < $1 }) { return }
            }
            XCTFail("The sheet did not renew both claims")
        }
        XCTAssertTrue(run.closed)
        XCTAssertEqual(sentByApp, [0, 0])
        var left = await outbox.items(for: session)
        XCTAssertEqual(left.count, 1)
        XCTAssertEqual(left.first?.bookmark, "b")
        XCTAssertNil(left.first?.base)
        XCTAssertNil(left.first?.held)
        XCTAssertNil(left.first?.claimed)
        XCTAssertTrue(left.first?.html?.contains("Text of the story.") == true)

        // A sheet iOS stopped never gives its claim back. Once that has run out, the app sends the page.
        try outbox.add(SharedPage(url, html: "<p>stopped</p>")!, for: session, claimed: true)
        left = await outbox.items(for: session)
        let stopped = try XCTUnwrap(left.last)
        XCTAssertNotNil(stopped.claimed)
        outbox.discard(try XCTUnwrap(left.first))
        let later = KeepClient(origin: session.origin) { request in
            let body = request.httpMethod == "POST" ? self.response() : self.response("captured")
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        var sent = await outbox.deliver(as: session, client: later)
        XCTAssertEqual(sent, 0)
        var expired = stopped
        expired.claimed = .now - 1
        outbox.update(expired)
        sent = await outbox.deliver(as: session, client: later)
        XCTAssertEqual(sent, 1)
        left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
    }

    @MainActor
    func testARefusalAfterTheSheetClosedWaitsInTheApp() async throws {
        let shared = SharedPage(url)!
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        // A refusal while the sheet is up is said there, and nothing waits.
        let early = ShareSave()
        var run = await share(shared, ["refused"], outbox: outbox, save: early, waitForRequest: true) { _ in
            XCTAssertFalse(early.placed)
        }
        XCTAssertFalse(run.closed)
        XCTAssertFalse(run.save.placed, "a rejection must never trigger the success feedback")
        XCTAssertEqual(run.save.stage, .failed(KeepError.rejectedLink.localizedDescription))
        var left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
        // The same refusal after the sheet has said Saved and closed waits in the app, with the page.
        let late = ShareSave()
        let closed = expectation(description: "Sheet closed before refusal")
        late.close = { _ in closed.fulfill() }
        run = await share(shared, ["refused"], outbox: outbox, save: late) { _ in
            await self.fulfillment(of: [closed], timeout: 10)
        }
        XCTAssertTrue(run.closed)
        XCTAssertEqual(run.save.stage, .saved)
        left = await outbox.items(for: session)
        XCTAssertEqual(left.count, 1)
        XCTAssertEqual(left.first?.held, .rejected)
        XCTAssertNil(left.first?.claimed)
        XCTAssertTrue(left.first?.html?.contains("Text of the story.") == true)
    }

    @MainActor
    func testARefusalDuringThePauseAfterLandingKeepsTheSave() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let page = SharedPage(url, html: "<p>Full article</p>")!
        let save = ShareSave()
        let run = await share(page, ["refused"], outbox: outbox, save: save) { _ in
            for _ in 0..<100 where !save.placed { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertTrue(save.placed)
        }
        XCTAssertTrue(run.closed)
        XCTAssertTrue(run.save.kept)
        XCTAssertEqual(run.save.stage, .saved)
        let left = await outbox.items(for: session)
        XCTAssertEqual(left.count, 1)
        XCTAssertEqual(left.first?.held, .rejected)
        XCTAssertEqual(left.first?.html, page.html)
    }

    @MainActor
    func testThePageIsKeptWithoutWaitingForTheServer() async throws {
        let shared = SharedPage(url)!
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        // The server takes its time with the link, and iOS stops the sheet before it answers.
        let sending = Task { await share(shared, [response()], outbox: outbox) { _ in try await Task.sleep(for: .seconds(60)) } }
        var early: QueuedSave?
        for _ in 0..<100 {
            early = await outbox.items(for: session).first
            if early?.html != nil { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertTrue(early?.html?.contains("Text of the story.") == true, "the page is on the phone before the server answers")
        XCTAssertNil(early?.bookmark)
        sending.cancel()
        let run = await sending.value
        XCTAssertTrue(run.closed)
        // What the sheet had is left for the app, which sends link and page together.
        var left = await outbox.items(for: session)
        XCTAssertEqual(left.count, 1)
        XCTAssertNil(left.first?.claimed)
        XCTAssertTrue(left.first?.html?.contains("Text of the story.") == true)
        var later = [URLRequest]()
        let sent = await outbox.deliver(as: session, client: KeepClient(origin: session.origin) { request in
            later.append(request)
            let body = request.httpMethod == "POST" ? self.response() : self.response("captured")
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        })
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(later.map(\.httpMethod), ["POST", "PUT"])
        left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
    }

    func testALinkAlreadyOnTheServerIsNotSentAgain() async throws {
        var item = QueuedSave(id: UUID(), owner: "o", url: url, title: nil, html: nil, queued: .now, epoch: session.instance.epoch, bookmark: "b")
        let client = KeepClient(origin: URL(string: "https://keep.example")!) { _ in
            XCTFail("Unexpected request")
            throw KeepError.server
        }
        let result = try await client.retry(&item, token: "fixture")
        XCTAssertEqual(result, .queued)
    }

    func testServerAndSharedProtocol() async throws {
        XCTAssertThrowsError(try KeepClient.server("http://keep.example"))
        XCTAssertThrowsError(try KeepClient.server("https://keep.example/path"))
        XCTAssertThrowsError(try KeepClient.server("https://user:pass@keep.example"))
        let origin = try KeepClient.server("https://keep.example/")
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "protocol", withExtension: "json"))
        let fixtures = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        let client = KeepClient(origin: origin) { request in
            XCTAssertEqual(request.url?.host, "keep.example")
            let path = request.url!.path
            let key = ["/api/instance":"instance", "/api/auth/login":"login", "/api/bookmarks":"saved", "/api/bookmarks/00000000-0000-4000-8000-000000000003/capture":"captured"][path]
            let value = try XCTUnwrap(fixtures[try XCTUnwrap(key)])
            return (try JSONSerialization.data(withJSONObject: value), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let instance = try await client.discover()
        XCTAssertEqual(instance.limits.capture_bytes, 5242880)
        let session = try await client.login(email: "reader@example.com", password: "fixture", instance: instance)
        XCTAssertEqual(session.origin, origin)
        let result = try await client.save(SharedPage(url)!, token: session.token)
        XCTAssertEqual(result, .queued)
        let page = try await client.save(SharedPage(url, html: "page")!, token: session.token)
        XCTAssertEqual(page, .captured(minutes: 1, preview: false))
    }
}

/// Stand-ins for the ways a site can keep a reader signed in and send them a paid article. Nothing
/// in the app names a site, so these are all it is ever tested against:
///   /cookie  the session is a cookie, and the article fills in after the site checks the reader
///   /token   the session is a token in local storage, sent as a header, with no cookie at all
///   /served  the session is a cookie, and the site sends the whole article in the page itself
///   /sso     the sign-in is on another host, which sends the reader back
private final class Publishers {
    static let full = (1...40).map { "<p>Paragraph \($0) of the full story, which only a subscriber is sent. "
        + String(repeating: "More reporting follows here. ", count: 6) + "</p>" }.joined()
    static let opening = (1...6).map { "<p>Opening paragraph \($0). "
        + String(repeating: "Lines anyone may read. ", count: 9) + "</p>" }.joined()
    private let listener: NWListener

    // Each page marks its paid part the way sites do for search engines. The part is absent until
    // the reader is known.
    private static func story(_ body: String, script: String = "") -> String {
        """
        <html><head><title>A subscriber story</title><script type="application/ld+json">
        {"@type":"NewsArticle","isAccessibleForFree":"False","hasPart":{"@type":"WebPageElement","isAccessibleForFree":false,"cssSelector":".paid"}}
        </script></head><body><article><h1>A subscriber story</h1><div id="text">\(body)</div></article>
        <script>\(script)</script></body></html>
        """
    }

    init(checking: Double = 2.5) async throws {
        listener = try NWListener(using: .tcp)
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
                let request = String(decoding: data ?? Data(), as: UTF8.self)
                let path = request.split(separator: " ").dropFirst().first.map(String.init) ?? ""
                let port = request.firstMatch(of: #/Host: [^:\r\n]+:(\d+)/#).map { String($0.1) } ?? ""
                func has(_ value: String) -> Bool { request.contains(value) }
                // The site learns who is reading, then sends the rest.
                func fill(_ kind: String, headers: String = "{}") -> String {
                    """
                    setTimeout(async () => {
                        const headers = \(headers);
                        const text = document.getElementById("text");
                        if ((await (await fetch("/\(kind)/access", { headers })).json()).granted) {
                            text.innerHTML = await (await fetch("/\(kind)/rest", { headers })).text();
                        }
                        text.dataset.checked = "yes";
                    }, \(Int(checking * 1000)));
                    """
                }
                var status = 200, headers = ["Content-Type": "text/html; charset=utf-8"], body = ""
                let signedIn = "<html><body><p>Signed in.</p></body></html>"
                let rest = "<div class=\"paid\">\(Self.full)</div>"
                switch path {
                case "/cookie/login":
                    headers["Set-Cookie"] = "c_session=subscriber; Path=/cookie; HttpOnly; SameSite=Lax; Max-Age=31536000"
                    body = signedIn
                case "/cookie/story": body = Self.story(Self.opening, script: fill("cookie"))
                case "/cookie/access": body = "{\"granted\": \(has("c_session=subscriber"))}"
                case "/cookie/rest": if has("c_session=subscriber") { body = rest } else { status = 403 }
                case "/token/login":
                    body = "<html><body><p>Signed in.</p><script>localStorage.setItem('reader_token', 'subscriber-token')</script></body></html>"
                case "/token/story":
                    body = Self.story(Self.opening, script: fill("token",
                        headers: "{ Authorization: 'Bearer ' + (localStorage.getItem('reader_token') || '') }"))
                case "/token/access": body = "{\"granted\": \(has("Bearer subscriber-token"))}"
                case "/token/rest": if has("Bearer subscriber-token") { body = rest } else { status = 403 }
                case "/served/login":
                    headers["Set-Cookie"] = "s_session=subscriber; Path=/served; HttpOnly; Max-Age=31536000"
                    body = signedIn
                case "/served/story": body = Self.story(has("s_session=subscriber") ? rest : Self.opening)
                case "/sso/login":
                    status = 302
                    headers["Set-Cookie"] = "identity=reader; Path=/; HttpOnly; Max-Age=31536000"
                    headers["Location"] = "http://127.0.0.1:\(port)/sso/return"
                case "/sso/return":
                    headers["Set-Cookie"] = "o_session=subscriber; Path=/sso; HttpOnly; Max-Age=31536000"
                    body = signedIn
                default: status = 404
                }
                let head = (["HTTP/1.1 \(status) -", "Content-Length: \(body.utf8.count)", "Connection: close"]
                    + headers.map { "\($0): \($1)" }).joined(separator: "\r\n")
                connection.send(content: Data((head + "\r\n\r\n" + body).utf8),
                                completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        listener.start(queue: .global())
        for _ in 0..<100 where (listener.port?.rawValue ?? 0) == 0 { try await Task.sleep(for: .milliseconds(20)) }
    }

    func url(_ path: String, host: String = "127.0.0.1") -> URL {
        URL(string: "http://\(host):\(listener.port!.rawValue)\(path)")!
    }
    func login(_ kind: String) -> URL { url("/\(kind)/login", host: kind == "sso" ? "localhost" : "127.0.0.1") }
    func story(_ kind: String) -> URL { url("/\(kind)/story") }
    deinit { listener.cancel() }
}

extension WebKitTests {
    // The site knows this reader, as it does once they have signed in to it.
    @MainActor
    private func signInWithCookie(in sites: WKWebsiteDataStore) async {
        await sites.httpCookieStore.setCookie(HTTPCookie(properties: [
            .name: "c_session", .value: "subscriber", .domain: "127.0.0.1", .path: "/cookie",
            .expires: Date.now.addingTimeInterval(3600)])!)
    }

    private func whole(_ page: SharedPage?) -> Bool { page?.html?.contains("Paragraph 40 of the full story") == true }

    // The reader signs in on a page in this store, as they would in the app's reader or the sheet.
    @MainActor
    private func signIn(at url: URL, in sites: WKWebsiteDataStore, giving signIns: SiteSignIns) async {
        await signIns.adopt(into: sites, watching: true)
        let browser = PageCapture(sites: sites)
        browser.open(url)
        for _ in 0..<300 {
            try? await Task.sleep(for: .milliseconds(100))
            if await browser.capture()?.html?.contains("Signed in.") == true {
                await signIns.publish(from: browser)
                return
            }
        }
        XCTFail("The publisher did not finish signing in at \(url.path)")
    }

    @MainActor
    func testReaderSignInUnlocksCookieAndLocalStorageStoriesInTheSheet() async throws {
        let publishers = try await Publishers(checking: 0)
        let name = "share-tests-\(UUID().uuidString)"
        let inApp = try XCTUnwrap(UserDefaults(suiteName: name + "-app"))
        let inSheet = try XCTUnwrap(UserDefaults(suiteName: name + "-sheet"))
        let app = WKWebsiteDataStore(forIdentifier: UUID()), sheet = WKWebsiteDataStore(forIdentifier: UUID())
        defer {
            inApp.removePersistentDomain(forName: name + "-app")
            inSheet.removePersistentDomain(forName: name + "-sheet")
        }
        // The Keychain group the app and the sheet share.
        var carried: Data?
        let place = SiteSignIns.Place(read: { carried }, write: { carried = $0 })
        let library = UUID()

        // Exercise one client-rendered article and one server-rendered article.
        let kinds = ["token", "served"]
        func checkStories(signedIn: Bool) async throws {
            await SiteSignIns(for: library, place: place, seen: inSheet).adopt(into: sheet)
            let capture = PageCapture(sites: sheet)
            for kind in kinds {
                let url = publishers.story(kind)
                capture.open(url)
                var checked = false
                for _ in 0..<600 {
                    try await Task.sleep(for: .milliseconds(50))
                    guard capture.web.url == url, !capture.web.isLoading else { continue }
                    if kind == "served" {
                        checked = true
                    } else {
                        let state = try? await capture.web.evaluateJavaScript("document.getElementById('text')?.dataset.checked")
                        checked = state as? String == "yes"
                    }
                    if checked { break }
                }
                guard checked else { return XCTFail("No access decision for \(kind)") }
                let loaded = await capture.page(at: url, within: 0)
                let page = try XCTUnwrap(loaded, kind)
                XCTAssertEqual(whole(page), signedIn, kind)
                if !signedIn {
                    XCTAssertTrue(page.html?.contains("Opening paragraph 6.") == true, kind)
                    let first = try XCTUnwrap(capture.first, kind)
                    XCTAssertTrue(first.paid, kind)
                    XCTAssertEqual(first.part, 0, kind)
                    XCTAssertGreaterThan(first.words, 200, kind)
                }
            }
        }

        try await checkStories(signedIn: false)
        // The reader signs in to each site once, in the app's reader.
        for kind in kinds {
            await signIn(at: publishers.login(kind), in: app, giving: SiteSignIns(for: library, place: place, seen: inApp))
        }
        XCTAssertNotNil(carried)
        try await checkStories(signedIn: true)
        for store in [app, sheet] { try? await WKWebsiteDataStore.remove(forIdentifier: store.identifier!) }
    }

    @MainActor
    func testEachSideTakesUpOnlyWhatTheOtherAdded() async throws {
        let publishers = try await Publishers()
        let name = "share-tests-\(UUID().uuidString)"
        let inApp = try XCTUnwrap(UserDefaults(suiteName: name + "-app"))
        let inSheet = try XCTUnwrap(UserDefaults(suiteName: name + "-sheet"))
        defer {
            inApp.removePersistentDomain(forName: name + "-app")
            inSheet.removePersistentDomain(forName: name + "-sheet")
        }
        var carried: Data?
        let place = SiteSignIns.Place(read: { carried }, write: { carried = $0 })
        let library = UUID()
        let app = WKWebsiteDataStore.nonPersistent(), sheet = WKWebsiteDataStore.nonPersistent()
        func value(_ name: String, in sites: WKWebsiteDataStore) async -> String? {
            await sites.httpCookieStore.allCookies().first { $0.name == name }?.value
        }
        func inTheSheet() -> SiteSignIns { SiteSignIns(for: library, place: place, seen: inSheet) }
        func inTheApp() -> SiteSignIns { SiteSignIns(for: library, place: place, seen: inApp) }

        await signIn(at: publishers.login("cookie"), in: app, giving: inTheApp())
        await inTheSheet().adopt(into: sheet)
        var session = await value("c_session", in: sheet)
        XCTAssertEqual(session, "subscriber")
        let made = await sheet.httpCookieStore.allCookies().first { $0.name == "c_session" }
        XCTAssertEqual(made?.isHTTPOnly, true)
        XCTAssertEqual(made?.path, "/cookie")

        // The site renews the session in the sheet. Taking up again never puts the old one back.
        await sheet.httpCookieStore.setCookie(HTTPCookie(properties: [
            .name: "c_session", .value: "renewed", .domain: "127.0.0.1", .path: "/cookie",
            HTTPCookiePropertyKey("HttpOnly"): "TRUE", .expires: Date.now.addingTimeInterval(3600)])!)
        await inTheSheet().adopt(into: sheet)
        session = await value("c_session", in: sheet)
        XCTAssertEqual(session, "renewed")

        // A sign-in made in the sheet reaches the app, with what the site it was made on now holds.
        // A site the sheet did not have open then keeps its cookies to itself.
        await sheet.httpCookieStore.setCookie(HTTPCookie(properties: [
            .name: "elsewhere", .value: "1", .domain: "example.org", .path: "/",
            .expires: Date.now.addingTimeInterval(3600)])!)
        await signIn(at: publishers.login("served"), in: sheet, giving: inTheSheet())
        await inTheApp().adopt(into: app)
        session = await value("s_session", in: app)
        XCTAssertEqual(session, "subscriber")
        session = await value("c_session", in: app)
        XCTAssertEqual(session, "renewed")
        session = await value("elsewhere", in: app)
        XCTAssertNil(session)

        // Another sign-in to URL Keep is given nothing.
        let other = WKWebsiteDataStore.nonPersistent()
        await SiteSignIns(for: UUID(), place: place, seen: inSheet).adopt(into: other)
        let none = await other.httpCookieStore.allCookies()
        XCTAssertTrue(none.isEmpty)

        // Forgotten in Settings: nothing is left to take up, and a later sign-in still counts as new.
        inTheApp().forget()
        let fresh = WKWebsiteDataStore.nonPersistent()
        let unseen = try XCTUnwrap(UserDefaults(suiteName: name + "-fresh"))
        defer { unseen.removePersistentDomain(forName: name + "-fresh") }
        await SiteSignIns(for: library, place: place, seen: unseen).adopt(into: fresh)
        let forgotten = await fresh.httpCookieStore.allCookies()
        XCTAssertTrue(forgotten.isEmpty)
        await signIn(at: publishers.login("sso"), in: app, giving: inTheApp())
        await inTheSheet().adopt(into: sheet)
        session = await value("o_session", in: sheet)
        XCTAssertEqual(session, "subscriber")
        // The sign-in itself was on another host. Its cookie comes too.
        session = await value("identity", in: sheet)
        XCTAssertEqual(session, "reader")

        // Signing out of URL Keep removes what was carried.
        inTheApp().end()
        XCTAssertNil(carried)
    }

    @MainActor
    func testAPaidPageIsSavedAtOnceAndReplacedWhenTheRestArrives() async throws {
        let early = PageCapture.Showing(paid: true, words: 300, part: 0)
        XCTAssertTrue(PageCapture.Showing(paid: true, words: 340, part: 60).fuller(than: early), "the paid part appeared")
        XCTAssertTrue(PageCapture.Showing(paid: true, words: 450, part: nil).fuller(than: early), "half as long again")
        XCTAssertFalse(PageCapture.Showing(paid: true, words: 420, part: 0).fuller(than: early), "a late caption or two")

        let publishers = try await Publishers(checking: 4)
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(publishers.story("cookie"))!
        let answers = [response(), response("captured", base: "opening"), response("captured", base: "whole")]
        var requests = [URLRequest]()
        let client = KeepClient(origin: session.origin) { request in
            guard requests.count < answers.count else { XCTFail("extra request"); throw KeepError.server }
            let answer = answers[requests.count]
            requests.append(request)
            return (Data(answer.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let sites = WKWebsiteDataStore.nonPersistent()
        await signInWithCookie(in: sites)
        let save = ShareSave()
        (save.reading, save.filling) = (40, 20)
        await save.send(shared, session: session, outbox: outbox, client: client, sites: sites)
        XCTAssertEqual(save.stage, .saved)
        XCTAssertEqual(requests.map { "\($0.httpMethod!) \($0.url!.path)" },
                       ["POST /api/bookmarks", "PUT /api/bookmarks/b/capture", "PUT /api/bookmarks/b/capture"])
        guard requests.count == 3 else { return }
        XCTAssertNil(requests[1].url?.query)
        XCTAssertNil(requests[1].value(forHTTPHeaderField: "X-URL-Keep-Base"))
        XCTAssertTrue(sent(requests[1]).contains("Opening paragraph 6."))
        XCTAssertFalse(sent(requests[1]).contains("Paragraph 40 of the full story"))
        XCTAssertEqual(requests[2].url?.query, "full=1")
        XCTAssertEqual(requests[2].value(forHTTPHeaderField: "X-URL-Keep-Base"), "opening")
        XCTAssertTrue(sent(requests[2]).contains("Paragraph 40 of the full story"))
        let left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
    }
}

/// What becomes of a paid article when the first copy of its share is not the whole of it: in the
/// sheet for as long as iOS lets it run, and in the app after that.
extension ShareTests {
    @MainActor
    func testTheRestOfAnArticleIsSentWhateverBecameOfItsOpening() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(url)!
        let upgrades = outbox.upgrades(for: session)
        let whole = response("captured", base: "whole")
        func left() async -> [QueuedSave] { await outbox.items(for: session) }

        // A saved preview is replaced only by the whole article.
        var run = await share(shared, [preview, response("unchanged", base: "previous"), whole],
                              outbox: outbox, story: .subscriber)
        XCTAssertTrue(run.closed)
        XCTAssertEqual(run.save.stage, .saved)
        XCTAssertEqual(run.requests.count, 3, "unchanged")
        guard run.requests.count == 3 else { return }
        XCTAssertFalse(sent(run.requests[1]).contains("Paragraph 40 of the full story"))
        XCTAssertEqual(run.requests.last?.url?.query, "full=1")
        XCTAssertEqual(run.requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"), "previous")
        XCTAssertTrue(sent(run.requests.last).contains("Paragraph 40 of the full story"))
        var waiting = await left()
        XCTAssertTrue(waiting.isEmpty)
        XCTAssertTrue(upgrades.all().isEmpty, "nothing is left for the app")

        // The server could make nothing of the opening. The article is saved as the first copy, and
        // the opening no longer waits for the person.
        run = await share(shared, [response(), response("failed_pending"), whole],
                          outbox: outbox, story: .subscriber)
        XCTAssertEqual(run.requests.count, 3, "failed")
        XCTAssertNil(run.requests.last?.url?.query)
        XCTAssertNil(run.requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"))
        XCTAssertTrue(sent(run.requests.last).contains("Paragraph 40 of the full story"))
        waiting = await left()
        XCTAssertTrue(waiting.isEmpty)
        XCTAssertTrue(upgrades.all().isEmpty)

        // The opening was much shorter than the copy saved before. The article goes against that
        // copy, and nothing is left for a person to review.
        let shorter = #"{"item":{"bookmark":{"id":"b"},"article":{"id":"previous","status":"complete","preview":false}},"outcome":"review","review":{"text":"teaser","saved_chars":900,"approval":"proof"}}"#
        run = await share(shared, [response("preserved", base: "previous"), shorter, whole],
                          outbox: outbox, story: .subscriber)
        XCTAssertEqual(run.requests.count, 3, "review")
        XCTAssertEqual(run.requests.last?.url?.query, "full=1")
        XCTAssertEqual(run.requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"), "previous")
        waiting = await left()
        XCTAssertTrue(waiting.isEmpty)
        XCTAssertTrue(upgrades.all().isEmpty)

        // Another device saved a copy while the page loaded here. Nothing more is sent against the
        // old one, and the app is left to work from the new one.
        run = await share(shared, [response("preserved", base: "previous"), response("stale", base: "newer")],
                          outbox: outbox, story: .subscriber)
        XCTAssertEqual(run.requests.count, 2, "stale")
        waiting = await left()
        XCTAssertTrue(waiting.isEmpty, "nobody saw that page, so nobody is asked about it")
        var asked = upgrades.all()
        XCTAssertEqual(asked.map(\.bookmark), ["b"])
        XCTAssertNil(asked.first?.claimed, "the sheet has finished with it")

        // A stranger to the site is sent the opening and no more. The app is asked to look again,
        // and told what the saved copy showed.
        run = await share(shared, [response(), response("captured", base: "opening")],
                          outbox: outbox, story: .preview)
        XCTAssertEqual(run.requests.count, 2, "stranger")
        asked = upgrades.all()
        XCTAssertEqual(asked.count, 1)
        XCTAssertEqual(asked.first?.bookmark, "b")
        XCTAssertGreaterThan(asked.first?.words ?? 0, 200)
        XCTAssertEqual(asked.first?.part, 0)
        XCTAssertNil(asked.first?.claimed)
        XCTAssertNil(asked.first?.tried)

        // Videos and refused links have no article for the app to finish.
        upgrades.clear()
        let video = #"{"item":{"bookmark":{"id":"b","bucket":"videos"},"article":null},"outcome":"link_saved"}"#
        run = await share(shared, [video], outbox: outbox, story: .subscriber)
        XCTAssertTrue(upgrades.all().isEmpty)
        run = await share(shared, ["{}"], outbox: outbox, story: .subscriber, waitForRequest: true)
        XCTAssertFalse(run.save.kept)
        XCTAssertTrue(upgrades.all().isEmpty)

        // What the app is asked is not kept for ever.
        upgrades.set(PageUpgrade(url: shared.url, asked: .now - PageUpgrades.life - 60))
        XCTAssertTrue(upgrades.all().isEmpty)
    }

    @MainActor
    func testTheAppFinishesASharedArticleAsTheReaderSignedInThere() async throws {
        func story(_ kind: String) -> URL { url.appending(path: kind) }
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { for folder in [outbox.folder, root] { try? FileManager.default.removeItem(at: folder) } }
        let upgrades = outbox.upgrades(for: session)
        func id() -> String { UUID().uuidString.lowercased() }
        let (bookmark, opening, slow, cut, late, short, older, teaser) = (id(), id(), id(), id(), id(), id(), id(), id())
        let address = story("cookie")
        func saved(_ outcome: String, copy: String?) -> String {
            let article = copy.map { #"{"id":"\#($0)","status":"complete","word_count":230,"preview":false}"# } ?? "null"
            return #"{"item":{"bookmark":{"id":"\#(bookmark)"},"article":\#(article)},"outcome":"\#(outcome)"}"#
        }

        // The sheet is a stranger to the site, and iOS gives it no time to wait. The opening is saved.
        let run = await share(SharedPage(address)!, [saved("queued", copy: nil), saved("captured", copy: opening)],
                              outbox: outbox, story: .preview)
        XCTAssertEqual(run.requests.count, 2)
        XCTAssertEqual(upgrades.all().map(\.bookmark), [bookmark])
        // Another share never loaded in the sheet at all, on a slow connection. The server read
        // its link and was sent a preview.
        upgrades.set(PageUpgrade(url: story("served"), asked: .now))

        // The library as the server has it. It takes the first opening for a whole article.
        func entry(_ id: String, _ url: URL, copy: String, words: Int, preview: Bool) -> Entry {
            Entry(bookmark: .init(id: id, title: "A subscriber story", url: url, bucket: "reading",
                                  created_at: "2026-12-14T00:00:00.000Z", extraction_status: "complete", share_url: nil),
                  article: .init(id: copy, status: "complete", word_count: words, author: nil, published_date: nil,
                                 preview: preview), narration: nil)
        }
        let first = entry(bookmark, address, copy: opening, words: 230, preview: false)
        let second = entry(slow, story("served"), copy: cut, words: 200, preview: true)
        let third = entry(late, story("sso"), copy: short, words: 230, preview: false)
        // And a preview of the first site's, saved some other way before any of this.
        let fourth = entry(older, story("token"), copy: teaser, words: 200, preview: true)
        let files = LibraryFiles(session: session, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [first, second, third, fourth],
                                      capabilities: session.instance.capabilities))
        var uploads = [URLRequest]()
        let info = String(decoding: try JSONEncoder().encode(session.instance), as: UTF8.self)
        let client = KeepClient(origin: session.origin) { request in
            let path = request.url!.path
            var reply = "<p>Opening</p>"
            if request.httpMethod == "PUT" {
                uploads.append(request)
                reply = #"{"item":{"bookmark":{"id":"\#(path.split(separator: "/")[2])"},"article":{"id":"\#(id())","status":"complete","word_count":1400,"preview":false}},"outcome":"captured"}"#
            } else if path.hasSuffix("/instance") {
                reply = info
            } else if path.hasSuffix("/revision") {
                reply = #"{"revision":1}"#
            }
            return (Data(reply.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let library = Library(session, client: client, root: root, outbox: outbox)
        library.pause = 0
        // While a page is open for an article, the reader can say that article is on its way.
        var said = [Set<String>]()
        var signedIn = false
        library.browser = { library in
            said.append(library.fetching)
            return FixturePage { url in
                guard signedIn else { return .preview }
                if url == third.bookmark.url {
                    // Keep the ordinary fetch in flight until the open article has had its turn.
                    await library.urgent?.value
                    return .preview
                }
                return .subscriber
            }
        }
        // A share of an article deleted since, and two the sheet may still be reading.
        // Hold both until the first pass has finished, regardless of simulator speed.
        let gone = URL(string: "https://gone.example/story")!
        upgrades.set(PageUpgrade(url: gone, asked: .now))
        var held = try XCTUnwrap(upgrades.all().first { $0.bookmark == bookmark })
        held.claimed = .now + 60
        upgrades.update(held)
        var last = PageUpgrade(url: story("sso"), asked: .now, bookmark: late, claimed: .now + 60)
        upgrades.set(last)

        // The reader has not signed in to the site in the app. Each page is opened once, shows no
        // more than is saved, and is left until they do. A page the sheet may still be reading is
        // left alone until its time is up, then opened without waiting for the next sync.
        await library.refresh()
        await library.finishing?.value
        XCTAssertEqual(said, [[slow]])
        // The sheet releases one. The app wakes for the other when its claim expires.
        held.claimed = nil
        upgrades.update(held)
        last.claimed = .now + 1
        upgrades.update(last)
        await library.refresh()
        for _ in 0..<250 where upgrades.all().filter({ $0.tried != nil }).count < 3 {
            try await Task.sleep(for: .milliseconds(100))
        }
        await library.finishing?.value
        XCTAssertTrue(uploads.isEmpty)
        XCTAssertEqual(said, [[slow], [bookmark], [late]])
        var asked = upgrades.all()
        XCTAssertEqual(asked.count, 4)
        XCTAssertEqual(asked.filter { $0.tried != nil }.count, 3)
        XCTAssertTrue(library.fetching.isEmpty)
        await library.refresh()
        XCTAssertNil(library.finishing, "not opened again on every sync")
        upgrades.remove(gone)

        // After sign-in, the publisher has three full stories. The reader opens the oldest.
        // Its page opens beside the latest one and it is the first saved.
        signedIn = true
        library.visited(first)
        library.opened = bookmark
        for _ in 0..<600 where upgrades.all().contains(where: { $0.tried == nil }) || library.finishing != nil
            || library.urgent != nil {
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertEqual(Array(said.dropFirst(3).prefix(2)), [[late, bookmark], [late, bookmark]])
        XCTAssertEqual(uploads.first?.url?.path, "/api/bookmarks/\(bookmark)/capture")
        // Those articles are saved whole, with nothing more asked of the reader: each in place of
        // the copy the library shows, and never as a preview. So is the earlier preview of a site
        // that has just shown it knows them, which no share asked for. The last site still shows
        // no more, and goes on waiting.
        XCTAssertEqual(uploads.count, 3)
        for (saved, copy) in [(bookmark, opening), (slow, cut), (older, teaser)] {
            let upload = uploads.first { $0.url?.path == "/api/bookmarks/\(saved)/capture" }
            XCTAssertEqual(upload?.url?.query, "full=1")
            XCTAssertEqual(upload?.value(forHTTPHeaderField: "X-URL-Keep-Base"), copy)
            XCTAssertTrue(sent(upload).contains("Paragraph 40 of the full story"))
        }
        asked = upgrades.all()
        XCTAssertEqual(asked.map(\.bookmark), [late])
        XCTAssertNotNil(asked.first?.tried)
        XCTAssertTrue(library.fetching.isEmpty)
        XCTAssertEqual(library.notice, "2 articles ready to read")
        let waiting = await outbox.items(for: session)
        XCTAssertTrue(waiting.isEmpty)
        try await library.close()
    }
}

extension WebKitTests {
    // A site hands its sign-in to another service in a window of its own, and waits where it is for the
    // answer. The page under the reader's eyes has to stay, or there is nobody left to hear it.
    @MainActor
    func testAPageOnScreenOpensItsWindowAndHearsItsAnswer() async throws {
        let html = ["Content-Type": "text/html; charset=utf-8"]
        let site = try await Site([
            "/login": (200, html, """
                <html><head><title>Sign in</title></head><body><button id="other">Continue with another service</button>
                <a id="terms" target="_blank" href="/terms">Terms</a>
                <script>
                addEventListener('message', event => {
                  document.cookie = 'session=' + event.data + '; path=/'
                  document.title = 'Signed in as ' + event.data
                })
                document.getElementById('other').onclick = () => {
                  const address = 'http://localhost:' + location.port + '/provider?token=secret'
                  window.asked = window.open(address, 'signin', 'width=400,height=600')
                  if (!window.asked) location.href = address
                }
                </script></body></html>
                """),
            "/provider?token=secret": (200, html.merging(["Set-Cookie": "provider=theirs; Path=/"]) { $1 }, """
                <html><head><title>Another service</title></head><body><button id="allow">Allow</button>
                <script>document.getElementById('allow').onclick = () => { opener.postMessage('reader', '*'); close() }</script>
                </body></html>
                """),
            "/terms": (200, html, "<html><head><title>Terms</title></head><body><p>Terms.</p></body></html>"),
        ])
        func wait(_ seconds: Double = 30, until done: () async -> Bool) async -> Bool {
            for _ in 0..<Int(seconds * 10) {
                if await done() { return true }
                try? await Task.sleep(for: .milliseconds(100))
            }
            return false
        }
        func title(_ web: WKWebView) async -> String { (try? await web.evaluateJavaScript("document.title")) as? String ?? "" }
        func press(_ id: String, in web: WKWebView) async { _ = try? await web.evaluateJavaScript("document.getElementById('\(id)').click()") }

        let sites = WKWebsiteDataStore.nonPersistent()
        var carried: Data?
        let name = "window-tests-\(UUID().uuidString)"
        let seen = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { seen.removePersistentDomain(forName: name) }
        let signIns = SiteSignIns(for: UUID(), place: .init(read: { carried }, write: { carried = $0 }), seen: seen)
        await signIns.adopt(into: sites, watching: true)

        let page = PageCapture(sites: sites, windows: true)
        page.open(site.url("/login"))
        let arrived = await wait { page.shown != nil && !page.web.isLoading }
        XCTAssertTrue(arrived)
        XCTAssertNil(page.window)
        await press("other", in: page.web)
        let opened = await wait { page.window?.shown != nil }
        XCTAssertTrue(opened)
        // The other service has a window to itself. The page that asked is where it was, named as itself.
        XCTAssertEqual(page.window?.shown?.host, "localhost")
        XCTAssertEqual(page.web.url, site.url("/login"))
        XCTAssertEqual(page.shown?.host, "127.0.0.1")
        let waiting = await title(page.web)
        XCTAssertEqual(waiting, "Sign in")
        // It answers the page and closes itself, and the page carries on signed in.
        if let window = page.window { await press("allow", in: window.web) }
        let answered = await wait { page.window == nil }
        XCTAssertTrue(answered)
        let signedIn = await wait { await title(page.web) == "Signed in as reader" }
        XCTAssertTrue(signedIn)

        // Closed from here instead, the page finds its window closed and can stop waiting.
        await press("other", in: page.web)
        let again = await wait { page.window?.shown != nil }
        XCTAssertTrue(again)
        page.closeWindow()
        XCTAssertNil(page.window)
        let found = await wait(10) { (try? await page.web.evaluateJavaScript("window.asked.closed")) as? Bool == true }
        XCTAssertTrue(found)

        // The publisher's sign-in goes to the share sheet. What the other service keeps stays here.
        await signIns.publish(from: page)
        let cookies = try PropertyListDecoder().decode(SiteSignIns.Carried.self, from: try XCTUnwrap(carried)).cookies.map(\.name)
        XCTAssertEqual(cookies, ["session"])
        XCTAssertEqual(page.visited, ["127.0.0.1"])
        XCTAssertEqual(page.apart, ["localhost"])
        // What was kept of the visit names sites and the start of addresses, never what follows a "?".
        let trail = page.trail.joined(separator: "\n")
        XCTAssertTrue(trail.contains("window opened  http://localhost/provider"), trail)
        XCTAssertTrue(trail.contains("window closed itself"), trail)
        XCTAssertFalse(trail.contains("secret"), trail)
        XCTAssertEqual(PageCapture.trace(URL(string: "https://example.com/auth/verify/0123456789abcdef0123456789?code=1#x")!),
                       "example.com/auth/verify/…")
        XCTAssertEqual(PageCapture.trace(URL(string: "reader://open?token=1")!), "reader:")

        // A plain link meant for a new tab still opens in place, where the reader can save what it shows.
        await press("terms", in: page.web)
        let followed = await wait { await title(page.web) == "Terms" }
        XCTAssertTrue(followed)
        XCTAssertNil(page.window)

        // With nobody looking there is no window, and such a site falls back to going there itself.
        let unseen = PageCapture(sites: .nonPersistent())
        unseen.open(site.url("/login"))
        let loaded = await wait { await title(unseen.web) == "Sign in" }
        XCTAssertTrue(loaded)
        await press("other", in: unseen.web)
        let went = await wait { await title(unseen.web) == "Another service" }
        XCTAssertTrue(went)
        XCTAssertNil(unseen.window)
        XCTAssertTrue(unseen.trail.isEmpty)
    }
}

extension WebKitTests {
    // The reader asked for an article in full and is on its publisher's page. The article is taken
    // by itself once its own page shows it, and nothing on the way there is.
    @MainActor
    func testTheReadersArticleIsTakenOnceItsOwnPageShowsItInFull() async throws {
        let html = ["Content-Type": "text/html; charset=utf-8"]
        let opening = "<p>" + String(repeating: "Opening words. ", count: 20) + "</p>"
        let rest = (1...40).map { "<p>Paragraph \($0) of the full story, with enough words to count as text.</p>" }.joined()
        let site = try await Site([
            "/story": (200, html, """
                <html><head><title>Story</title></head><body><article><h1>Story</h1>\(opening)<div id="rest"></div></article>
                <script>if (document.cookie.includes('reader=1')) setTimeout(() => { document.getElementById('rest').innerHTML = `\(rest)` }, 500)</script>
                </body></html>
                """),
            "/login": (200, html, """
                <html><head><title>Sign in</title></head><body><article>\(rest)</article><input type="password">
                <button id="go" onclick="document.cookie = 'reader=1; path=/'; location.href = '/story'">Sign in</button></body></html>
                """),
        ])
        let story = site.url("/story")
        let capture = PageCapture(sites: .nonPersistent(), windows: true)
        func open(_ url: URL) async throws {
            capture.open(url)
            for _ in 0..<300 {
                if capture.web.url == url && !capture.web.isLoading { return }
                try await Task.sleep(for: .milliseconds(100))
            }
            XCTFail("Did not finish loading \(url.path)")
        }
        try await open(story)
        let openingPage = await capture.readerPage(at: story)
        XCTAssertTrue(openingPage?.html?.contains("Opening words.") == true)
        let other = await capture.readerPage(at: site.url("/other"))
        XCTAssertNil(other)

        // Even at the original URL a login form must never become the saved article.
        _ = try await capture.web.evaluateJavaScript("document.body.insertAdjacentHTML('beforeend', '<input type=password>')")
        let form = await capture.readerPage(at: story)
        XCTAssertNil(form)

        // Follow the reader back from sign-in and capture the article once it fills in.
        try await open(site.url("/login"))
        let login = await capture.readerPage(at: story)
        XCTAssertNil(login)
        let saved = PageCapture.Showing(paid: true, words: 40, part: nil)
        let ready = expectation(description: "Full article captured")
        let following = Task {
            let page = await capture.readerFuller(at: story, than: saved)
            ready.fulfill()
            return page
        }
        defer { following.cancel() }
        _ = try await capture.web.evaluateJavaScript("document.getElementById('go').click()")
        guard await XCTWaiter.fulfillment(of: [ready], timeout: 30) == .completed else {
            return XCTFail("The reader never captured the full article after sign-in")
        }
        let page = await following.value
        XCTAssertEqual(page?.url, story)
        XCTAssertTrue(page?.html?.contains("Paragraph 40 of the full story") == true)
        XCTAssertGreaterThan(capture.taken?.words ?? 0, 400)

        // Leaving the page ends a wait that has nothing to take.
        let idle = Task { await capture.readerFuller(at: story, than: PageCapture.Showing(paid: true, words: 100_000, part: nil)) }
        await Task.yield()
        idle.cancel()
        let nothing = await idle.value
        XCTAssertNil(nothing)
    }
}

extension WebKitTests {
    // The reader went to the publisher's page for one article and closed it without saving. If that
    // article is still a preview the app opens it as a share would, whether or not one asked.
    @MainActor
    func testLeavingThePublishersPageAsksForItsArticleWhileItIsAPreview() async throws {
        let publishers = try await Publishers(checking: 1)
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { for folder in [outbox.folder, root] { try? FileManager.default.removeItem(at: folder) } }
        let upgrades = outbox.upgrades(for: session)
        func id() -> String { UUID().uuidString.lowercased() }
        func entry(_ url: URL, preview: Bool) -> Entry {
            Entry(bookmark: .init(id: id(), title: "A subscriber story", url: url, bucket: "reading",
                                  created_at: "2026-12-14T00:00:00.000Z", extraction_status: "complete", share_url: nil),
                  article: .init(id: id(), status: "complete", word_count: 200, author: nil, published_date: nil,
                                 preview: preview), narration: nil)
        }
        let cut = entry(publishers.story("cookie"), preview: true)
        let whole = entry(publishers.story("served"), preview: false)
        let files = LibraryFiles(session: session, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [cut, whole], capabilities: session.instance.capabilities))
        var uploads = [URLRequest]()
        let info = String(decoding: try JSONEncoder().encode(session.instance), as: UTF8.self)
        let client = KeepClient(origin: session.origin) { request in
            let path = request.url!.path
            var reply = "<p>Opening</p>"
            if request.httpMethod == "PUT" {
                uploads.append(request)
                reply = #"{"item":{"bookmark":{"id":"\#(path.split(separator: "/")[2])"},"article":{"id":"\#(id())","status":"complete","word_count":1400,"preview":false}},"outcome":"captured"}"#
            } else if path.hasSuffix("/instance") {
                reply = info
            } else if path.hasSuffix("/revision") {
                reply = #"{"revision":1}"#
            }
            return (Data(reply.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let library = Library(session, client: client, root: root, outbox: outbox)
        (library.reading, library.filling, library.pause) = (30, 8, 0)
        let inApp = WKWebsiteDataStore.nonPersistent()
        var opened = 0
        library.browser = { _ in
            opened += 1
            return PageCapture(sites: inApp)
        }
        await library.refresh()
        XCTAssertEqual(library.entries.count, 2)
        // Nothing is asked for an article that is whole as far as anyone knows.
        library.visited(whole)
        XCTAssertTrue(upgrades.all().isEmpty)
        XCTAssertNil(library.finishing)
        // They signed in on the page of the preview, and closed it before it was saved.
        await signInWithCookie(in: inApp)
        library.visited(cut)
        XCTAssertEqual(upgrades.all().map(\.bookmark), [cut.id])
        for _ in 0..<300 where uploads.isEmpty || library.finishing != nil { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertEqual(opened, 1)
        XCTAssertEqual(uploads.map { $0.url?.path }, ["/api/bookmarks/\(cut.id)/capture"])
        XCTAssertEqual(uploads.first?.url?.query, "full=1")
        XCTAssertTrue(sent(uploads.first).contains("Paragraph 40 of the full story"))
        XCTAssertTrue(upgrades.all().isEmpty)
        // Saved whole here, it is not asked for again, whatever a library not yet refreshed says.
        library.visited(cut)
        XCTAssertTrue(upgrades.all().isEmpty)
        XCTAssertEqual(opened, 1)
        try await library.close()
    }
}

extension ShareTests {
    @MainActor
    func testXStatusAndArticleSharedAsLinksWithoutWebViewOrHTML() async throws {
        for value in ["https://www.twitter.com/test/status/123/photo/1?s=23",
                      "https://x.com/i/web/status/123", "https://x.com/Author/article/123",
                      "https://mobile.x.com/i/article/123", "https://fxtwitter.com/a/status/123"] {
            let url = try XCTUnwrap(URL(string: value))
            XCTAssertEqual(url.xAddress?.id, "123")
            XCTAssertNil(SharedPage(url, html: "Signed-in timeline")?.html)
        }
        for value in ["https://x.com.example.com/a/status/123", "https://x.com/a", "https://x.com/home",
                      "https://x.com/a/status/1/likes", "https://x.com/i/article/not-a-post"] {
            XCTAssertNil(URL(string: value)?.xAddress)
        }
        let url = try XCTUnwrap(URL(string: "https://x.com/author/article/123"))
        let post = try XCTUnwrap(ShareInput.fromText("Read https://example.org/essay · \(url)"))
        XCTAssertEqual(post.url, url)
        XCTAssertNil(ShareInput.fromText("\(url) and https://x.com/a/status/2"))
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let result = await share(post, [response("link_saved")], outbox: outbox)
        XCTAssertTrue(result.closed)
        XCTAssertEqual(result.requests.map { $0.url!.path }, ["/api/bookmarks"])
        XCTAssertNil(result.save.capture)
        XCTAssertNil(outbox.upgrades(for: session).get(url))
    }
}
