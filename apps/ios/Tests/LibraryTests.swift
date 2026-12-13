import SwiftUI
import XCTest

final class LibraryTests: XCTestCase {
    @MainActor
    func testPaletteMigrationPreservesModeAndLeavesLaterSelectionsAlone() throws {
        let name = "appearance-tests-" + UUID().uuidString
        let previous = try XCTUnwrap(UserDefaults(suiteName: name))
        let shared = try XCTUnwrap(UserDefaults(suiteName: name + "-shared"))
        defer {
            previous.removePersistentDomain(forName: name)
            shared.removePersistentDomain(forName: name + "-shared")
        }
        previous.set("Dark", forKey: "appearance")
        previous.set("Paper", forKey: "readerPage")
        KeepAppearance.migrate(from: previous, to: shared)
        XCTAssertEqual(shared.string(forKey: "palette"), Palette.paper.rawValue)
        XCTAssertEqual(shared.string(forKey: "appearance"), "Dark")

        shared.set(Palette.atlantic.rawValue, forKey: "palette")
        shared.set("System", forKey: "appearance")
        KeepAppearance.migrate(from: previous, to: shared)
        XCTAssertEqual(shared.string(forKey: "palette"), Palette.atlantic.rawValue)
        XCTAssertEqual(shared.string(forKey: "appearance"), "System")

        previous.set("Plain", forKey: "readerPage")
        KeepAppearance.migrate(from: previous, to: previous)
        XCTAssertEqual(previous.string(forKey: "palette"), Palette.graphite.rawValue)
    }

    func testPaletteColorsKeepTextLegibleInBothModes() {
        func luminance(_ color: Color) -> Double {
            let value = color.resolve(in: EnvironmentValues())
            return 0.2126 * Double(value.linearRed) + 0.7152 * Double(value.linearGreen) + 0.0722 * Double(value.linearBlue)
        }
        for palette in Palette.allCases {
            for scheme in [ColorScheme.light, .dark] {
                let colors = palette.colors(scheme)
                let page = luminance(colors.page)
                if palette == .graphite && scheme == .dark {
                    XCTAssertGreaterThan(luminance(colors.ink), luminance(colors.readerInk))
                } else {
                    XCTAssertEqual(colors.ink, colors.readerInk)
                }
                for role in [colors.ink, colors.readerInk, colors.muted, colors.accent, colors.audio] {
                    let ink = luminance(role)
                    let contrast = (max(page, ink) + 0.05) / (min(page, ink) + 0.05)
                    let primary = role == colors.ink || role == colors.readerInk
                    XCTAssertGreaterThanOrEqual(contrast, primary ? 10 : 4.5, palette.rawValue)
                }
            }
        }
    }

    private let origin = URL(string: "https://library.example")!
    private let id = "12345678-1234-4234-8234-123456789abc"
    private let article = "22345678-1234-4234-8234-123456789abc"
    private static let previewOnly = #"{"error":{"code":"preview_only","message":"Only a preview was saved"}}"#
    private let info = Instance(capabilities: .init(narration: true, public_sharing: true),
                                id: String(repeating: "a", count: 32), epoch: String(repeating: "b", count: 32),
                                protocol: 1, setup_required: false, limits: .init(capture_bytes: 5242880))
    private var session: Session {
        Session(origin: origin, instance: info, libraryID: UUID(), token: "fixture",
                user: .init(id: id, email: "person@example.test"))
    }
    private var entry: Entry {
        Entry(bookmark: .init(id: id, title: "Tides", url: URL(string: "https://news.test/a|b?[x]=a+b&ref=1")!,
                              bucket: "reading", created_at: "2026-12-12T00:00:00.000Z", extraction_status: "complete"),
              article: .init(id: article, status: "complete", word_count: 360, author: "Jane", published_date: nil),
              narration: nil)
    }

    private func api(_ replies: [String], inspect: @escaping (URLRequest) -> Void = { _ in }) -> LibraryAPI {
        var remaining = replies
        let client = KeepClient(origin: origin) { request in
            inspect(request)
            guard !remaining.isEmpty else { XCTFail("Unexpected request"); throw KeepError.server }
            let text = remaining.removeFirst()
            let status = ["expired": 401, "limit": 429, "down": 503, "missing": 404, "bad": 400, "conflict": 409,
                          Self.previewOnly: 409][text] ?? 200
            let reply = HTTPURLResponse(url: request.url!, statusCode: status,
                                        httpVersion: nil, headerFields: nil)!
            return (Data(text.utf8), reply)
        }
        return LibraryAPI(session, client: client)
    }

    private func json(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }


    @MainActor
    func testOfflineWatchProgressIsPrivateAndNewerRemoteEditWins() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let original = session
        let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let local = VideoLibrary(api: LibraryAPI(original, client: offline), root: root)
        local.open()
        local.record(id, position: 95, duration: 300, watched: false)
        await local.sync().value
        local.close()
        let other = VideoLibrary(api: LibraryAPI(session, client: offline), root: root)
        other.open()
        XCTAssertEqual(other.point(id).position, 0)
        var sent = [URLRequest]()
        let client = KeepClient(origin: origin) { [id] request in
            sent.append(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            let newest = #"{"bookmark_id":"\#(id)","position":0,"duration":300,"watched":true,"sequence":7}"#
            let json = request.httpMethod == "PUT" ? #"{"applied":false,"state":\#(newest)}"# : #"{"items":[\#(newest)]}"#
            return (Data(json.utf8), response)
        }
        let restored = VideoLibrary(api: LibraryAPI(original, client: client), root: root)
        restored.open()
        XCTAssertEqual(restored.point(id).remaining, "3:25 left")
        await restored.sync().value
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent.first?.url?.path, "/api/bookmarks/\(id)/progress")
        let point = try JSONDecoder().decode(WatchPoint.self, from: XCTUnwrap(sent.first?.httpBody))
        XCTAssertEqual(point.position, 95)
        XCTAssertEqual(point.sequence, 0)
        XCTAssertTrue(restored.point(id).watched)
        XCTAssertEqual(restored.point(id).sequence, 7)
    }

    @MainActor
    func testDownloadIsExplicitAndCanBeCancelledDuringPreparation() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let prepared = expectation(description: "prepared")
        let released = expectation(description: "released")
        var calls = [String]()
        let client = KeepClient(origin: origin) { [id] request in
            calls.append(request.httpMethod!)
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            if request.httpMethod == "DELETE" {
                XCTAssertEqual(request.url?.path, "/api/downloads/" + id)
                released.fulfill()
                return (Data(), response)
            }
            let body = try JSONDecoder().decode([String: Int].self, from: XCTUnwrap(request.httpBody))
            XCTAssertEqual(body, ["quality": 720, "available": 100_000_000])
            prepared.fulfill()
            return (Data(#"{"id":"\#(id)","state":"preparing","bytes":0}"#.utf8), response)
        }
        let library = VideoLibrary(api: LibraryAPI(session, client: client), root: root)
        library.open()
        let saved = Entry(bookmark: .init(id: id, title: "Test", url: URL(string: "https://example.com/movie.mp4")!,
                                          bucket: "videos", created_at: "", extraction_status: nil, downloadable: true),
                          article: nil, narration: nil)
        library.reconcile([saved])
        XCTAssertTrue(calls.isEmpty)
        XCTAssertTrue(library.wifiOnly)
        XCTAssertEqual(library.limitGB, 5)
        library.limitGB = 0.1
        library.download(saved)
        library.download(saved)
        await fulfillment(of: [prepared], timeout: 2)
        library.cancel()
        await fulfillment(of: [released], timeout: 2)
        XCTAssertEqual(calls, ["POST", "DELETE"])
        XCTAssertEqual(library.used, 0)
        XCTAssertNil(library.local(id))
        XCTAssertNil(library.error)
    }

    func testSyncDiscardsUnstablePagesAndSkipsUnchangedLibrary() async throws {
        let server = try json(info)
        let page = try #"{"items":[\#(json(entry))],"next_cursor":"page+2"}"#
        let empty = #"{"items":[],"next_cursor":null}"#
        let v1 = #"{"revision":1}"#
        let v2 = #"{"revision":2}"#
        var requests = [URLRequest]()
        let api = api([server, v1, empty, v2, page, empty, v2, server, v2]) { requests.append($0) }
        let result = try await api.sync(after: nil)
        XCTAssertEqual(result?.revision, 2)
        XCTAssertNotNil(result?.entries.first?.savedDate)
        XCTAssertEqual(result?.entries.map(\.id), [id])
        XCTAssertEqual(requests[5].url?.query, "cursor=page%2B2")
        let unchanged = try await api.sync(after: result)
        XCTAssertNil(unchanged)
        XCTAssertEqual(requests.count, 9)
        XCTAssertEqual(requests[2].value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "Authorization"))
    }

    func testRepeatedCursorIsRejected() async throws {
        let page = try #"{"items":[\#(json(entry))],"next_cursor":"again"}"#
        let api = api([try json(info), #"{"revision":1}"#, page, page])
        do { _ = try await api.sync(after: nil); XCTFail("Expected invalid cursor") }
        catch KeepError.incompatible {}
    }

    func testRestoredServerAndRevokedTokenEndSession() async throws {
        let server = try json(info)
        for replies in [[server.replacingOccurrences(of: info.epoch, with: info.id)], [server, "expired"]] {
            do { _ = try await api(replies).sync(after: nil); XCTFail("Expected sign-in") }
            catch KeepError.signIn {}
        }
    }

    func testMutationsUseBookmarkIDAndExactCopy() async throws {
        var requests = [URLRequest]()
        let api = api(["{}", "{}", "{}", #"{"item":{"enabled":true,"share_url":"https://library.example/s/0123456789abcdef0123456789abcdef"}}"#, "{}"]) {
            requests.append($0)
        }
        try await api.rename(entry, to: "Hello")
        try await api.retry(entry)
        try await api.remove(entry)
        let link = try await api.share(entry, publish: true)
        XCTAssertEqual(link?.path, "/s/0123456789abcdef0123456789abcdef")
        try await api.revoke(entry)
        XCTAssertEqual(requests.map(\.httpMethod), ["PATCH", "POST", "DELETE", "PUT", "DELETE"])
        XCTAssertEqual(requests[2].url?.absoluteString, "https://library.example/api/bookmarks/" + id)
        let body = try JSONDecoder().decode([String: String].self, from: requests[3].httpBody!)
        XCTAssertEqual(body, ["article_id": article])
    }

    func testSetupAndPublicLinksRespectCanonicalOrigin() async throws {
        let alias = try KeepClient.server("HTTPS://WWW.Library.Example:443/")
        XCTAssertEqual(alias.absoluteString, "https://www.library.example")
        let data = try JSONEncoder().encode(info)
        for redirect in [true, false] {
            var requests = [URLRequest]()
            let client = KeepClient(origin: alias) { request in
                requests.append(request)
                let redirecting = redirect && request.url?.host == alias.host
                let reply = HTTPURLResponse(url: request.url!, statusCode: redirecting ? 302 : 200,
                    httpVersion: nil, headerFields: [redirecting ? "Location" : "Content-Location":
                        "https://library.example/api/instance"])!
                return (data, reply)
            }
            let connection = try await client.connect()
            XCTAssertEqual(connection.client.origin, origin)
            try await connection.client.redeem(email: "reader@example.test", password: "password", code: "setup")
            XCTAssertEqual(requests.map { $0.url?.host }, [alias.host, origin.host, origin.host])
            XCTAssertEqual(requests.map(\.httpMethod), ["GET", "GET", "POST"])
            XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "Origin"), origin.absoluteString)
            XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == nil })
        }

        let path = "/s/" + String(repeating: "a", count: 32)
        for host in ["LIBRARY.EXAMPLE:443", "www.library.example", "library.example"] {
            let response = #"{"item":{"enabled":true,"share_url":"https://\#(host)\#(path)"}}"#
            let link = try await api([response]).share(entry, publish: true)
            XCTAssertEqual(link?.path, path)
            XCTAssertEqual(link?.host, host.lowercased().split(separator: ":").first.map(String.init))
        }
    }

    func testRefusesUnsafeAliasAndCanRevokeEvenIfLinkIsInvalid() async throws {
        let client = KeepClient(origin: origin)
        for address in ["https://library.example.evil.test", "https://www.library.example:4433",
                        "http://library.example", "https://person@library.example", "https://library.example/sub"] {
            XCTAssertThrowsError(try client.serverFor(URL(string: address + "/api/instance")!, path: "/api/instance"))
        }
        var requests = [URLRequest]()
        let api = api([#"{"item":{"enabled":true,"share_url":"https://elsewhere.test/s/0123456789abcdef0123456789abcdef"}}"#, ""]) {
            requests.append($0)
        }
        do { _ = try await api.share(entry, publish: true); XCTFail("Unexpected public link") }
        catch KeepError.invalidShare {}
        try await api.revoke(entry)
        XCTAssertEqual(requests.map(\.httpMethod), ["PUT", "DELETE"])
        XCTAssertTrue(requests.allSatisfy { $0.url?.host == origin.host })
    }

    func testRejectedShareExplainsWhatToShare() async throws {
        let page = SharedPage(entry.bookmark.url, html: "<p>Read me</p>")!
        do { _ = try await api(["bad"]).client.save(page, token: "fixture"); XCTFail("Unexpected save") }
        catch KeepError.rejectedLink {}
    }

    private func replying404(_ body: String) -> KeepClient {
        KeepClient(origin: origin) { request in
            (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!)
        }
    }

    func testListedReaderLinkIsOfferedOnlyForThisServer() throws {
        let path = "/s/" + String(repeating: "a", count: 32)
        let listed = #"{"bookmark":{"id":"\#(id)","title":"Tides","url":"https://news.test/a","bucket":"reading","created_at":"2026-12-12T00:00:00.000Z","extraction_status":"complete","share_url":"https://library.example\#(path)"},"article":{"id":"\#(article)","status":"complete","word_count":40,"author":null,"published_date":null,"preview":true},"narration":null}"#
        let shared = try JSONDecoder().decode(Entry.self, from: Data(listed.utf8))
        XCTAssertTrue(shared.shared)
        XCTAssertTrue(shared.preview)
        XCTAssertEqual(api([]).readerLink(shared)?.absoluteString, "https://library.example" + path)
        XCTAssertFalse(entry.shared)
        XCTAssertFalse(entry.preview)
        XCTAssertNil(api([]).readerLink(entry))

        // A link to another host is never offered, but Stop sharing still is.
        let foreign = Entry(bookmark: .init(id: id, title: "Tides", url: URL(string: "https://news.test/a")!,
                                            bucket: "reading", created_at: "2026-12-12T00:00:00.000Z",
                                            extraction_status: "complete",
                                            share_url: URL(string: "https://elsewhere.test" + path)),
                            article: entry.article, narration: nil)
        XCTAssertTrue(foreign.shared)
        XCTAssertNil(api([]).readerLink(foreign))
    }

    func testPreviewCopyIsNotPublished() async throws {
        do { _ = try await api([Self.previewOnly]).share(entry, publish: true); XCTFail("Unexpected public link") }
        catch KeepError.previewOnly {}
        do { _ = try await api(["conflict"]).share(entry, publish: true); XCTFail("Unexpected public link") }
        catch KeepError.changed {}
    }

    func testOfflineSavesWaitAndThenSendInOrder() async throws {
        let outbox = Outbox(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        defer { outbox.clear() }
        let other = Session(origin: origin, instance: info, libraryID: UUID(), token: "other",
                            user: .init(id: article, email: "other@example.test"))
        try outbox.add(SharedPage(URL(string: "https://news.test/first")!, title: "First", html: "<p>One</p>")!,
                       for: session)
        try outbox.add(SharedPage(URL(string: "https://news.test/elsewhere")!)!, for: other)
        try outbox.add(SharedPage(URL(string: "https://news.test/second")!, title: "Second")!, for: session)
        XCTAssertEqual(outbox.items().map(\.url.path), ["/first", "/elsewhere", "/second"])
        XCTAssertEqual(outbox.items().first?.html, "<p>One</p>")

        // Still offline, or the server is down: nothing is sent and nothing is lost.
        let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        for client in [offline, api(["down"]).client] {
            let result = await outbox.deliver(as: session, client: client)
            XCTAssertEqual(result.waiting, 2)
            XCTAssertEqual(result.refused, [])
        }
        // Another account's save is never sent.
        XCTAssertEqual(outbox.items().map(\.url.path), ["/first", "/second"])

        var requests = [URLRequest]()
        let queued = #"{"item":{"bookmark":{"id":"b"},"article":null},"outcome":"queued"}"#
        let online = await outbox.deliver(as: session, client: api(["bad", queued]) { requests.append($0) }.client)
        XCTAssertEqual(online.waiting, 0)
        XCTAssertEqual(online.refused, ["First"])
        XCTAssertEqual(try requests.map { try JSONDecoder().decode([String: String].self, from: $0.httpBody!)["url"] },
                       ["https://news.test/first", "https://news.test/second"])
        XCTAssertTrue(outbox.items().isEmpty)
    }

    func testConnectExplainsAnAddressWithoutURLKeep() async throws {
        do { _ = try await replying404("404 Not Found").connect(); XCTFail("Expected no server") }
        catch KeepError.noServer {}
    }

    func testDeletingAGoneSaveSucceedsButAMissingRouteStillFails() async throws {
        let gone = #"{"error":{"code":"not_found","message":"Bookmark not found"}}"#
        try await LibraryAPI(session, client: replying404(gone)).remove(entry)
        // An older server without the delete route must not look like a successful delete.
        do { try await LibraryAPI(session, client: replying404("404 Not Found")).remove(entry); XCTFail("Expected failure") }
        catch KeepError.unavailable {}
        // Other requests still report a missing copy.
        do { _ = try await LibraryAPI(session, client: replying404(gone)).body(article); XCTFail("Expected failure") }
        catch KeepError.unavailable {}
    }

    @MainActor
    func testBrokenDownloadDoesNotBlockLaterCopiesOrRepeatOnPoll() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let first = try json(entry)
        let other = UUID().uuidString
        let second = first.replacingOccurrences(of: id, with: UUID().uuidString)
            .replacingOccurrences(of: article, with: other)
        let page = #"{"items":[\#(first),\#(second)],"next_cursor":null}"#
        let server = try json(info)
        let version = #"{"revision":1}"#
        var bodies = [String]()
        let api = api([server, version, page, version, "missing", "good", server, version, server, version, "fixed"]) {
            if let url = $0.url, url.lastPathComponent == "body" {
                bodies.append(url.deletingLastPathComponent().lastPathComponent)
            }
        }
        let library = Library(api.session, client: api.client, root: root)
        library.policy = .recent
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(library.articles, [other])
        XCTAssertNotNil(library.downloadError)
        XCTAssertNil(library.issue)
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(bodies, [article, other])
        await library.refresh(retryDownloads: true)
        await library.downloads?.value
        XCTAssertEqual(bodies, [article, other, article])
        XCTAssertNil(library.downloadError)
        XCTAssertEqual(library.articles, [article, other])
        try await library.close()
    }

    @MainActor
    func testSyncOutagesKeepLibraryAndRecoverWithoutAlerts() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let server = try json(info)
        let version = #"{"revision":1}"#
        let api = api([server, version, #"{"items":[],"next_cursor":null}"#, version, "down",
                       "<html>Captive portal</html>", "limit", server, version, server, "expired"])
        let library = Library(api.session, client: api.client, root: root)
        await library.refresh()
        for _ in 0..<3 {
            await library.refresh()
            XCTAssertNotNil(library.syncProblem)
            XCTAssertNil(library.issue)
            XCTAssertFalse(library.expired)
            XCTAssertEqual(library.snapshot?.revision, 1)
        }
        await library.refresh()
        XCTAssertNil(library.syncProblem)
        await library.refresh()
        XCTAssertTrue(library.expired)
        try await library.close()
    }

    func testUnreadableSignInPurgesAllDetachedLibraries() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let manager = FileManager.default
        defer { try? manager.removeItem(at: root) }
        let current = session
        for account in [current.libraryID, UUID()] {
            let directory = root.appending(path: account.uuidString)
            try manager.createDirectory(at: directory, withIntermediateDirectories: true)
            for file in ["index", "a.html", "b.mp3"] { try Data("private".utf8).write(to: directory.appending(path: file)) }
        }
        _ = try await LibraryFiles.restoreSession(root: root) { current }
        XCTAssertEqual(try manager.contentsOfDirectory(atPath: root.path), [current.libraryID.uuidString])
        do {
            _ = try await LibraryFiles.restoreSession(root: root) { throw KeepError.storage }
            XCTFail("Expected Keychain error")
        } catch KeepError.storage {}
        XCTAssertEqual(try manager.contentsOfDirectory(atPath: root.path), [])
    }

    func testUnusableCredentialCanOnlyLogOut() async throws {
        let data = Data(#"{"origin":"https://library.example","token":"fixture","user":{"email":"reader@example.test"}}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(Session.self, from: data))
        for status in [204, 401, 503] {
            do {
                try await SessionStore.revokeUnusable(data) { request in
                    XCTAssertEqual(request.url?.absoluteString, "https://library.example/api/auth/logout")
                    XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
                    XCTAssertEqual(request.httpMethod, "POST")
                    return (Data(), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
                }
                XCTAssertNotEqual(status, 503)
            } catch KeepError.server { XCTAssertEqual(status, 503) }
        }
    }

    func testReadRequiresReachingBottomEvenWhenLastBlockIsVisible() {
        XCTAssertEqual(ReadingPlace(block: 1, count: 1, atEnd: false).fraction, 0)
        XCTAssertLessThan(ReadingPlace(block: 1000, count: 1000, atEnd: false).fraction, 1)
        XCTAssertEqual(ReadingPlace(block: -1, count: 2, atEnd: true).fraction, 1)
    }

    func testLinkHintsInDownloadedArticles() throws {
        let html = """
            <p>See <a href="/docs"><code>mode</code>\u{2060}<span>(opens in a new window)</span></a>,
            then <a href="/more">the notes <span>[opens in new tab]</span></a>.</p>
            <p>Keep (opens in a new window), <a href="/only">(opens in a new tab)</a>
            and <a href="/code"><code>example (opens in a new window)</code></a>.</p>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map { String($0.text.characters) }, [
            "See mode, then the notes.",
            "Keep (opens in a new window), (opens in a new tab) and example (opens in a new window)."
        ])
        XCTAssertTrue(blocks[0].text.runs.contains {
            $0.link == origin.appending(path: "docs") && $0.inlinePresentationIntent == .code
        })
    }

    func testNativeTextAndSafeLinks() throws {
        let html = """
            <h2>Notes &amp; news</h2><p>Keep <strong>this</strong> <a href="/news">story</a><br>é🗞</p>
            <blockquote><p>Words</p></blockquote><script>ignored</script><iframe>ignored</iframe>
            <ol><li><p>First</p></li><li>Second</li></ol><pre>  hello\n  world</pre>
            <a href="javascript:bad()">unsafe</a><img src="https://img.example/a" alt="Image" width="1200" height="800">
            <img src="file:///bad"><hr>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map { String($0.text.characters) },
                       ["Notes & news", "Keep this story\né🗞", "Words", "1. First", "2. Second",
                        "  hello\n  world", "unsafe", "", ""])
        XCTAssertEqual(blocks[0].kind, .heading(2))
        XCTAssertEqual(blocks[2].kind, .quote)
        XCTAssertEqual(blocks[5].kind, .code)
        XCTAssertEqual(blocks[7].kind, .image(URL(string: "https://img.example/a")!, "Image", CGSize(width: 1200, height: 800)))
        XCTAssertEqual(blocks.flatMap { $0.text.runs.compactMap(\.link) }, [origin.appending(path: "news")])
        XCTAssertTrue(blocks[1].text.runs.contains { $0.inlinePresentationIntent == .stronglyEmphasized })
    }

    @MainActor func testPhotosAreCheckedAndStayWithDownloadedArticles() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let current = session
        let files = LibraryFiles(id: current.libraryID, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Story</p>".utf8), id: article)

        let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")!
        var fetched = [URLRequest]()
        let library = Library(current, client: KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) },
                              root: root, outbox: nil) { request in
            fetched.append(request)
            let body = request.url?.lastPathComponent == "photo.png" ? png : Data("<html>Not found</html>".utf8)
            return (body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        await library.refresh()
        XCTAssertEqual(library.articles, [article])

        let photo = URL(string: "https://img.example/photo.png")!
        let first = try await library.photo(photo, article: article, prefetch: true)
        XCTAssertEqual(first, png)
        XCTAssertEqual(fetched.first?.allowsConstrainedNetworkAccess, false)
        XCTAssertNil(fetched.first?.value(forHTTPHeaderField: "Cookie"))
        let again = try await library.photo(photo, article: article)
        XCTAssertEqual(again, png)
        XCTAssertEqual(fetched.count, 1, "The second read comes from the phone")
        do { _ = try await library.photo(URL(string: "https://img.example/gone")!, article: article); XCTFail("Kept a page as a photo") }
        catch KeepError.unavailable {}

        let folder = root.appending(path: current.libraryID.uuidString).appending(path: article + ".photos")
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.path))
        try await files.install(.init(revision: 2, entries: [], capabilities: info.capabilities))
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path), "Photos go with their article")
        try await library.close()
    }

    @MainActor func testRecentArticlesArePreparedToOpenComplete() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let current = session
        let elsewhere = Entry(bookmark: .init(id: "32345678-1234-4234-8234-123456789abc", title: "Elsewhere",
                                              url: URL(string: "https://news.test/b")!, bucket: "reading",
                                              created_at: "2026-12-12T00:00:00.000Z", extraction_status: "complete"),
                              article: .init(id: "42345678-1234-4234-8234-123456789abc", status: "complete",
                                             word_count: 10, author: nil, published_date: nil),
                              narration: nil)
        let files = LibraryFiles(id: current.libraryID, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry, elsewhere], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Story</p>".utf8), id: article)
        let library = Library(current, client: KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) },
                              root: root, outbox: nil)
        await library.refresh()
        await library.warm(entry)
        await library.warm(elsewhere)
        XCTAssertEqual(library.layout(article)?.map { String($0.text.characters) }, ["Story"])
        XCTAssertNil(library.layout(elsewhere.readable!.id), "Only a downloaded copy is prepared")

        let block = ArticleBlock(id: 0, kind: .paragraph, text: AttributedString("Other"))
        for index in 0..<12 { library.keepLayout([block], for: String(index)) }
        XCTAssertNil(library.layout(article), "Only the latest twelve are kept")
        XCTAssertNotNil(library.layout("11"))
        try await library.close()
    }

    func testOfflineLaunchReplacementAndSignOut() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = UUID()
        let files = LibraryFiles(id: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        let data = Data("private".utf8)
        try await files.saveArticle(data, id: article)
        let place = ReadingPlace(block: 3, count: 15, atEnd: false)
        try await files.savePlaces([article: place])
        let reopened = LibraryFiles(id: account, root: root)
        let local = try await reopened.open()
        XCTAssertEqual(local.articles, [article])
        XCTAssertEqual(local.places[article], place)
        let copy = await reopened.article(article)
        XCTAssertEqual(copy, data)
        let other = LibraryFiles(id: UUID(), root: root)
        let otherLocal = try await other.open()
        XCTAssertTrue(otherLocal.articles.isEmpty)
        XCTAssertNil(otherLocal.snapshot)
        try await reopened.install(.init(revision: 2, entries: [], capabilities: info.capabilities))
        let pruned = try await reopened.open()
        XCTAssertTrue(pruned.articles.isEmpty)
        try await reopened.close()
        do { try await reopened.saveArticle(data, id: article); XCTFail("Recreated deleted library") }
        catch is CancellationError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appending(path: account.uuidString).path))
    }

    func testRecordingIntegrity() throws {
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        let recording = Entry.Recording(id: id, article_id: article, byte_size: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        try Data("abc".utf8).write(to: file)
        try LibraryFiles.verify(file, recording)
        for corrupt in ["abd", "ab"] {
            try Data(corrupt.utf8).write(to: file)
            XCTAssertThrowsError(try LibraryFiles.verify(file, recording))
        }
    }
}
