import XCTest

final class LibraryTests: XCTestCase {
    private let origin = URL(string: "https://library.example")!
    private let id = "12345678-1234-4234-8234-123456789abc"
    private let article = "22345678-1234-4234-8234-123456789abc"
    private let info = Instance(capabilities: .init(narration: true, public_sharing: true),
                                id: String(repeating: "a", count: 32), epoch: String(repeating: "b", count: 32),
                                protocol: 1, setup_required: false, limits: .init(capture_bytes: 5242880))
    private var session: Session {
        Session(origin: origin, instance: info, libraryID: UUID(), token: "fixture",
                user: .init(id: id, email: "person@example.test"))
    }
    private var entry: Entry {
        Entry(bookmark: .init(id: id, title: "Tides", url: URL(string: "https://news.test/?q=a+b&ref=1")!,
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
            let reply = HTTPURLResponse(url: request.url!, statusCode: text == "expired" ? 401 : 200,
                                        httpVersion: nil, headerFields: nil)!
            return (Data(text.utf8), reply)
        }
        return LibraryAPI(session, client: client)
    }

    private func json(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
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

    func testMutationsPreserveExactURLAndCopy() async throws {
        var requests = [URLRequest]()
        let api = api(["{}", "{}", "{}", #"{"item":{"share_url":"https://library.example/s/123"}}"#, "{}"]) {
            requests.append($0)
        }
        try await api.rename(entry, to: "Hello")
        try await api.retry(entry)
        try await api.remove(entry)
        let link = try await api.share(entry, publish: true)
        XCTAssertEqual(link?.path, "/s/123")
        try await api.revoke(entry)
        XCTAssertEqual(requests.map(\.httpMethod), ["PATCH", "POST", "DELETE", "PUT", "DELETE"])
        XCTAssertTrue(requests[2].url!.absoluteString.contains("a%2Bb%26ref"))
        let body = try JSONDecoder().decode([String: String].self, from: requests[3].httpBody!)
        XCTAssertEqual(body, ["article_id": article])
    }

    func testNativeTextAndSafeLinks() throws {
        let html = """
            <h2>Notes &amp; news</h2><p>Keep <strong>this</strong> <a href="/news">story</a><br>é🗞</p>
            <blockquote><p>Words</p></blockquote><script>ignored</script><iframe>ignored</iframe>
            <ol><li><p>First</p></li><li>Second</li></ol><pre>  hello\n  world</pre>
            <a href="javascript:bad()">unsafe</a><img src="https://img.example/a" alt="Image">
            <img src="file:///bad"><hr>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map { String($0.text.characters) },
                       ["Notes & news", "Keep this story\né🗞", "Words", "1. First", "2. Second",
                        "  hello\n  world", "unsafe", "", ""])
        XCTAssertEqual(blocks[0].kind, .heading(2))
        XCTAssertEqual(blocks[2].kind, .quote)
        XCTAssertEqual(blocks[5].kind, .code)
        XCTAssertEqual(blocks[7].kind, .image(URL(string: "https://img.example/a")!, "Image"))
        XCTAssertEqual(blocks.flatMap { $0.text.runs.compactMap(\.link) }, [origin.appending(path: "news")])
        XCTAssertTrue(blocks[1].text.runs.contains { $0.inlinePresentationIntent == .stronglyEmphasized })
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
        let place = ReadingPlace(block: 3, fraction: 0.2)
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
