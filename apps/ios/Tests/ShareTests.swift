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

final class ShareTests: XCTestCase {
    let url = URL(string: "https://example.com/story")!

    @MainActor
    func testAnAddressIsOpenedHereAndItsPageSentUnderThatAddress() async throws {
        let html = ["Content-Type": "text/html; charset=utf-8"]
        func story(_ script: String = "") -> String {
            """
            <html><head><title>Loaded story</title></head><body><article><h1>Loaded story</h1><p id="late"></p>
            <input value="secret-draft"></article><script>setTimeout(() => {
              document.getElementById("late").textContent = "Text the page fetched after it arrived. ".repeat(40)
            }, 600);\(script)</script></body></html>
            """
        }
        let site = try await Site([
            "/story": (200, html, story()),
            // The site tidies its own address once the page is up, as many do with campaign tags.
            "/story?ref=mail": (200, html, story("history.replaceState(null, '', '/story')")),
            "/short": (302, ["Location": "/story"], ""),
            "/written": (200, html, "<html><body><script>location.replace('/story')</script></body></html>"),
            "/item?id=1": (302, ["Location": "/item?id=2"], ""),
            "/item?id=2": (200, html, story()),
            "/wall": (403, html, "<html><head><title>Check</title></head><body><p>Are you a person?</p></body></html>"),
            "/paper.pdf": (200, ["Content-Type": "application/pdf"], "%PDF-1.4\n" + String(repeating: "% filler\n", count: 300)),
        ])
        // The simulator takes seconds to start its first web view, so these wait longer than the app does.
        for start in ["/story", "/story?ref=mail"] {
            let capture = PageCapture(sites: .nonPersistent())
            capture.open(site.url(start))
            let loaded = await capture.page(at: site.url(start), within: 40)
            let page = try XCTUnwrap(loaded, start)
            XCTAssertEqual(page.url, site.url(start))
            XCTAssertEqual(page.title, "Loaded story")
            XCTAssertTrue(page.html?.contains("Text the page fetched after it arrived.") == true)
            XCTAssertFalse(page.html?.contains("secret-draft") == true)
            XCTAssertFalse(capture.refused)
        }
        // Sent on to another address, by the site or by the page, or to another item at the same
        // one: not the page that was shared, so nothing is sent as it. What loaded can still be read.
        for (start, end) in [("/short", "/story"), ("/written", "/story"), ("/item?id=1", "/item?id=2")] {
            let capture = PageCapture(sites: .nonPersistent())
            capture.open(site.url(start))
            let loaded = await capture.page(at: site.url(start), within: 40)
            XCTAssertNil(loaded, start)
            XCTAssertFalse(capture.refused)
            let shown = await capture.capture()
            XCTAssertEqual(shown?.url, site.url(end), start)
            XCTAssertEqual(shown?.title, "Loaded story")
        }
        // A site that answers with an error is not read, until the person has seen to it.
        let wall = PageCapture(sites: .nonPersistent())
        wall.open(site.url("/wall"))
        let unread = await wall.page(at: site.url("/wall"), within: 40)
        XCTAssertNil(unread)
        XCTAssertTrue(wall.refused)
        // Automatic capture stops at the 403 headers. The person can only read the document
        // after WebKit has committed it and rendered the challenge.
        for _ in 0..<400 where wall.web.isLoading {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertFalse(wall.web.isLoading)
        let shown = await wall.capture()
        XCTAssertEqual(shown?.title, "Check")
        // A file stays a link, and so does an address nothing answers at.
        for address in [site.url("/paper.pdf"), URL(string: "http://127.0.0.1:9/")!] {
            let capture = PageCapture(sites: .nonPersistent())
            capture.open(address)
            let nothing = await capture.page(at: address, within: 40)
            XCTAssertNil(nothing, address.path)
            XCTAssertFalse(capture.refused)
        }
    }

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
    }

    @MainActor
    func testWebsiteSignInsBelongToOneSignInAndCanBeForgotten() async throws {
        let name = "share-tests-\(UUID().uuidString)"
        let settings = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { settings.removePersistentDomain(forName: name) }
        // One share: whether the site still knew the visitor, who then signs in.
        func signedIn(_ library: UUID) async -> Bool {
            let sites = await WKWebsiteDataStore.sites(for: library, settings: settings)
            XCTAssertEqual(sites.identifier, library)
            let cookie = HTTPCookie(properties: [.domain: "example.com", .path: "/", .name: "session", .value: "1",
                                                 .expires: Date.now.addingTimeInterval(3600)])!
            let known = await sites.httpCookieStore.allCookies().contains { $0.name == "session" }
            await sites.httpCookieStore.setCookie(cookie)
            return known
        }
        let first = UUID(), second = UUID()
        var known = await signedIn(first)
        XCTAssertFalse(known)
        known = await signedIn(first)
        XCTAssertTrue(known, "a sign-in lasts from one share to the next")
        // Another sign-in to URL Keep starts clean. The first one's sites are removed as well, once
        // nothing in the process still holds them, which a test that just used them cannot promise.
        known = await signedIn(second)
        XCTAssertFalse(known)
        // Asked in Settings to forget: the next share starts clean, once.
        settings.set(true, forKey: KeepAppearance.forgetSites)
        known = await signedIn(second)
        XCTAssertFalse(known)
        XCTAssertFalse(settings.bool(forKey: KeepAppearance.forgetSites))
        known = await signedIn(second)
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
        XCTAssertTrue(page.html?.contains("Subscriber-only text") == true)
        XCTAssertFalse(page.html?.contains("secret-draft") == true)
    }

    func testSafariPageBeatsURL() async throws {
        let item = NSExtensionItem()
        let plist: NSDictionary = [NSExtensionJavaScriptPreprocessingResultsKey: [
            "url": url.absoluteString, "html": "<article>Subscriber copy</article>", "title": "Story"
        ]]
        item.attachments = [
            NSItemProvider(object: url as NSURL),
            NSItemProvider(item: plist, typeIdentifier: UTType.propertyList.identifier)
        ]
        let page = try await ShareInput.read([item])
        XCTAssertEqual(page.title, "Story")
        XCTAssertEqual(page.html, "<article>Subscriber copy</article>")
    }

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

    private func response(_ outcome: String = "queued", base: String? = nil) -> String {
        let article = base.map { #"{"id":"\#($0)","status":"complete","preview":false}"# } ?? "null"
        return #"{"item":{"bookmark":{"id":"b"},"article":\#(article)},"outcome":"\#(outcome)"}"#
    }

    private func runSave(_ responses: [String], html: String? = "live", replacing: CaptureReview? = nil) async throws -> (SaveResult, [URLRequest]) {
        var sent = [URLRequest]()
        let client = KeepClient(origin: URL(string: "https://keep.example")!) { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
            guard sent.count < responses.count else { XCTFail("extra request"); throw KeepError.server }
            let body = responses[sent.count]
            sent.append(request)
            let status = ["expired": 401, "error": 500, "gone": 404][body] ?? 200
            let http = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            return (Data(body.utf8), http)
        }
        let result = try await client.save(SharedPage(url, html: html)!, token: "fixture", replacing: replacing)
        return (result, sent)
    }

    func testCapture() async throws {
        let (result, requests) = try await runSave([response(), response("captured")])
        XCTAssertEqual(result, .captured(minutes: nil, preview: false))
        XCTAssertEqual(result.message, "Page saved")
        XCTAssertEqual(SaveResult.captured(minutes: 8, preview: false).message, "Saved · 8 min read")
        XCTAssertEqual(SaveResult.captured(minutes: 1, preview: true).message, "Saved · possible preview")
        XCTAssertEqual(SaveResult.waiting.message, "Saved on iPhone · Open URL Keep to send")
        XCTAssertEqual(requests.map { $0.url!.path }, ["/api/bookmarks", "/api/bookmarks/b/capture"])
        XCTAssertEqual(requests.last?.httpMethod, "PUT")
        XCTAssertEqual(requests.last?.httpBody, Data("live".utf8))
        XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "Content-Type"), "text/html; charset=utf-8")
        let json = try JSONDecoder().decode([String:String].self, from: requests[0].httpBody!)
        XCTAssertEqual(json, ["url": url.absoluteString, "saved_via": "ios_share"])
    }

    func testExpiredSessionStopsCaptureWithoutRetry() async throws {
        do {
            _ = try await runSave([response(), "expired"])
            XCTFail("Expected an expired session")
        } catch KeepError.signIn {
            // No fallback request should run using expired credentials.
        }
    }

    func testFallbackAndPreservation() async throws {
        let saved = response("preserved", base: "previous")
        let cases: [(String, SaveResult)] = [
            (response("stale", base: "new"), .stale),
            (response("failed_preserved", base: "previous"), .failedPreserved),
            (response("unchanged", base: "previous"), .unchanged),
            // Out of reach: the caller gets the bookmark and the copy it had, to finish the save later.
            ("error", .unconfirmed(bookmark: "b", base: "previous"))
        ]
        for (server, expected) in cases {
            let (result, requests) = try await runSave([saved, server])
            XCTAssertEqual(result, expected)
            XCTAssertEqual(requests.count, 2)
            XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"), "previous")
        }
        // A page the server refuses for good is an error, never a save to retry.
        do { _ = try await runSave([saved, "gone"]); XCTFail("Expected a refusal") }
        catch KeepError.unavailable {}
        let (unsaved, _) = try await runSave([response(), "error"])
        XCTAssertEqual(unsaved, .unconfirmed(bookmark: "b", base: nil))
        let (pending, _) = try await runSave([response(), response("failed_pending")])
        XCTAssertEqual(pending, .failedPending)
        let (video, _) = try await runSave([response("link_saved")])
        XCTAssertEqual(video, .link)
        let videoSaved = #"{"item":{"bookmark":{"id":"b","bucket":"videos"}},"outcome":"link_saved"}"#
        let (result, sent) = try await runSave([videoSaved])
        XCTAssertEqual(result, .video)
        XCTAssertEqual(sent.count, 1)
        let (link, _) = try await runSave([response(), "error"], html: nil)
        XCTAssertEqual(link, .queued)
    }

    func testShorterPageRequiresApprovalOfTheSameCapture() async throws {
        let review = #"{"item":{"bookmark":{"id":"b"}},"outcome":"review","review":{"text":"preview","saved_chars":480,"approval":"proof"}}"#
        let (result, initial) = try await runSave([response("preserved", base: "original"), review])
        guard case let .review(candidate) = result else { return XCTFail("Expected review") }
        XCTAssertNil(initial.last?.value(forHTTPHeaderField: "X-URL-Keep-Replace"))
        XCTAssertEqual(candidate.candidate.text, "preview")
        let (approved, sent) = try await runSave([response("captured")], replacing: candidate)
        XCTAssertEqual(approved, .captured(minutes: nil, preview: false))
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(sent[0].httpBody, initial.last?.httpBody)
        XCTAssertEqual(sent[0].value(forHTTPHeaderField: "X-URL-Keep-Replace"), "proof")
        XCTAssertEqual(sent[0].value(forHTTPHeaderField: "X-URL-Keep-Base"), "original")
    }

    private let session = Session(
        origin: URL(string: "https://keep.example")!,
        instance: Instance(capabilities: .init(narration: false, public_sharing: false),
                           id: String(repeating: "a", count: 32), epoch: String(repeating: "e", count: 32),
                           protocol: 1, setup_required: false, limits: .init(capture_bytes: 5_242_880)),
        libraryID: UUID(), token: "fixture", user: .init(id: "u", email: "reader@example.com"))

    // One share through the sheet, against a server that gives these answers in turn. `before` runs
    // as each request reaches the server, before it answers.
    @MainActor
    private func share(_ page: SharedPage, _ answers: [String], outbox: Outbox, save: ShareSave? = nil,
                       before: @escaping (Int) async throws -> Void = { _ in })
        async -> (save: ShareSave, requests: [URLRequest], kept: [Int], closed: Bool) {
        var requests = [URLRequest](), kept = [Int](), closed = false
        let client = KeepClient(origin: session.origin) { request in
            // What the phone holds by the time each request leaves.
            kept.append(await outbox.items(for: self.session).count)
            guard requests.count < answers.count else { XCTFail("extra request"); throw KeepError.server }
            let body = answers[requests.count]
            requests.append(request)
            try await before(requests.count - 1)
            let status = ["expired": 401, "refused": 400, "error": 500][body] ?? 200
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        let save = save ?? ShareSave()
        save.reading = 40
        save.close = { _ in closed = true }
        await save.send(page, session: session, outbox: outbox, client: client, sites: .nonPersistent())
        return (save, requests, kept, closed)
    }

    @MainActor
    func testAShareIsKeptFirstThenClosesAndItsPageFollows() async throws {
        let text = String(repeating: "Text of the story. ", count: 60)
        let site = try await Site(["/story": (200, ["Content-Type": "text/html; charset=utf-8"],
            "<html><head><title>Loaded story</title></head><body><article><h1>Loaded story</h1><p>\(text)</p></article></body></html>")])
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(site.url("/story"))!

        // The sheet closes once the link is answered. The page goes against the copy the bookmark
        // had then, never one found later, and the share leaves the phone once it has arrived.
        var run = await share(shared, [response("preserved", base: "previous"), response("captured")], outbox: outbox)
        XCTAssertTrue(run.closed)
        XCTAssertEqual(run.save.stage, .saved)
        XCTAssertTrue(run.save.placed)
        XCTAssertEqual(run.kept, [1, 1], "on the phone before anything is sent")
        XCTAssertEqual(run.requests.map { "\($0.httpMethod!) \($0.url!.path)" },
                       ["POST /api/bookmarks", "PUT /api/bookmarks/b/capture"])
        XCTAssertEqual(run.requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"), "previous")
        XCTAssertTrue(String(decoding: run.requests.last?.httpBody ?? Data(), as: UTF8.self).contains("Text of the story."))
        var left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)

        // The server goes down before the page arrives: the page waits on the phone with its
        // bookmark and base, and the app sends it later.
        run = await share(shared, [response(), "error"], outbox: outbox)
        XCTAssertTrue(run.closed)
        left = await outbox.items(for: session)
        XCTAssertEqual(left.count, 1)
        XCTAssertEqual(left.first?.bookmark, "b")
        XCTAssertNil(left.first?.base)
        XCTAssertNil(left.first?.held)
        XCTAssertNil(left.first?.claimed, "the sheet has finished with it")
        XCTAssertTrue(left.first?.html?.contains("Text of the story.") == true)
        var later = [URLRequest]()
        let sent = await outbox.deliver(as: session, client: KeepClient(origin: session.origin) { request in
            later.append(request)
            return (Data(self.response("captured").utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        })
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(later.map(\.httpMethod), ["PUT"])
        XCTAssertNil(later.first?.value(forHTTPHeaderField: "X-URL-Keep-Base"))
    }

    @MainActor
    func testAShareThatNeedsThePersonKeepsTheSheetOpen() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(URL(string: "http://127.0.0.1:9/story")!)!
        // The copy saved before is a possible preview. The link is saved, and the sheet stays to
        // open the page and sign in.
        let preview = #"{"item":{"bookmark":{"id":"b"},"article":{"id":"previous","status":"complete","preview":true}},"outcome":"preserved"}"#
        var run = await share(shared, [preview], outbox: outbox)
        XCTAssertFalse(run.closed)
        XCTAssertEqual(run.save.stage, .attention("Saved · possible preview"))
        XCTAssertFalse(run.save.placed)
        XCTAssertTrue(run.save.kept)
        var left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
        // The bookmark can report a failed extraction even without an article object.
        let failed = #"{"item":{"bookmark":{"id":"b","extraction_status":"failed"},"article":null},"outcome":"queued"}"#
        run = await share(shared, [failed], outbox: outbox)
        XCTAssertFalse(run.closed)
        XCTAssertEqual(run.save.stage, .attention("Link saved · no readable copy"))
        // A sign-in the server no longer accepts is said in the sheet, and nothing waits to send.
        run = await share(shared, ["expired"], outbox: outbox)
        XCTAssertFalse(run.closed)
        XCTAssertFalse(run.save.kept)
        XCTAssertFalse(run.save.placed)
        XCTAssertEqual(run.save.stage, .failed(KeepError.signIn.localizedDescription))
        left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
    }

    @MainActor
    func testKnownPreviewOpensBeforeTheLinkAnswersAndUsesItsFreshBase() async throws {
        let (site, shared) = try await story()
        defer { withExtendedLifetime(site) {} }
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let recovery = outbox.recovery(for: session)
        recovery.set(true, for: shared.url)
        let preview = #"{"item":{"bookmark":{"id":"b"},"article":{"id":"previous","status":"complete","preview":true}},"outcome":"preserved"}"#
        let save = ShareSave()
        var requests = [URLRequest]()
        let client = KeepClient(origin: session.origin) { request in
            requests.append(request)
            if request.httpMethod == "POST" {
                // The sheet is already interactive while this response is outstanding.
                try await Task.sleep(for: .milliseconds(1_350))
            }
            let body = request.httpMethod == "POST" ? preview : self.response("captured")
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        var closed = false
        save.close = { _ in closed = true }
        let sending = Task {
            await save.send(shared, session: session, outbox: outbox, client: client, sites: .nonPersistent())
        }
        for _ in 0..<200 where !save.checking { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(save.checking)
        XCTAssertTrue(save.needsPerson)
        XCTAssertFalse(save.placed)
        save.browse()
        await save.keep()
        XCTAssertEqual(save.stage, .browsing, "can't send without the server's base")
        await sending.value
        XCTAssertFalse(save.checking)
        XCTAssertFalse(closed)
        XCTAssertEqual(save.stage, .browsing, "the server reply must not interrupt sign-in")
        let loaded = await save.capture?.page(at: shared.url, within: 40)
        XCTAssertNotNil(loaded?.html)
        await save.keep()
        XCTAssertTrue(closed)
        XCTAssertTrue(save.placed)
        XCTAssertEqual(requests.map(\.httpMethod), ["POST", "PUT"])
        XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "X-URL-Keep-Base"), "previous")
        XCTAssertFalse(recovery.contains(shared.url))
    }

    @MainActor
    func testAnAlreadyResolvedPreviewUsesTheNormalConfirmation() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(URL(string: "http://127.0.0.1:9/story")!)!
        let recovery = outbox.recovery(for: session)
        recovery.set(true, for: shared.url)
        let save = ShareSave()
        // A different device fixed the preview. The new copy is known before the sheet appears.
        save.appeared = {
            for _ in 0..<100 where recovery.contains(shared.url) {
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
        let run = await share(shared, [response("preserved", base: "full")], outbox: outbox, save: save)
        XCTAssertTrue(run.closed)
        XCTAssertTrue(save.placed)
        XCTAssertFalse(recovery.contains(shared.url))
    }

    @MainActor
    func testLatePreviewIsRememberedForTheNextShareAndSafariCanReplaceIt() async throws {
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        let shared = SharedPage(URL(string: "http://127.0.0.1:9/story")!)!
        let preview = #"{"item":{"bookmark":{"id":"b"},"article":{"id":"previous","status":"complete","preview":true}},"outcome":"preserved"}"#
        let first = await share(shared, [preview], outbox: outbox) { _ in
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertTrue(first.closed)
        XCTAssertTrue(outbox.recovery(for: session).contains(shared.url))
        let second = await share(shared, [preview], outbox: outbox) { _ in
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertFalse(second.closed)
        XCTAssertEqual(second.save.stage, .attention("Saved · possible preview"))
        let safari = await share(SharedPage(shared.url, html: "<p>Full story</p>")!,
                                 [preview, response("captured")], outbox: outbox)
        XCTAssertTrue(safari.closed)
        XCTAssertEqual(safari.requests.map(\.httpMethod), ["POST", "PUT"])
        XCTAssertFalse(outbox.recovery(for: session).contains(shared.url))
    }

    private func story() async throws -> (Site, SharedPage) {
        let text = String(repeating: "Text of the story. ", count: 60)
        let site = try await Site(["/story": (200, ["Content-Type": "text/html; charset=utf-8"],
            "<html><head><title>Loaded story</title></head><body><article><h1>Loaded story</h1><p>\(text)</p></article></body></html>")])
        return (site, SharedPage(site.url("/story"))!)
    }

    @MainActor
    func testTheAppLeavesAShareTheSheetIsStillSending() async throws {
        let (site, shared) = try await story()
        defer { withExtendedLifetime(site) {} }
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        // The person opens URL Keep while the sheet is still at work, and the sheet's upload then fails.
        // The app sends nothing of it, and the page stays on the phone for the next try.
        var sentByApp = [Int]()
        let app = KeepClient(origin: session.origin) { _ in
            XCTFail("the app sent a share the sheet was sending")
            throw KeepError.server
        }
        let run = await share(shared, [response(), "error"], outbox: outbox) { _ in
            sentByApp.append(await outbox.deliver(as: self.session, client: app))
        }
        XCTAssertTrue(run.closed)
        XCTAssertEqual(sentByApp, [0, 0])
        var left = await outbox.items(for: session)
        XCTAssertEqual(left.count, 1)
        XCTAssertEqual(left.first?.bookmark, "b")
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
        let (site, shared) = try await story()
        defer { withExtendedLifetime(site) {} }
        let outbox = Outbox(folder: .temporaryDirectory.appending(path: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: outbox.folder) }
        // A refusal while the sheet is up is said there, and nothing waits.
        var run = await share(shared, ["refused"], outbox: outbox)
        XCTAssertFalse(run.closed)
        XCTAssertFalse(run.save.placed, "a rejection must never trigger the success feedback")
        XCTAssertEqual(run.save.stage, .failed(KeepError.rejectedLink.localizedDescription))
        var left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
        // The same refusal after the sheet has said Saved and closed waits in the app, with the page.
        run = await share(shared, ["refused"], outbox: outbox) { _ in try await Task.sleep(for: .seconds(1.5)) }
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
        let (site, shared) = try await story()
        defer { withExtendedLifetime(site) {} }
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
        var item = QueuedSave(id: UUID(), owner: "o", url: url, title: nil, html: nil, queued: .now, bookmark: "b")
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
