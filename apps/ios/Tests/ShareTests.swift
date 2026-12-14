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
        for _ in 0..<100 where listener.port == nil { try await Task.sleep(for: .milliseconds(20)) }
    }

    func url(_ path: String) -> URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)\(path)")! }
    deinit { listener.cancel() }
}

final class ShareTests: XCTestCase {
    let url = URL(string: "https://example.com/story")!

    @MainActor
    func testAnAddressIsOpenedHereAndSentAsThePageItLeadsTo() async throws {
        let html = ["Content-Type": "text/html; charset=utf-8"]
        let story = """
        <html><head><title>Loaded story</title></head><body><article><h1>Loaded story</h1><p id="late"></p>
        <input value="secret-draft"></article><script>setTimeout(() => {
          document.getElementById("late").textContent = "Text the page fetched after it arrived. ".repeat(40)
        }, 600)</script></body></html>
        """
        let site = try await Site([
            "/short": (302, ["Location": "/story"], ""),
            "/written": (200, html, "<html><body><script>location.replace('/story')</script></body></html>"),
            "/story": (200, html, story),
            "/wall": (403, html, "<html><head><title>Check</title></head><body><p>Are you a person?</p></body></html>"),
            "/paper.pdf": (200, ["Content-Type": "application/pdf"], "%PDF-1.4\n" + String(repeating: "% filler\n", count: 300)),
        ])
        // The simulator takes seconds to start its first web view, so these wait longer than the app does.
        // A redirect from the site, and one written into a page, both show the story, at its own address.
        for start in ["/story", "/short", "/written"] {
            let capture = PageCapture()
            capture.open(site.url(start))
            let loaded = await capture.page(within: 40)
            let page = try XCTUnwrap(loaded, start)
            XCTAssertEqual(page.url, site.url("/story"), start)
            XCTAssertEqual(page.title, "Loaded story")
            XCTAssertTrue(page.html?.contains("Text the page fetched after it arrived.") == true)
            XCTAssertFalse(page.html?.contains("secret-draft") == true)
            XCTAssertFalse(capture.refused)
            // Only a page that loaded at the shared address is sent as that address.
            XCTAssertEqual(page.at(site.url(start)) != nil, start == "/story", start)
        }
        // A site that answers with an error is not read, until the person has seen to it.
        let wall = PageCapture()
        wall.open(site.url("/wall"))
        let unread = await wall.page(within: 40)
        XCTAssertNil(unread)
        XCTAssertTrue(wall.refused)
        let shown = await wall.capture()
        XCTAssertEqual(shown?.title, "Check")
        // A file stays a link, and so does an address nothing answers at.
        for address in [site.url("/paper.pdf"), URL(string: "http://127.0.0.1:9/")!] {
            let capture = PageCapture()
            capture.open(address)
            let nothing = await capture.page(within: 40)
            XCTAssertNil(nothing, address.path)
            XCTAssertFalse(capture.refused)
        }
    }

    func testAPageIsSentOnlyUnderTheAddressItLoadedAt() throws {
        let page = try XCTUnwrap(SharedPage(URL(string: "https://www.example.com/story/?seen=1#top")!, title: "T", html: "<p>x</p>"))
        for same in ["https://www.example.com/story/?seen=1#top", "https://example.com/story?ref=share", "http://EXAMPLE.com/story/"] {
            let shared = URL(string: same)!
            XCTAssertEqual(page.at(shared)?.url, shared)
            XCTAssertEqual(page.at(shared)?.html, "<p>x</p>")
        }
        // Sent off to sign in, or led on from a short link: some other page.
        for other in ["https://www.example.com/login?next=/story", "https://accounts.example.com/story", "https://short.example/story"] {
            XCTAssertNil(page.at(URL(string: other)!), other)
        }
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
