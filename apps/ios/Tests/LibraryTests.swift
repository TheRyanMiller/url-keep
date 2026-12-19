import AVFoundation
import CryptoKit
import MediaPlayer
import SwiftUI
import XCTest

final class LibraryTests: XCTestCase {
    func testPlaybackTimeUsesTheSameClockForArticlesAndVideo() {
        XCTAssertEqual(TimeInterval.infinity.playbackTime, "0:00")
        XCTAssertEqual(TimeInterval.nan.spokenTime, TimeInterval.zero.spokenTime)
        XCTAssertEqual(TimeInterval(-0.2).playbackTime, "0:00")
        XCTAssertEqual(TimeInterval(3599.9).playbackTime, "59:59")
        XCTAssertEqual(TimeInterval(3600).playbackTime, "1:00:00")
        let video = WatchPoint(bookmark_id: "clip", position: 12, duration: 3735)
        XCTAssertEqual(video.remaining, "1:02:03 left")
    }

    func testPaletteColorsKeepTextLegibleInBothModes() {
        func luminance(_ color: Color) -> Double {
            let value = color.resolve(in: EnvironmentValues())
            return 0.2126 * Double(value.linearRed) + 0.7152 * Double(value.linearGreen) + 0.0722 * Double(value.linearBlue)
        }
        func contrast(_ one: Color, _ other: Color) -> Double {
            let pair = [luminance(one), luminance(other)].sorted()
            return (pair[1] + 0.05) / (pair[0] + 0.05)
        }
        for palette in Palette.allCases {
            for scheme in [ColorScheme.light, .dark] {
                let colors = palette.colors(scheme)
                let name = "\(palette.rawValue) \(scheme)"
                // Titles and article text stand well clear of the page.
                XCTAssertGreaterThanOrEqual(contrast(colors.ink, colors.page), 10, name)
                XCTAssertGreaterThanOrEqual(contrast(colors.readerInk, colors.page), 10, name)
                XCTAssertGreaterThan(contrast(colors.ink, colors.page), contrast(colors.readerInk, colors.page), name)
                // Every strength of text reads on every surface it is drawn on.
                for surface in [colors.page, colors.raised, colors.sunken] {
                    for role in [colors.muted, colors.faint, colors.accent] {
                        XCTAssertGreaterThanOrEqual(contrast(role, surface), 4.5, name)
                    }
                }
                XCTAssertGreaterThan(contrast(colors.muted, colors.page), contrast(colors.faint, colors.page), name)
                XCTAssertGreaterThanOrEqual(contrast(colors.onAccent, colors.accent), 4.5, name)
            }
        }
    }

    func testSavedItemsFallUnderTheDayTheyWereSaved() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        func day(_ text: String) throws -> Date { try Date(text, strategy: .iso8601) }
        let now = try day("2026-12-17T23:30:00Z")
        func title(_ text: String) throws -> String { SavedGroup.title(try day(text), now: now, calendar: calendar) }
        // Days are the reader's own: half past six in the evening in New York is still the 17th.
        XCTAssertEqual(try title("2026-12-17T05:10:00Z"), "Today")
        XCTAssertEqual(try title("2026-12-17T04:50:00Z"), "Yesterday")
        XCTAssertEqual(try title("2026-12-16T15:00:00Z"), "Yesterday")
        XCTAssertEqual(try title("2026-12-15T15:00:00Z"), "This week")
        XCTAssertEqual(try title("2026-12-11T15:00:00Z"), "This week")
        XCTAssertEqual(try title("2026-12-10T15:00:00Z"), "December")
        XCTAssertEqual(try title("2026-11-28T15:00:00Z"), "November")
        XCTAssertEqual(try title("2025-10-02T15:00:00Z"), "October 2025")
        // A clock that is behind never files a save under a day that hasn't come.
        XCTAssertEqual(try title("2026-12-19T15:00:00Z"), "Today")
    }

    private let origin = URL(string: "https://library.example")!
    private let id = "12345678-1234-4234-8234-123456789abc"
    private let article = "22345678-1234-4234-8234-123456789abc"
    private let info = Instance(capabilities: .init(narration: true, public_sharing: true, x_threads: true),
                                id: String(repeating: "a", count: 32), epoch: String(repeating: "b", count: 32),
                                protocol: 1, setup_required: false, limits: .init(capture_bytes: 5242880))
    private var session: Session {
        Session(origin: origin, instance: info, libraryID: UUID(), token: "fixture",
                user: .init(id: id, email: "person@example.test"))
    }
    private var entry: Entry {
        Entry(bookmark: .init(id: id, title: "Tides", url: URL(string: "https://news.test/a|b?[x]=a+b&ref=1")!,
                              bucket: "reading", created_at: "2026-12-12T00:00:00.000Z", extraction_status: "complete",
                              share_url: nil),
              article: .init(id: article, status: "complete", word_count: 360, author: "Jane", published_date: nil,
                             preview: false),
              narration: nil)
    }

    private func api(_ replies: [String], inspect: @escaping (URLRequest) -> Void = { _ in }) -> LibraryAPI {
        var remaining = replies
        let client = KeepClient(origin: origin) { request in
            inspect(request)
            guard !remaining.isEmpty else { XCTFail("Unexpected request"); throw KeepError.server }
            let text = remaining.removeFirst()
            let status = ["expired": 401, "limit": 429, "down": 503, "missing": 404,
                          "conflict": 409, "large": 413][text] ?? 200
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
        try local.close()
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
    func testExpiryKeepsOnlyUnsentWatchProgressForTheSameAccount() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let other = UUID().uuidString
        let history = #"{"items":[{"bookmark_id":"\#(other)","position":25,"duration":300,"watched":false,"sequence":7}]}"#
        let account = session
        let local = Library(account, client: api([history, "expired"]).client, root: root, outbox: nil)
        local.videos.open()
        await local.videos.sync().value
        XCTAssertEqual(local.videos.point(other).position, 25)
        local.videos.toggle(id)
        await Task.yield()
        try await local.close(keepEdits: true)
        _ = try await LibraryFiles.restoreSession(root: root) { nil }

        let different = Session(origin: origin, instance: info, libraryID: UUID(), token: "other",
                                user: .init(id: "other", email: "other@example.test"))
        let stranger = Library(different, root: root, outbox: nil)
        stranger.videos.open()
        XCTAssertFalse(stranger.videos.point(id).watched)
        try await stranger.close()

        var requests = [URLRequest]()
        let sent = #"{"applied":true,"state":{"bookmark_id":"\#(id)","position":0,"duration":0,"watched":true,"sequence":8}}"#
        let online = Library(session, client: api([sent, history]) { requests.append($0) }.client, root: root, outbox: nil)
        online.videos.open()
        XCTAssertTrue(online.videos.point(id).watched)
        XCTAssertEqual(online.videos.point(other).position, 0)
        await online.videos.sync().value
        XCTAssertEqual(requests.map(\.httpMethod), ["PUT", "GET"])
        XCTAssertEqual(requests.last?.url?.query, "after=0")
        XCTAssertEqual(online.videos.point(other).position, 25)
        try await online.close()
    }

    func testSmallSyncMergesAddedEditedAndRemovedItemsWithoutPaging() async throws {
        func copy(_ date: String) throws -> Entry {
            let text = try json(entry).replacingOccurrences(of: id, with: UUID().uuidString)
                .replacingOccurrences(of: article, with: UUID().uuidString)
                .replacingOccurrences(of: entry.bookmark.created_at, with: date)
            return try JSONDecoder().decode(Entry.self, from: Data(text.utf8))
        }
        let removed = try copy("2026-12-07T00:00:00.000Z")
        let unchanged = try copy("2026-12-08T00:00:00.000Z")
        let newest = try copy("2026-12-14T00:00:00.000Z")
        var renamed = entry
        renamed.bookmark.title = "Changed elsewhere"
        let before = LibrarySnapshot(revision: 10, entries: [entry, unchanged, removed], capabilities: info.capabilities)
        let changes = #"{"since":10,"items":[\#(try json(renamed)),\#(try json(newest))],"removed":["\#(removed.id)"]}"#
        var requests = [URLRequest]()
        let connection = api([try json(info), #"{"revision":15,"changes":\#(changes)}"#]) { requests.append($0) }
        let next = try await connection.sync(after: before)
        XCTAssertEqual(next?.entries.map(\.id), [newest.id, id, unchanged.id])
        XCTAssertEqual(next?.entries[1].title, "Changed elsewhere")
        XCTAssertEqual(next?.revision, 15)
        XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests.last?.url?.query, "since=10")
    }

    func testSyncIgnoresChangesBasedOnTheWrongSnapshot() async throws {
        let before = LibrarySnapshot(revision: 2, entries: [entry], capabilities: info.capabilities)
        let changes = #"{"revision":4,"changes":{"since":3,"items":[],"removed":["\#(id)"]}}"#
        let page = #"{"revision":4,"items":[\#(try json(entry))],"next_cursor":null}"#
        let connection = api([try json(info), changes, page])
        let next = try await connection.sync(after: before)
        XCTAssertEqual(next?.entries.map(\.id), [id])
        XCTAssertEqual(next?.revision, 4)
    }

    func testSyncDiscardsUnstablePagesAndSkipsUnchangedLibrary() async throws {
        let server = try json(info)
        let page = try #"{"revision":2,"items":[\#(json(entry))],"next_cursor":"page+2"}"#
        let empty = #"{"revision":2,"items":[],"next_cursor":null}"#
        let v1 = #"{"revision":1}"#
        let v2 = #"{"revision":2}"#
        var requests = [URLRequest]()
        let api = api([server, v1, empty, page, empty, server, v2]) { requests.append($0) }
        let result = try await api.sync(after: nil)
        XCTAssertEqual(result?.revision, 2)
        XCTAssertNotNil(result?.entries.first?.savedDate)
        XCTAssertEqual(result?.entries.map(\.id), [id])
        XCTAssertEqual(requests[4].url?.query, "cursor=page%2B2")
        let unchanged = try await api.sync(after: result)
        XCTAssertNil(unchanged)
        XCTAssertEqual(requests.count, 7)
        XCTAssertEqual(requests[2].value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "Authorization"))
    }

    func testChangedManifestStampRestartsImmediatelyWithoutMixingRowsOrRecheckingAStablePass() async throws {
        let page = #"{"revision":1,"items":[\#(try json(entry))],"next_cursor":"next"}"#
        let changed = #"{"revision":2,"items":[],"next_cursor":null}"#
        var requests = [URLRequest]()
        let client = api([try json(info), #"{"revision":1}"#, page, changed, changed]) { requests.append($0) }
        let result = try await client.sync(after: nil)
        XCTAssertEqual(result?.revision, 2)
        XCTAssertEqual(result?.entries.count, 0)
        XCTAssertEqual(requests.map { $0.url?.lastPathComponent }, ["instance", "revision", "manifest", "manifest", "manifest"])
        XCTAssertEqual(requests[3].url?.query, "cursor=next")
        XCTAssertNil(requests[4].url?.query)
    }

    func testRepeatedCursorIsRejected() async throws {
        let page = try #"{"revision":1,"items":[\#(json(entry))],"next_cursor":"again"}"#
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

    @MainActor func testSharingSurvivesFailedRefreshAndRelaunch() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let current = session
        let files = LibraryFiles(session: current, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("saved".utf8), id: article)
        try await files.finishPhotos(article)
        let live = #"{"item":{"enabled":true,"share_url":"https://library.example/s/0123456789abcdef0123456789abcdef"}}"#
        let client = api([try json(info), #"{"revision":1}"#, live, "down", "{}", "down"]).client
        let library = Library(current, client: client, root: root, outbox: nil)
        await library.refresh()
        let link = try await library.publish(entry)
        XCTAssertEqual(library.entries.first?.bookmark.share_url, link)
        await library.refresh()
        XCTAssertNotNil(library.syncProblem)
        XCTAssertTrue(try XCTUnwrap(library.entries.first).shared)
        let published = try await files.open().snapshot
        XCTAssertEqual(published?.entries.first?.bookmark.share_url, link)
        XCTAssertNil(published?.revision)

        try await library.revoke(try XCTUnwrap(library.entries.first))
        await library.refresh()
        XCTAssertNotNil(library.syncProblem)
        XCTAssertFalse(try XCTUnwrap(library.entries.first).shared)
        let revoked = try await files.open().snapshot
        XCTAssertEqual(revoked?.entries.first?.shared, false)
        try await library.close()
    }

    func testSavedPreviewKeepsItsPhotoAndProse() throws {
        let html = """
        <p>A <strong>real</strong> opening paragraph.</p>
        <figure><img src="https://news.test/ferry.jpg" alt="The ferry"><figcaption>The crossing</figcaption></figure>
        <p>The remaining text.</p>
        <blockquote>Subscribe to keep reading.</blockquote>
        """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        let sample = ArticlePreview(blocks)
        XCTAssertEqual(sample.photo?.kind, .image(URL(string: "https://news.test/ferry.jpg")!, "The ferry", nil))
        XCTAssertEqual(String(try XCTUnwrap(sample.excerpt).text.characters), "A real opening paragraph.")
        XCTAssertEqual(sample.remaining.map { String($0.text.characters) },
                       ["The crossing", "The remaining text.", "Subscribe to keep reading."])
    }

    @MainActor
    func testReaderUpgradePreservesItsBookmarkAndVersionAcrossOfflineRetry() async throws {
        let current = session
        let outbox = newOutbox()
        let preview = Entry(bookmark: entry.bookmark,
                            article: .init(id: article, status: "complete", word_count: 40, author: nil,
                                           published_date: nil, preview: true), narration: nil)
        let client = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let library = Library(current, client: client, root: outbox.folder, outbox: outbox)
        do {
            _ = try await library.upgrade(preview, with: page("login"))
            XCTFail("A different page cannot upgrade this article")
        } catch KeepError.changed {}
        let loaded = try XCTUnwrap(SharedPage(preview.bookmark.url, html: "<p>Full story</p>"))
        let result = try await library.upgrade(preview, with: loaded)
        XCTAssertEqual(result, .waiting)
        XCTAssertEqual(library.unsent.count, 1)
        XCTAssertNil(library.unsent.first?.claimed)
        var requests = [URLRequest]()
        let online = api([saved("captured", copy: "next", bookmark: id)]) { requests.append($0) }
        let sent = await outbox.deliver(as: current, client: online.client)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(requests.count, 1)
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.url?.path, "/api/bookmarks/\(id)/capture")
        XCTAssertEqual(request.url?.query, "full=1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-URL-Keep-Base"), article)
        XCTAssertEqual(request.httpBody, Data("<p>Full story</p>".utf8))
    }

    func testPossiblePreviewCanBePublishedButAChangedCopyCannot() async throws {
        let preview = Entry(bookmark: entry.bookmark,
                            article: .init(id: article, status: "complete", word_count: 40, author: nil,
                                           published_date: nil, preview: true),
                            narration: nil)
        let live = #"{"item":{"enabled":true,"share_url":"https://library.example/s/0123456789abcdef0123456789abcdef"}}"#
        let link = try await api([live]).share(preview, publish: true)
        XCTAssertEqual(link?.path, "/s/0123456789abcdef0123456789abcdef")
        do { _ = try await api(["conflict"]).share(entry, publish: true); XCTFail("Unexpected public link") }
        catch KeepError.changed {}
    }

    private func newOutbox() -> Outbox {
        let outbox = Outbox(folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
        addTeardownBlock { try? FileManager.default.removeItem(at: outbox.folder) }
        return outbox
    }

    private func page(_ name: String, html: String? = "<p>Page</p>") -> SharedPage {
        SharedPage(URL(string: "https://news.test/" + name)!, title: name, html: html)!
    }

    // A server answer about a bookmark and the complete copy it holds, if any.
    private func saved(_ outcome: String, copy: String? = nil, bookmark: String = "b") -> String {
        let article = copy.map { #"{"id":"\#($0)","status":"complete","preview":false}"# } ?? "null"
        return #"{"item":{"bookmark":{"id":"\#(bookmark)"},"article":\#(article)},"outcome":"\#(outcome)"}"#
    }

    private func shorter(bookmark: String, copy: String) -> String {
        #"{"item":{"bookmark":{"id":"\#(bookmark)"},"article":{"id":"\#(copy)","status":"complete","preview":false}},"outcome":"review","review":{"text":"teaser","saved_chars":900,"approval":"proof"}}"#
    }

    func testRetrySendsOnlyTheCopyRecordedWithThePage() async throws {
        let outbox = newOutbox()
        // The first request reached the server, so the bookmark and the copy it had are on record.
        try outbox.add(page("known"), for: session, bookmark: "b", base: "old")
        var requests = [URLRequest]()
        var sent = await outbox.deliver(as: session, client: api([saved("captured", copy: "new")]) { requests.append($0) }.client)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(requests.map { $0.httpMethod! + " " + $0.url!.path }, ["PUT /api/bookmarks/b/capture"])
        XCTAssertEqual(requests[0].value(forHTTPHeaderField: "X-URL-Keep-Base"), "old")
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "X-URL-Keep-Replace"))
        var left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)

        // Nothing reached the server. The bookmark is found now, but the copy it holds may be
        // newer than the page, so it is never named and the page can't replace it.
        try outbox.add(page("unknown"), for: session)
        requests = []
        sent = await outbox.deliver(as: session, client: api([saved("preserved", copy: "newer"), saved("stale", copy: "newer")]) {
            requests.append($0)
        }.client)
        XCTAssertEqual(sent, 0)
        XCTAssertEqual(requests.map(\.httpMethod), ["POST", "PUT"])
        XCTAssertNil(requests[1].value(forHTTPHeaderField: "X-URL-Keep-Base"))
        left = await outbox.items(for: session)
        XCTAssertEqual(left.map(\.held), [.conflict])
        XCTAssertEqual(left.first?.html, "<p>Page</p>")
        XCTAssertEqual(left.first?.bookmark, "b")
        XCTAssertNil(left.first?.base)

        // A held page waits for the user. The automatic sender makes no request for it.
        sent = await outbox.deliver(as: session, client: api([]).client)
        XCTAssertEqual(sent, 0)
    }

    func testPagesThatNeedADecisionAreHeldWithoutBlockingLaterOnes() async throws {
        let outbox = newOutbox()
        for name in ["shorter", "failed", "gone", "fine"] {
            try outbox.add(page(name), for: session, bookmark: name, base: "copy")
        }
        var requests = [URLRequest]()
        let replies = [shorter(bookmark: "shorter", copy: "copy"), saved("failed_preserved", copy: "copy"), "missing", saved("captured", copy: "next")]
        let sent = await outbox.deliver(as: session, client: api(replies) { requests.append($0) }.client)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(requests.map { $0.url!.pathComponents[3] }, ["shorter", "failed", "gone", "fine"])
        XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField: "X-URL-Keep-Replace") == nil },
                      "No approval is sent automatically")
        let left = await outbox.items(for: session)
        XCTAssertEqual(left.map(\.title), ["shorter", "failed", "gone"])
        XCTAssertEqual(left.map(\.held), [.conflict, .rejected, .rejected])
        XCTAssertTrue(left.allSatisfy { $0.html == "<p>Page</p>" })
    }

    func testALostUploadKeepsThePageAndWhatTheServerSaid() async throws {
        let outbox = newOutbox()
        try outbox.add(page("first"), for: session)
        try outbox.add(page("second"), for: session)
        // The bookmark is created, then the upload times out. This once deleted the only copy.
        var requests = [URLRequest]()
        let created = saved("queued")
        let timeout = KeepClient(origin: origin) { request in
            requests.append(request)
            if request.httpMethod == "PUT" { throw URLError(.timedOut) }
            return (Data(created.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        var sent = await outbox.deliver(as: session, client: timeout)
        XCTAssertEqual(sent, 0)
        XCTAssertEqual(requests.map(\.httpMethod), ["POST", "PUT"], "The run stops, so saves arrive in order")
        // Offline, a server that is down or busy, and an expired session decide nothing either.
        let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        for client in [offline, api(["down"]).client, api(["limit"]).client, api(["expired"]).client] {
            sent = await outbox.deliver(as: session, client: client)
            XCTAssertEqual(sent, 0)
        }
        let left = await outbox.items(for: session)
        XCTAssertEqual(left.map(\.title), ["first", "second"])
        XCTAssertEqual(left.map(\.held), [nil, nil])
        XCTAssertEqual(left.map(\.bookmark), ["b", nil])
        XCTAssertEqual(left.map(\.html), ["<p>Page</p>", "<p>Page</p>"])

        // The next run doesn't ask for the first bookmark again and still names no copy.
        requests = []
        let replies = [saved("captured", copy: "one"), saved("queued", bookmark: "c"), saved("captured", copy: "two", bookmark: "c")]
        sent = await outbox.deliver(as: session, client: api(replies) { requests.append($0) }.client)
        XCTAssertEqual(sent, 2)
        XCTAssertEqual(requests.map { $0.httpMethod! + " " + $0.url!.path },
                       ["PUT /api/bookmarks/b/capture", "POST /api/bookmarks", "PUT /api/bookmarks/c/capture"])
        XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField: "X-URL-Keep-Base") == nil })
    }

    func testOtherAccountsAndUnreadableFilesAreLeftAlone() async throws {
        let outbox = newOutbox()
        let other = Session(origin: origin, instance: info, libraryID: UUID(), token: "other",
                            user: .init(id: article, email: "other@example.test"))
        try outbox.add(page("mine", html: nil), for: session)
        try outbox.add(page("theirs"), for: other)
        let unreadable = outbox.folder.appending(path: "unreadable.json")
        try Data("not a queued page".utf8).write(to: unreadable)

        var requests = [URLRequest]()
        let sent = await outbox.deliver(as: session, client: api([saved("queued")]) { requests.append($0) }.client)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(try requests.map { try JSONDecoder().decode([String: String].self, from: $0.httpBody!)["url"] },
                       ["https://news.test/mine"])

        // A voluntary sign-out removes this account's pages and nothing else.
        try outbox.add(page("again"), for: session)
        var mine = await outbox.items(for: session)
        XCTAssertEqual(mine.map(\.title), ["again"], "Another account's page is never shown")
        await outbox.discardAll(for: session)
        mine = await outbox.items(for: session)
        XCTAssertTrue(mine.isEmpty)
        let theirs = await outbox.items(for: other)
        XCTAssertEqual(theirs.map(\.title), ["theirs"])
        XCTAssertEqual(theirs.first?.html, "<p>Page</p>")
        XCTAssertTrue(FileManager.default.fileExists(atPath: unreadable.path))
    }

    func testRestoredServerNeedsAFreshDecision() async throws {
        let outbox = newOutbox()
        try outbox.add(page("before"), for: session, bookmark: "b", base: "old")
        let instance = Instance(capabilities: info.capabilities, id: info.id, epoch: String(repeating: "c", count: 32),
                                protocol: 1, setup_required: false, limits: info.limits)
        let restored = Session(origin: origin, instance: instance, libraryID: UUID(), token: "fixture",
                               user: .init(id: id, email: "person@example.test"))
        var sent = await outbox.deliver(as: restored, client: api([]).client)
        XCTAssertEqual(sent, 0)
        let left = await outbox.items(for: restored)
        XCTAssertEqual(left.map(\.held), [.restored])
        XCTAssertEqual(left.first?.html, "<p>Page</p>")

        // The user asks for it again: the save starts over without the old server's bookmark or copy.
        await outbox.release(left[0], for: restored)
        var requests = [URLRequest]()
        let replies = [saved("queued", bookmark: "n"), saved("captured", copy: "x", bookmark: "n")]
        sent = await outbox.deliver(as: restored, client: api(replies) { requests.append($0) }.client)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(requests.map { $0.url!.path }, ["/api/bookmarks", "/api/bookmarks/n/capture"])
        XCTAssertNil(requests[1].value(forHTTPHeaderField: "X-URL-Keep-Base"))
    }

    func testUploadTooLargeDoesNotBlockLaterSaves() async throws {
        let outbox = newOutbox()
        try outbox.add(page("large"), for: session, bookmark: "b")
        try outbox.add(page("next", html: nil), for: session)
        let sent = await outbox.deliver(as: session, client: api(["large", saved("queued")]).client)
        XCTAssertEqual(sent, 1)
        let left = await outbox.items(for: session)
        XCTAssertEqual(left.map(\.held), [.rejected])
        XCTAssertEqual(left.first?.html, "<p>Page</p>")
    }

    func testReplacementUsesOnlyTheReviewedVersionAndKeepsThePageOnConflict() async throws {
        let outbox = newOutbox()
        try outbox.add(page("held"), for: session, bookmark: "b", base: "old")
        _ = await outbox.deliver(as: session, client: api([saved("stale", copy: "newer")]).client)
        let held = await outbox.items(for: session)
        XCTAssertEqual(held.map(\.held), [.conflict])
        var requests = [URLRequest]()
        let candidate = shorter(bookmark: "b", copy: "newer")
        let client = api([candidate, "down", saved("stale", copy: "latest")]) { requests.append($0) }.client
        let result = try await outbox.review(held[0], as: session, client: client)
        guard case .review(let review) = result else { return XCTFail("Expected review") }
        XCTAssertEqual(review.candidate.text, "teaser")
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests.first?.url?.query, "review=1")
        let lost = try await outbox.review(held[0], as: session, client: client, approving: review)
        XCTAssertEqual(lost, .unconfirmed(bookmark: "b", base: "newer"))
        let stale = try await outbox.review(held[0], as: session, client: client, approving: review)
        XCTAssertEqual(stale, .stale)
        XCTAssertEqual(requests.map(\.httpMethod), ["PUT", "PUT", "PUT"])
        XCTAssertEqual(requests.map { $0.value(forHTTPHeaderField: "X-URL-Keep-Base") }, [nil, "newer", "newer"])
        XCTAssertEqual(requests.map { $0.value(forHTTPHeaderField: "X-URL-Keep-Replace") }, [nil, "proof", "proof"])
        XCTAssertTrue(requests.allSatisfy { $0.httpBody == Data("<p>Page</p>".utf8) })
        var left = await outbox.items(for: session)
        XCTAssertEqual(left, held)

        let again = api([shorter(bookmark: "b", copy: "latest"),
                         saved("captured", copy: "mine")]).client
        guard case .review(let next) = try await outbox.review(held[0], as: session, client: again)
        else { return XCTFail("Expected a fresh review") }
        XCTAssertEqual(next.base, "latest")
        let approved = try await outbox.review(held[0], as: session, client: again, approving: next)
        XCTAssertEqual(approved, .captured(minutes: nil, preview: false))
        left = await outbox.items(for: session)
        XCTAssertTrue(left.isEmpty)
    }

    @MainActor func testUnsentPagesGoOnlyAfterTheServerIsVerified() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let outbox = newOutbox()
        let current = session
        try outbox.add(page("link", html: nil), for: current)
        let server = try json(info)
        let version = #"{"revision":1}"#

        // A server restored from a backup answers with another epoch. The session ends and
        // the page stays on the phone.
        var requests = [URLRequest]()
        let restored = api([server.replacingOccurrences(of: info.epoch, with: info.id)]) { requests.append($0) }
        var library = Library(current, client: restored.client, root: root, outbox: outbox)
        await library.refresh()
        XCTAssertTrue(library.expired)
        XCTAssertEqual(library.waiting, 1)
        XCTAssertEqual(requests.map { $0.url!.path }, ["/api/instance"])
        try await library.close()

        requests = []
        let online = api([server, version, #"{"revision":1,"items":[],"next_cursor":null}"#, saved("queued"), server, version]) {
            requests.append($0)
        }
        library = Library(current, client: online.client, root: root, outbox: outbox)
        await library.refresh()
        XCTAssertEqual(library.waiting, 0)
        XCTAssertEqual(requests.map { $0.url!.path },
                       ["/api/instance", "/api/sync/revision", "/api/sync/manifest",
                        "/api/bookmarks", "/api/instance", "/api/sync/revision"])
        try await library.close()
    }

    func testConnectExplainsAnAddressWithoutURLKeep() async throws {
        do { _ = try await replying404("404 Not Found").connect(); XCTFail("Expected no server") }
        catch KeepError.noServer {}
    }

    func testDeletingAGoneSaveSucceedsButAMissingRouteStillFails() async throws {
        let gone = #"{"error":{"code":"not_found","message":"Bookmark not found"}}"#
        try await LibraryAPI(session, client: replying404(gone)).remove(entry)
        // A generic HTTP 404 must not look like a successful delete.
        do { try await LibraryAPI(session, client: replying404("404 Not Found")).remove(entry); XCTFail("Expected failure") }
        catch KeepError.unavailable {}
        // Other requests still report a missing copy.
        do { _ = try await LibraryAPI(session, client: replying404(gone)).body(article); XCTFail("Expected failure") }
        catch KeepError.unavailable {}
    }

    // Silent 16 kHz mono MPEG-2 Layer III frames, with no bit reservoir.
    private var mp3: Data {
        let frame: [UInt8] = [0xff, 0xf3, 0x28, 0xc4, 0, 0, 0, 3, 0x48] + Array(repeating: 0, count: 63)
        return Data(Array(repeating: frame, count: 80).joined())
    }

    private var narrated: Entry {
        let hash = SHA256.hash(data: mp3).map { String(format: "%02x", $0) }.joined()
        return Entry(bookmark: entry.bookmark, article: entry.article,
                     narration: .init(id: UUID().uuidString, article_id: article, byte_size: mp3.count, sha256: hash,
                                      duration_ms: 2_880))
    }

    private func audioReply(_ request: URLRequest, bytes: Data) throws -> (URL, URLResponse) {
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try bytes.write(to: file)
        return (file, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }

    @MainActor
    func testReadyAudioFollowsSavedTextAndPlaysAfterOfflineRelaunch() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let copy = narrated
        let recording = try XCTUnwrap(copy.narration)
        let server = try json(info)
        let rev = #"{"revision":2}"#
        let manifest = #"{"revision":2,"items":[\#(try json(copy))],"next_cursor":null}"#
        let api = api([server, rev, manifest, server, rev])
        let files = LibraryFiles(session: api.session, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Saved</p>".utf8), id: article)
        try await files.finishPhotos(article)

        var requests = [URLRequest]()
        let started = expectation(description: "Automatic audio download")
        let library = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            requests.append(request)
            started.fulfill()
            try await Task.sleep(for: .milliseconds(100))
            return try self.audioReply(request, bytes: self.mp3)
        })
        library.policy = .opened
        await library.refresh()
        await fulfillment(of: [started], timeout: 3)
        let local = try await library.recording(copy)
        await library.downloads?.value
        XCTAssertEqual(try Data(contentsOf: local), mp3)
        XCTAssertEqual(library.recordings, [recording.id])
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests.first?.url?.path, "/api/bookmarks/\(id)/narration/audio")
        XCTAssertEqual(requests.first?.value(forHTTPHeaderField: "Authorization"), "Bearer fixture")
        XCTAssertEqual(requests.first?.allowsConstrainedNetworkAccess, false)

        let offline = Library(api.session, client: KeepClient(origin: origin) { _ in
            throw URLError(.notConnectedToInternet)
        }, root: root, outbox: nil, audio: { _ in
            XCTFail("Listen tried the network despite a saved recording")
            throw URLError(.notConnectedToInternet)
        })
        await offline.refresh()
        XCTAssertEqual(offline.recordings, [recording.id])
        try await offline.listen(try XCTUnwrap(offline.entries.first))
        XCTAssertEqual(offline.player.recordingID, recording.id)
        XCTAssertGreaterThan(offline.player.duration, 2)
        await offline.clearDownloads()
        XCTAssertTrue(offline.recordings.isEmpty)
        XCTAssertNil(offline.player.entry)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.path))
        try await offline.close()
    }

    @MainActor
    func testPlaybackStartReportsOnlyTheDecoderCode() throws {
        let files = LibraryFiles(session: session, root: URL.temporaryDirectory)
        let player = Narration { _ in
            throw NSError(domain: NSOSStatusErrorDomain, code: -42, userInfo: [NSLocalizedDescriptionKey: "private details"])
        }
        XCTAssertThrowsError(try player.start(URL.temporaryDirectory, entry: narrated, from: 0, files: files)) { error in
            let issue = error as? AudioIssue
            XCTAssertEqual(issue?.stage, .play)
            XCTAssertEqual(issue?.reason, .decode)
            XCTAssertEqual(issue?.code, "decoder_failed · iOS -42")
            XCTAssertFalse(issue?.details.contains("private details") ?? true)
        }
    }

    @MainActor
    func testPlaybackRecoversOneFalseStartWithoutRestartingAfterPauseOrUnplugging() async throws {
        // Keep the decoder at the requested position until the test stops it.
        // On a cold simulator, installing lock-screen controls can outlast this short MP3.
        final class ControlledPlayer: AVAudioPlayer, @unchecked Sendable {
            private var running = false
            override var isPlaying: Bool { running }
            override func play() -> Bool {
                running = true
                return true
            }
            override func pause() { running = false }
            override func stop() { running = false }
        }

        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = Narration.remembered
        defer { Narration.remembered = previous }
        let files = LibraryFiles(session: session, root: root)
        _ = try await files.open()
        let url = root.appending(path: "test.mp3")
        try mp3.write(to: url)
        let restarted = expectation(description: "Reopened the recording after the first stall")
        let reported = expectation(description: "Reported the second stall")
        var opened = [ControlledPlayer]()
        let player = Narration { url in
            let audio = try ControlledPlayer(contentsOf: url)
            opened.append(audio)
            return audio
        }
        defer { player.stop() }
        var failures = 0
        player.onPlaybackStarted = { _ in
            if opened.count == 2 { restarted.fulfill() }
        }
        player.onPlaybackFailure = { _, issue in
            XCTAssertEqual(issue.reason, .stalled)
            failures += 1
            reported.fulfill()
        }
        let rate = player.rate
        defer { player.rate = rate }
        player.rate = 1
        try player.start(url, entry: narrated, from: 0.5, files: files)
        // The decoder stops before its first tick with no delegate or session event.
        opened[0].pause()
        opened[0].currentTime = 0
        await fulfillment(of: [restarted], timeout: 15)
        player.onPlaybackStarted = nil
        XCTAssertEqual(opened.count, 2)
        XCTAssertTrue(player.playing)
        XCTAssertEqual(player.elapsed, 0.5, accuracy: 0.01)
        XCTAssertEqual(failures, 0)
        let second = try XCTUnwrap(opened.last)
        XCTAssertTrue(second.isPlaying)
        second.pause()
        await fulfillment(of: [reported], timeout: 15)
        XCTAssertFalse(player.playing)
        XCTAssertEqual(opened.count, 2)
        XCTAssertEqual(failures, 1)

        player.toggle()
        player.toggle()
        try await Task.sleep(for: .seconds(1))
        XCTAssertFalse(player.playing)
        player.toggle()
        second.pause()
        try await Task.sleep(for: .milliseconds(550))
        NotificationCenter.default.post(name: AVAudioSession.routeChangeNotification, object: nil,
            userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue])
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertFalse(player.playing)
        XCTAssertEqual(opened.count, 2)
        XCTAssertEqual(failures, 1)
    }

    @MainActor
    func testNarrationKeepsItsPlaceAfterDecoderErrorsAndUnsuccessfulFinishes() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = Narration.remembered
        defer { Narration.remembered = previous }
        let copy = narrated
        let id = try XCTUnwrap(copy.narration?.id)
        let files = LibraryFiles(session: session, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [copy], capabilities: info.capabilities))
        let url = root.appending(path: "test.mp3")
        try mp3.write(to: url)

        var current: AVAudioPlayer?
        let player = Narration { url in
            let audio = try AVAudioPlayer(contentsOf: url)
            current = audio
            return audio
        }
        defer { player.stop() }
        var issue: AudioIssue?
        player.onPlaybackFailure = { _, problem in issue = problem }
        try player.start(url, entry: copy, from: 1, files: files, paused: true)
        XCTAssertEqual(player.elapsed, 1, accuracy: 0.1)
        player.toggle()
        for decodeError in [true, false] {
            XCTAssertTrue(player.playing)
            // Playback advances even while the system is setting up lock screen controls.
            let heard = player.elapsed
            XCTAssertGreaterThanOrEqual(heard, 0.9)
            let audio = try XCTUnwrap(current)
            let delegate = try XCTUnwrap(audio.delegate)
            // Simulate a failed decoder that has already lost its own clock.
            audio.pause()
            audio.currentTime = 0
            if decodeError {
                delegate.audioPlayerDecodeErrorDidOccur?(audio, error: NSError(domain: NSOSStatusErrorDomain,
                    code: -50, userInfo: [NSLocalizedDescriptionKey: "private file path"]))
            } else {
                delegate.audioPlayerDidFinishPlaying?(audio, successfully: false)
            }
            for _ in 0..<50 where player.playing { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertFalse(player.playing)
            XCTAssertEqual(issue?.stage, .play)
            XCTAssertEqual(issue?.reason, .decode)
            XCTAssertEqual(issue?.systemCode, decodeError ? -50 : nil)
            XCTAssertFalse(try XCTUnwrap(issue).details.contains("private file path"))
            XCTAssertEqual(player.elapsed, heard, accuracy: 0.1)
            XCTAssertEqual(Narration.remembered, id)
            let saved = await files.time(id)
            XCTAssertEqual(saved, heard, accuracy: 0.1)
            let reopened = try XCTUnwrap(current)
            XCTAssertFalse(reopened === audio)
            XCTAssertEqual(reopened.currentTime, heard, accuracy: 0.1)
            player.toggle()
            XCTAssertTrue(player.playing)
            XCTAssertGreaterThanOrEqual(player.elapsed, heard - 0.1)
        }
    }

    @MainActor
    func testNarrationResumesAfterInterruptionsAndWaitsPausedAfterRelaunch() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let defaults = UserDefaults.standard
        let previous = ["downloads", "listening", "listeningRate"].map { ($0, defaults.object(forKey: $0)) }
        defer { for (key, value) in previous { defaults.set(value, forKey: key) } }
        defaults.removeObject(forKey: "listeningRate")
        defaults.set(DownloadPolicy.opened.rawValue, forKey: "downloads")

        let copy = narrated
        let recording = try XCTUnwrap(copy.narration)
        let session = session
        let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let files = LibraryFiles(session: session, root: root, audio: { try self.audioReply($0, bytes: self.mp3) })
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [copy], capabilities: info.capabilities))
        _ = try await files.audio(recording, bookmark: id, api: LibraryAPI(session, client: offline), prefetch: false)
        func launch() -> Library {
            Library(session, client: offline, root: root, outbox: nil, audio: { _ in throw URLError(.notConnectedToInternet) })
        }
        func settled(_ done: @MainActor () async -> Bool) async throws {
            for _ in 0..<100 where !(await done()) { try await Task.sleep(for: .milliseconds(50)) }
            let finished = await done()
            XCTAssertTrue(finished)
        }
        func interruption(_ type: AVAudioSession.InterruptionType, _ options: AVAudioSession.InterruptionOptions = []) {
            NotificationCenter.default.post(
                name: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(),
                userInfo: [AVAudioSessionInterruptionTypeKey: type.rawValue, AVAudioSessionInterruptionOptionKey: options.rawValue])
        }

        let first = launch()
        await first.refresh()
        try await first.listen(try XCTUnwrap(first.entries.first))
        let player = first.player
        XCTAssertTrue(player.playing)
        XCTAssertEqual(Narration.remembered, recording.id)

        // The lock screen's buttons work while it plays, even after a video's player switched them off.
        let center = MPRemoteCommandCenter.shared()
        let buttons = [center.playCommand, center.pauseCommand, center.togglePlayPauseCommand,
                       center.skipForwardCommand, center.skipBackwardCommand, center.changePlaybackPositionCommand]
        XCTAssertTrue(buttons.allSatisfy(\.isEnabled))
        buttons.forEach { $0.isEnabled = false }
        player.toggle()
        player.toggle()
        XCTAssertTrue(player.playing)
        XCTAssertTrue(buttons.allSatisfy(\.isEnabled))

        // A call takes the sound, then gives it back.
        interruption(.began)
        try await settled { !player.playing }
        interruption(.ended, .shouldResume)
        try await settled { player.playing }

        // Whatever took the sound does not offer it back.
        interruption(.began)
        try await settled { !player.playing }
        interruption(.ended)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(player.playing)

        // A pause by the reader stays a pause.
        player.toggle()
        XCTAssertTrue(player.playing)
        player.toggle()
        interruption(.began)
        interruption(.ended, .shouldResume)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(player.playing)

        player.rate = 1.5
        player.seek(1)
        try await settled { abs(await files.time(recording.id) - 1) < 0.1 }

        // The app is closed with the recording still in its player.
        let second = launch()
        await second.refresh()
        try await settled { second.player.entry != nil }
        XCTAssertEqual(second.player.recordingID, recording.id)
        XCTAssertFalse(second.player.playing)
        XCTAssertEqual(second.player.elapsed, 1, accuracy: 0.1)
        XCTAssertEqual(second.player.rate, 1.5)

        // Played out, it rests at the start and is not offered again.
        second.player.toggle()
        XCTAssertTrue(second.player.playing)
        try await settled { !second.player.playing }
        XCTAssertEqual(second.player.elapsed, 0, accuracy: 0.1)
        XCTAssertNil(Narration.remembered)
        try await settled { await files.time(recording.id) == 0 }
        XCTAssertEqual(second.player.entry?.id, id)

        try await first.close()
        try await second.close()
    }

    func testLockScreenArtworkCanBeRequestedOffTheMainThread() async {
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 30, height: 20)).image { context in
            context.fill(CGRect(x: 0, y: 0, width: 30, height: 20))
        }
        let item = Narration.item(Narration.artwork(picture, mark: nil))
        let size = await Task.detached { item.image(at: CGSize(width: 100, height: 100))?.size }.value
        XCTAssertNotNil(size)
    }

    @MainActor
    func testListenExplainsAnInterruptedRequestUnlessTheReaderCancelled() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let request = ListenRequest()
        var dismissed = false
        let client = KeepClient(origin: origin) { _ in
            if dismissed { await MainActor.run { request.requested = false } }
            throw CancellationError()
        }
        let library = Library(session, client: client, root: root, outbox: nil)
        request.requested = true
        await request.run(entry, in: library)
        XCTAssertFalse(request.requested)
        XCTAssertEqual(library.audioIssue(for: entry)?.reason, .interrupted)
        library.clearAudioIssue(for: entry)
        dismissed = true
        request.requested = true
        await request.run(entry, in: library)
        XCTAssertNil(library.audioIssue(for: entry))
        try await library.close()
    }

    @MainActor
    func testListenExplainsNarrationRejectionAndLeavesAnotherRecordingPaused() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = Narration.remembered
        defer { Narration.remembered = previous }
        var code = "text_too_large"
        let client = KeepClient(origin: origin) { request in
            XCTAssertEqual(request.httpMethod, "PUT")
            let response = HTTPURLResponse(url: request.url!, statusCode: 422, httpVersion: nil, headerFields: nil)!
            return (Data(#"{"error":{"code":"\#(code)","message":"private details"}}"#.utf8), response)
        }
        let library = Library(session, client: client, root: root, outbox: nil)
        _ = try await library.files.open()
        let url = root.appending(path: "old.mp3")
        try mp3.write(to: url)
        var other = narrated
        other.bookmark = .init(id: UUID().uuidString, title: "Earlier recording", url: origin,
                               bucket: "reading", created_at: entry.bookmark.created_at,
                               extraction_status: "complete", share_url: nil)
        try library.player.start(url, entry: other, from: 1, files: library.files, paused: true)
        let request = ListenRequest()
        for (failure, expected) in [("text_too_large", NarrationError.textTooLarge), ("empty_text", .empty), ("unknown", .failed)] {
            code = failure
            request.requested = true
            await request.run(entry, in: library)
            let issue = try XCTUnwrap(library.audioIssue(for: entry))
            XCTAssertEqual(issue.reason, expected)
            XCTAssertEqual(issue.http, 422)
            XCTAssertTrue(issue.details.contains("HTTP 422"))
            XCTAssertTrue(issue.details.contains(expected.rawValue))
            XCTAssertNil(library.audioIssue(for: narrated), "Ready recordings supersede previous generation errors")
            XCTAssertFalse(issue.details.contains("private details"))
            XCTAssertFalse(issue.details.contains("unknown"))
            XCTAssertFalse(issue.details.contains(entry.title))
            XCTAssertFalse(issue.details.contains("https://"))
            XCTAssertFalse(request.requested)
            XCTAssertFalse(issue.retry)
            XCTAssertTrue(library.pendingAudio.isEmpty)
            XCTAssertFalse(library.player.playing)
            XCTAssertEqual(library.player.recordingID, other.narration?.id)
            XCTAssertEqual(library.player.elapsed, 1, accuracy: 0.1)
        }
        try await library.close()
    }

    @MainActor
    func testBackgroundAudioFailureSurvivesRelaunchUntilDismissed() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let failed = #"{"item":{"status":"failed","error_code":"encoder_failed","retryable":true}}"#
        let api = api([try json(info), #"{"revision":1}"#, failed])
        let files = LibraryFiles(session: api.session, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Saved</p>".utf8), id: article)
        try await files.finishPhotos(article)
        try await files.markNarrating(article, pending: true)
        let library = Library(api.session, client: api.client, root: root, outbox: nil)
        await library.refresh()
        XCTAssertTrue(library.pendingAudio.isEmpty)
        let issue = try XCTUnwrap(library.audioIssue(for: entry))
        XCTAssertEqual(issue.reason, .encoder)
        XCTAssertTrue(issue.retry)
        XCTAssertEqual(library.audioNotice?.id, issue.id)
        library.visibleListenID = article
        XCTAssertNil(library.audioNotice)
        let url = root.appending(path: api.session.libraryID.uuidString + "/audio-issues")
        for _ in 0..<100 where !FileManager.default.fileExists(atPath: url.path) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let offline = Library(api.session, client: KeepClient(origin: origin) { _ in
            throw URLError(.notConnectedToInternet)
        }, root: root, outbox: nil)
        await offline.refresh()
        XCTAssertNil(offline.audioNotice)
        XCTAssertEqual(offline.audioIssue(for: entry)?.id, issue.id)
        XCTAssertEqual(offline.audioIssue(for: entry)?.details, issue.details)
        offline.clearAudioIssue(for: entry)
        for _ in 0..<100 where FileManager.default.fileExists(atPath: url.path) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let stored = try await offline.files.open()
        XCTAssertTrue(stored.audioIssues.isEmpty)
        try await offline.close()
    }

    @MainActor
    func testListenExplainsDownloadErrorsAndClearsThemOnlyAfterRecovery() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = Narration.remembered
        defer { Narration.remembered = previous }
        let copy = narrated
        let manifest = #"{"revision":1,"items":[\#(try json(copy))],"next_cursor":null}"#
        let api = api([try json(info), #"{"revision":1}"#, manifest])
        var attempts = 0
        let library = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            attempts += 1
            if attempts == 1 { throw URLError(.timedOut) }
            if attempts == 2 { return try self.audioReply(request, bytes: Data([0])) }
            return try self.audioReply(request, bytes: self.mp3)
        })
        let policy = library.policy
        defer { library.policy = policy }
        library.policy = .opened
        await library.refresh()
        library.visibleListenID = article
        let request = ListenRequest()
        for reason in [NarrationError.timeout, .checksum] {
            request.requested = true
            await request.run(copy, in: library)
            let issue = try XCTUnwrap(library.audioIssue(for: copy))
            XCTAssertEqual(issue.reason, reason)
            XCTAssertEqual(issue.stage, .download)
            XCTAssertNotNil(issue.systemCode)
            XCTAssertNil(library.audioNotice)
            XCTAssertFalse(library.player.playing)
        }
        request.requested = true
        await request.run(copy, in: library)
        XCTAssertTrue(library.player.playing)
        XCTAssertNil(library.audioIssue(for: copy))
        XCTAssertEqual(attempts, 3)
        try await library.close()
    }

    @MainActor
    func testMissingRecordingRefreshesAndRequiresAnExplicitRetry() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let copy = narrated
        let server = try json(info)
        let ready = #"{"revision":1,"items":[\#(try json(copy))],"next_cursor":null}"#
        let missing = #"{"revision":2,"items":[\#(try json(entry))],"next_cursor":null}"#
        let api = api([server, #"{"revision":1}"#, ready, server, #"{"revision":2}"#, missing])
        let library = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            let file = root.appending(path: "missing")
            try Data(#"{"error":{"code":"audio_missing","message":"private"}}"#.utf8).write(to: file)
            return (file, HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
        })
        let policy = library.policy
        defer { library.policy = policy }
        library.policy = .opened
        await library.refresh()
        let request = ListenRequest()
        request.requested = true
        await request.run(copy, in: library)
        let issue = try XCTUnwrap(library.audioIssue(for: entry))
        XCTAssertEqual(issue.reason, .missing)
        XCTAssertEqual(issue.http, 409)
        XCTAssertTrue(issue.retry)
        XCTAssertFalse(issue.details.contains("private"))
        XCTAssertNil(library.entries.first?.narration)
        XCTAssertTrue(library.pendingAudio.isEmpty)
        try await library.close()
    }

    @MainActor
    func testLongNarrationSurvivesSlowPollsAndBriefOutagesWithoutResubmitting() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let server = try json(info)
        let old = #"{"revision":1,"items":[\#(try json(entry))],"next_cursor":null}"#
        let pending = #"{"item":{"status":"pending","retryable":false}}"#
        let ready = #"{"item":{"status":"ready","retryable":false}}"#
        let replies = [server, #"{"revision":1}"#, old, pending, "down", "down"]
            + Array(repeating: pending, count: 65) + [ready]
        var methods = [String]()
        let api = api(replies) { request in
            if request.url?.lastPathComponent == "narration" { methods.append(request.httpMethod!) }
        }
        let library = Library(api.session, client: api.client, root: root, outbox: nil)
        let previous = library.policy
        defer { library.policy = previous }
        library.policy = .opened
        await library.refresh()
        var delays = [Duration]()
        let job = try await library.prepare(entry, retry: false, wait: { delay in
            XCTAssertTrue(library.pendingAudio.contains(self.article))
            delays.append(delay)
        })
        XCTAssertEqual(job.status, .ready)
        XCTAssertEqual(delays.first, .seconds(3))
        XCTAssertEqual(delays.max(), .seconds(15))
        XCTAssertEqual(methods, ["PUT"] + Array(repeating: "GET", count: 68))
        XCTAssertTrue(library.pendingAudio.isEmpty)
        let stored = try await library.files.open()
        XCTAssertTrue(stored.pendingAudio.isEmpty)
        try await library.close()
    }

    @MainActor
    func testExpiredAudioRequestClearsThePendingMarkerAndWaitsForConsent() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let saved = try json(entry)
        let server = try json(info)
        var methods = [String]()
        let client = KeepClient(origin: origin) { request in
            let reply: String
            var status = 200
            switch request.url?.lastPathComponent {
            case "instance": reply = server
            case "revision": reply = #"{"revision":1}"#
            case "manifest": reply = #"{"revision":1,"items":[\#(saved)],"next_cursor":null}"#
            case "narration":
                methods.append(request.httpMethod!)
                if request.httpMethod == "PUT" {
                    reply = #"{"item":{"status":"pending","retryable":false}}"#
                    status = 202
                } else {
                    reply = #"{"error":{"code":"submission_required"}}"#
                    status = 409
                }
            default: throw KeepError.server
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            return (Data(reply.utf8), response)
        }
        let library = Library(session, client: client, root: root, outbox: nil)
        let policy = library.policy
        defer { library.policy = policy }
        library.policy = .opened
        await library.refresh()
        do {
            _ = try await library.prepare(entry, retry: false, wait: { _ in })
            XCTFail("Expected the expired request to stop")
        } catch let error as AudioResponseError {
            XCTAssertEqual(error.reason, .resubmit)
            XCTAssertEqual(error.status, 409)
        }
        XCTAssertEqual(methods, ["PUT", "GET"])
        XCTAssertTrue(library.pendingAudio.isEmpty)
        let stored = try await library.files.open()
        XCTAssertTrue(stored.pendingAudio.isEmpty)
        try await library.close()
    }

    @MainActor
    func testGenerateAndPlayUsesUpdatedManifestAndDownloadsOnlyOnce() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = Narration.remembered
        defer { Narration.remembered = previous }
        let copy = narrated
        let server = try json(info)
        let old = #"{"revision":1,"items":[\#(try json(entry))],"next_cursor":null}"#
        let ready = #"{"revision":2,"items":[\#(try json(copy))],"next_cursor":null}"#
        var methods = [String]()
        let api = api([server, #"{"revision":1}"#, old, "<p>Saved</p>",
                       #"{"item":{"status":"failed","error_code":"file_too_large","retryable":true}}"#,
                       #"{"item":{"status":"ready","retryable":false}}"#, server, #"{"revision":2}"#, ready]) { request in
            if request.url?.path.contains("/narration") == true { methods.append(request.httpMethod!) }
        }
        var transfers = 0
        let library = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            transfers += 1
            return try self.audioReply(request, bytes: self.mp3)
        })
        let policy = library.policy
        defer { library.policy = policy }
        library.policy = .opened
        await library.refresh()
        _ = try await library.body(article)
        let request = ListenRequest()
        request.requested = true
        await request.run(entry, in: library)
        XCTAssertTrue(library.audioIssue(for: entry)?.retry == true)
        XCTAssertEqual(library.audioIssue(for: entry)?.reason, .fileTooLarge)
        XCTAssertEqual(transfers, 0)
        request.requested = true
        await request.run(entry, in: library)
        XCTAssertNil(library.audioIssue(for: entry))
        XCTAssertFalse(request.requested)
        XCTAssertEqual(transfers, 1)
        XCTAssertEqual(methods, ["PUT", "POST"])
        XCTAssertTrue(library.player.playing)
        XCTAssertEqual(library.player.recordingID, copy.narration?.id)
        try await library.close()
    }

    @MainActor
    func testPendingAudioSurvivesLeavingReaderAndFinishesOnNextSyncWithoutResubmission() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let server = try json(info)
        let before = #"{"revision":1}"#
        let after = #"{"revision":2}"#
        let copy = narrated
        let old = #"{"revision":1,"items":[\#(try json(entry))],"next_cursor":null}"#
        let ready = #"{"revision":2,"items":[\#(try json(copy))],"next_cursor":null}"#
        var methods = [String]()
        let api = api([server, before, old, "<p>Saved</p>",
                       #"{"item":{"status":"pending","retryable":false}}"#,
                       server, before, #"{"item":{"status":"ready","retryable":false}}"#,
                       server, after, ready]) { request in
            if request.url?.lastPathComponent == "narration" { methods.append(request.httpMethod!) }
        }
        let library = Library(api.session, client: api.client, root: root, outbox: nil)
        library.policy = .opened
        await library.refresh()
        _ = try await library.body(article)
        let generating = Task { try await library.prepare(entry, retry: false) }
        for _ in 0..<100 where library.pendingAudio.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(library.pendingAudio, [article])
        generating.cancel()
        _ = await generating.result
        let reopened = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            try self.audioReply(request, bytes: self.mp3)
        })
        await reopened.refresh()
        await reopened.downloads?.value
        XCTAssertEqual(methods, ["PUT", "GET"])
        XCTAssertTrue(reopened.pendingAudio.isEmpty)
        XCTAssertEqual(reopened.recordings, [try XCTUnwrap(copy.narration?.id)])
        let stored = try await reopened.files.open()
        XCTAssertTrue(stored.pendingAudio.isEmpty)
        try await reopened.close()
    }

    @MainActor
    func testClearingDownloadsWhileAudioArrivesKeepsItOffTheDevice() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let copy = narrated
        let manifest = #"{"revision":1,"items":[\#(try json(copy))],"next_cursor":null}"#
        let rev = #"{"revision":1}"#
        let api = api([try json(info), rev, manifest, "<p>Text</p>"])
        let started = expectation(description: "Started")
        let gate = AsyncStream<Void>.makeStream()
        let library = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            started.fulfill()
            for await _ in gate.stream { break }
            return try self.audioReply(request, bytes: self.mp3)
        })
        library.policy = .opened
        await library.refresh()
        XCTAssertNil(library.downloads, "When opened leaves unopened recordings alone")
        _ = try await library.body(article)
        await fulfillment(of: [started], timeout: 3)
        let transfer = library.downloads
        await library.clearDownloads()
        gate.continuation.finish()
        await transfer?.value
        XCTAssertTrue(library.recordings.isEmpty)
        let stored = try await library.files.open()
        XCTAssertTrue(stored.recordings.isEmpty)
        try await library.close()
    }

    @MainActor
    func testInterruptedAndInvalidAudioNeverBecomeOfflineCopies() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let copy = narrated
        let manifest = #"{"revision":1,"items":[\#(try json(copy))],"next_cursor":null}"#
        let server = try json(info)
        let rev = #"{"revision":1}"#
        let api = api([server, rev, manifest, "<p>Story</p>", server, rev, server, rev, server, rev])
        var calls = 0
        let library = Library(api.session, client: api.client, root: root, outbox: nil, audio: { request in
            calls += 1
            if calls == 1 { throw URLError(.networkConnectionLost) }
            var bytes = self.mp3
            if calls == 2 { bytes[0] = 0 }
            return try self.audioReply(request, bytes: bytes)
        })
        library.policy = .recent
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(library.articles, [article])
        XCTAssertNotNil(library.downloadError)
        XCTAssertTrue(library.recordings.isEmpty)
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(calls, 1)
        await library.refresh(retryDownloads: true)
        await library.downloads?.value
        let failed = try await library.files.open()
        XCTAssertTrue(failed.recordings.isEmpty)
        XCTAssertNotNil(library.downloadError)
        await library.refresh(retryDownloads: true)
        await library.downloads?.value
        XCTAssertEqual(calls, 3)
        XCTAssertNil(library.downloadError)
        XCTAssertEqual(library.recordings, [try XCTUnwrap(copy.narration?.id)])
        try await library.close()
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
        let page = #"{"revision":1,"items":[\#(first),\#(second)],"next_cursor":null}"#
        let server = try json(info)
        let version = #"{"revision":1}"#
        var bodies = [String]()
        let firstID = article
        let client = KeepClient(origin: origin) { request in
            let url = request.url!
            let text: String
            var status = 200
            switch url.lastPathComponent {
            case "instance": text = server
            case "revision": text = version
            case "manifest": text = page
            case "body":
                let id = url.deletingLastPathComponent().lastPathComponent
                let seen = await MainActor.run {
                    defer { bodies.append(id) }
                    return bodies.contains(id)
                }
                if id == firstID && !seen { status = 404 }
                text = status == 404 ? "missing" : "good"
            default: throw KeepError.invalidRequest
            }
            return (Data(text.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        let library = Library(session, client: client, root: root)
        library.policy = .recent
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(library.articles, [other])
        XCTAssertNotNil(library.downloadError)
        XCTAssertNil(library.issue)
        await library.refresh()
        await library.downloads?.value
        XCTAssertEqual(bodies.sorted(), [article, other].sorted())
        await library.refresh(retryDownloads: true)
        await library.downloads?.value
        XCTAssertEqual(bodies.count, 3)
        XCTAssertEqual(bodies.last, article)
        XCTAssertNil(library.downloadError)
        XCTAssertEqual(library.articles, [article, other])
        try await library.close()
    }

    @MainActor
    func testRepeatedServerFailuresPauseDownloadsUntilTheNextSuccessfulSync() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let account = session
        let first = try json(entry)
        let items = try (0..<25).map { _ in
            try JSONDecoder().decode(Entry.self, from: Data(first.replacingOccurrences(of: id, with: UUID().uuidString)
                .replacingOccurrences(of: article, with: UUID().uuidString).utf8))
        }
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry] + items, capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Already here</p>".utf8), id: article)
        let server = try json(info)
        var requests = [URL]()
        var down = true
        let client = KeepClient(origin: origin) { request in
            let url = request.url!
            var status = 200
            let text: String
            switch url.lastPathComponent {
            case "instance": text = server
            case "revision": text = #"{"revision":1}"#
            case "body":
                let failing = await MainActor.run {
                    requests.append(url)
                    return down
                }
                if failing { status = 503 }
                text = "<p>Story</p>"
            default: throw KeepError.invalidRequest
            }
            return (Data(text.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        let library = Library(account, client: client, root: root, outbox: nil)
        library.policy = .all
        await library.refresh()
        await library.downloads?.value
        XCTAssertTrue((3...5).contains(requests.count))
        XCTAssertEqual(library.articles, [article])
        XCTAssertNotNil(library.syncProblem)
        down = false
        requests = []
        await library.refresh()
        await library.downloads?.value
        XCTAssertNil(library.syncProblem)
        XCTAssertNil(library.downloadError)
        XCTAssertEqual(requests.count, items.count)
        XCTAssertEqual(library.articles.count, items.count + 1)
        try await library.close()
    }

    @MainActor
    func testSyncOutagesKeepLibraryAndRecoverWithoutAlerts() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let server = try json(info)
        let version = #"{"revision":1}"#
        let api = api([server, version, #"{"revision":1,"items":[],"next_cursor":null}"#, "down",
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

    func testOnlyAnEndedSignInRemovesItsLibrary() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let manager = FileManager.default
        defer { try? manager.removeItem(at: root) }
        let current = session
        let files: Set = ["index", "places", "a.html", "b.mp3", "b.time"]
        for account in [current.libraryID, UUID()] {
            let directory = root.appending(path: account.uuidString)
            try manager.createDirectory(at: directory, withIntermediateDirectories: true)
            for file in files { try Data("private".utf8).write(to: directory.appending(path: file)) }
        }
        _ = try await LibraryFiles.restoreSession(root: root) { current }
        XCTAssertEqual(try manager.contentsOfDirectory(atPath: root.path), [current.libraryID.uuidString])

        // Started behind the lock screen, the Keychain can't be read. Every download stays.
        for problem in [KeepError.locked, .storage] {
            do {
                _ = try await LibraryFiles.restoreSession(root: root) { throw problem }
                XCTFail("Expected Keychain error")
            } catch let error as KeepError { XCTAssertEqual(error, problem) }
            let kept = try manager.contentsOfDirectory(atPath: root.appending(path: current.libraryID.uuidString).path)
            XCTAssertEqual(Set(kept), files)
        }

        _ = try await LibraryFiles.restoreSession(root: root) { nil }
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

    func testContentsUsesDistinctBlockIDsForRepeatedHeadings() throws {
        let html = "<p>Intro</p><h2>On <em>water</em></h2><p>Text</p><h3>Depth</h3><h2>On water</h2>"
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        let sections = ArticleSection.contents(blocks)
        XCTAssertEqual(sections.map(\.title), ["On water", "Depth", "On water"])
        XCTAssertEqual(sections.map(\.level), [2, 3, 2])
        XCTAssertEqual(sections.map(\.number), [1, 2, 3])
        XCTAssertEqual(sections.map(\.id), [1, 3, 4])
    }

    func testOldCaptionsAndDatelinesKeepTheirLinksAndTypography() throws {
        let html = """
            <figure><img src="/pier"><figcaption><span>Late sailing.</span><span><span>Credit...</span><a href="/photos">River Studio</a></span></figcaption></figure>
            <p><span>July 2, 2025</span><strong>Updated <span>8:15 p.m. ET</span></strong></p>
            <p>Re<em>open</em> the <a href="/map"><span>map</span>\u{2060}<span>(opens in a new window)</span></a>.</p>
            <p><a href="/x">(opens in a new tab)</a></p>
            <blockquote><p>2025Updated 08:15</p></blockquote>
            <pre>2025Updated 08:15</pre>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map { String($0.text.characters) }, [
            "", "Late sailing. Credit: River Studio", "July 2, 2025 · Updated 8:15 p.m. ET",
            "Reopen the map.", "(opens in a new tab)", "2025Updated 08:15", "2025Updated 08:15"
        ])
        XCTAssertEqual(blocks[1].text.runs.compactMap(\.link).first?.path, "/photos")
        XCTAssertTrue(blocks[2].text.runs.last?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)
        XCTAssertEqual(blocks[3].text.runs.compactMap(\.link).first?.path, "/map")
        XCTAssertEqual(blocks[4].text.runs.compactMap(\.link).first?.path, "/x")
    }

    func testReaderTrimsOnlyCompleteEndGroupsAndKeepsOldReadingPositions() throws {
        let html = """
            <div><p>Dark Mode Toggle</p></div><p>2025 Jul 02 <a href="/all">See all posts</a></p>
            <h2>Crossing</h2><p>The crew brought the midnight ferry safely across the harbor despite the heavy rain that evening.</p>
            <p>Reporting by Ada Lee.<sup><a data-keep-ref="2">2</a></sup></p>
            <div><p>Did you sail?</p><p>0 words</p><p>What time?</p><p>0 words</p><p>Submit under our terms.</p></div>
            <div><p>Ana Ruiz covers transportation for the local paper.</p></div>
            <div><p>A version of the story appeared in print.</p><p>Page</p><p>6</p><p><a href="/buy">Reprints</a> | <a href="/join">Subscribe</a></p></div>
            <div><p>Get a trial.</p><p>Add a subscription.</p><p>Special offer.</p></div>
            <div data-keep-note="2"><p>From the ship's log.</p></div>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin, author: "Ana Ruiz")
        let body = Array(blocks.prefix { $0.noteKey == nil })
        XCTAssertEqual(body.map(\.id), [1, 2, 3, 4])
        XCTAssertEqual(body.restoredPosition(0), 1)
        XCTAssertEqual(body.restoredPosition(3), 3)
        XCTAssertEqual(body.restoredPosition(10), 4)
        XCTAssertEqual(body.endPosition, 5)
        XCTAssertEqual(ArticleSection.contents(body).first?.id, 2)
        XCTAssertEqual(String(body[0].text.characters), "2025 Jul 02")
        XCTAssertEqual(String(body[3].text.characters), "Reporting by Ada Lee.²")
        XCTAssertEqual(blocks.last?.noteKey, "2")
        let correction = html + "<p>Correction: the ship arrived at noon.</p>"
        let restored = try ArticleText.parse(Data(correction.utf8), base: origin, author: "Ana Ruiz")
        XCTAssertTrue(restored.contains { String($0.text.characters).contains("arrived at noon") })
        let mixed = html.replacing("<p>6</p>", with: "<p>Correction: the ferry arrived earlier.</p>")
        let retained = try ArticleText.parse(Data(mixed.utf8), base: origin, author: "Ana Ruiz")
        XCTAssertTrue(retained.contains { String($0.text.characters).contains("arrived earlier") })
    }

    func testCompactUpdateLabelsAndReadingsDoNotChangeCodeOrTableContents() throws {
        let html = """
            <p>July 2, 2025<b>Updated</b><a href="/when">08:15</a></p>
            <p>Updated:4:51 p.m.</p>
            <figure><figcaption><span>Harbor.</span><span>Credit...Studio</span></figcaption></figure>
            <p>海と<ruby>港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby>。</p>
            <p><code>2025Updated12:45</code></p>
            <table><tr><td><p>Before</p><p>2025Updated12:45</p></td></tr></table>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map { String($0.text.characters) }, [
            "July 2, 2025 · Updated 08:15", "Updated: 4:51 p.m.", "Harbor. Credit: Studio",
            "海と港。", "2025Updated12:45", "Before", "2025Updated12:45"
        ])
        XCTAssertEqual(blocks[0].text.runs.last?.link?.path, "/when")
    }

    @MainActor func testMarkingReadChangesOnlyTheSavedEdition() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let library = Library(account, client: offline, root: root, outbox: nil)
        await library.refresh()
        library.remember(ReadingPlace(block: 3, count: 12, atEnd: false), articleID: article)
        library.setRead(true, articleID: "replaced")
        XCTAssertNil(library.places["replaced"])
        XCTAssertEqual(library.places[article]?.fraction, 0.25)
        library.setRead(true, articleID: article)
        XCTAssertEqual(library.places[article]?.fraction, 1)
        XCTAssertEqual(library.places[article]?.block, -1)
        library.setRead(false, articleID: article)
        XCTAssertNil(library.places[article])
    }

    func testFootnotesStayOutsideTheSentence() throws {
        let marker = #"<sup><a data-keep-ref="12" href="https://example.org/#fn-12">12</a></sup>"#
        let note = #"<div data-keep-note="12"><p>See <a href="https://books.example/title">the book</a>.</p></div>"#
        let html = "<p>One\(marker) more\(marker).</p>\(note)"
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map(\.kind), [.paragraph, .note("12")])
        XCTAssertEqual(blocks.map { String($0.text.characters) }, ["One¹² more¹².", "See the book."])
        XCTAssertEqual(blocks.first?.text.runs.compactMap(\.link).map(\.path), ["12", "12"])
        XCTAssertEqual(blocks.last?.text.runs.compactMap(\.link).first?.host, "books.example")
    }

    func testNamedExplanationPreservesItsLabelAndOpensItsCitation() throws {
        let html = """
            <p>See <a data-keep-ref="s1" href="/article#tides">seasonal tides</a>.</p>
            <div data-keep-note="s1"><p>Measured daily<sup><a data-keep-ref="7" href="/article#fn7">7</a></sup>.</p></div>
            <div data-keep-note="7"><p>The tide chart.</p></div>
            """
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map(\.kind), [.paragraph, .note("7"), .note("s1")])
        XCTAssertEqual(blocks.map { String($0.text.characters) }, ["See seasonal tides.", "The tide chart.", "Measured daily⁷."])
        XCTAssertEqual(blocks.first?.text.runs.compactMap(\.link).first?.path, "s1")
        XCTAssertEqual(blocks.last?.text.runs.compactMap(\.link).first?.path, "7")
    }

    func testBareAddressesKeepDestinationsAndCode() throws {
        let url = "https://example.org/an/article?source=here"
        let html = "<p>See \(url) and <a href=\"\(url)\">\(url)</a>.</p><pre>\(url)</pre>"
        let blocks = try ArticleText.parse(Data(html.utf8), base: origin)
        XCTAssertEqual(blocks.map { String($0.text.characters) }, ["See example.org and example.org.", url])
        XCTAssertEqual(blocks.first?.text.runs.compactMap(\.link).map(\.absoluteString), [url, url])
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
        let files = LibraryFiles(session: current, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Story</p>".utf8), id: article)

        let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")!
        var fetched = [URLRequest]()
        let library = Library(current, client: KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) },
                              root: root, outbox: nil, photos: { request in
            fetched.append(request)
            let name = request.url?.lastPathComponent
            let body = name == "gone" ? Data("<html>Not found</html>".utf8) : png
            let length = name == "huge.png" ? ["Content-Length": String(Library.photoLimit + 1)] : nil
            return (try await self.arriving(body),
                    HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: length)!)
        })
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
        do { _ = try await library.photo(URL(string: "https://img.example/huge.png")!, article: article); XCTFail("Kept an oversized photo") }
        catch KeepError.unavailable {}

        let folder = root.appending(path: current.libraryID.uuidString).appending(path: article + ".photos")
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.path))
        try await files.install(.init(revision: 2, entries: [], capabilities: info.capabilities))
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path), "Photos go with their article")
        try await library.close()
    }

    // A response body the way a photo arrives: one byte after another.
    private func arriving(_ body: Data) async throws -> URLSession.AsyncBytes {
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try body.write(to: file)
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }
        return try await URLSession.shared.bytes(from: file).0
    }

    func testPhotoStopsArrivingOnceItIsTooLarge() async throws {
        func reply(_ status: Int = 200, length: Int? = nil) -> HTTPURLResponse {
            HTTPURLResponse(url: origin, statusCode: status, httpVersion: nil,
                            headerFields: length.map { ["Content-Length": String($0)] })!
        }
        let whole = try await Library.read(arriving(Data(count: 1_000)), reply(), limit: 1_000)
        XCTAssertEqual(whole.count, 1_000)
        // One byte over, with no length announced: only reading it shows.
        do { _ = try await Library.read(arriving(Data(count: 1_001)), reply(), limit: 1_000); XCTFail("Kept an oversized photo") }
        catch KeepError.unavailable {}
        // A length over the limit is refused up front, whatever then arrives.
        do { _ = try await Library.read(arriving(Data(count: 10)), reply(length: 1_001), limit: 1_000); XCTFail("Kept an oversized photo") }
        catch KeepError.unavailable {}
        do { _ = try await Library.read(arriving(Data(count: 10)), reply(404), limit: 1_000); XCTFail("Kept an error page") }
        catch KeepError.unavailable {}
    }

    @MainActor func testRecentArticlesArePreparedToOpenComplete() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let current = session
        let elsewhere = Entry(bookmark: .init(id: "32345678-1234-4234-8234-123456789abc", title: "Elsewhere",
                                              url: URL(string: "https://news.test/b")!, bucket: "reading",
                                              created_at: "2026-12-12T00:00:00.000Z", extraction_status: "complete",
                                              share_url: nil),
                              article: .init(id: "42345678-1234-4234-8234-123456789abc", status: "complete",
                                             word_count: 10, author: nil, published_date: nil, preview: false),
                              narration: nil)
        let files = LibraryFiles(session: current, root: root)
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

    @MainActor
    func testOfflineAppChangesSurviveRelaunchAndReconcileAfterVerification() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let outbox = newOutbox()
        let second = try JSONDecoder().decode(Entry.self, from: Data(try json(entry)
            .replacingOccurrences(of: id, with: UUID().uuidString)
            .replacingOccurrences(of: article, with: UUID().uuidString).utf8))
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry, second], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Local copy</p>".utf8), id: article)
        try await files.saveArticle(Data("<p>Second</p>".utf8), id: XCTUnwrap(second.readable?.id))
        let disconnected = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let library = Library(account, client: disconnected, root: root, outbox: outbox)
        await library.refresh()
        try library.add(page("later", html: nil))
        try await library.edit([entry], title: "The local title")
        try await library.edit([second], title: nil)
        await library.refresh()
        XCTAssertEqual(library.waiting, 3)
        let offline = Library(account, client: disconnected, root: root, outbox: outbox)
        await offline.refresh()
        XCTAssertEqual(offline.entries.map(\.title), ["The local title"])
        XCTAssertEqual(offline.waiting, 3)
        XCTAssertEqual(offline.rows.articleCount, 1)
        XCTAssertEqual(offline.downloadedArticles, 1)
        XCTAssertEqual(offline.articles.count, 2, "Keep both until the deletion is acknowledged")
        let text = try await offline.body(article)
        XCTAssertEqual(text, Data("<p>Local copy</p>".utf8))

        var serverEntry = entry
        serverEntry.bookmark.title_source = "user"
        serverEntry.bookmark.title = "The local title"
        let server = try json(info)
        let revision = #"{"revision":4}"#
        let updated = #"{"revision":4,"items":[\#(try json(serverEntry))],"next_cursor":null}"#
        var requests = [URLRequest]()
        let connection = api([server, #"{"revision":1}"#, saved("queued"), "ok", "ok",
                              server, revision, updated]) { requests.append($0) }
        let online = Library(account, client: connection.client, root: root, outbox: outbox)
        await online.refresh()
        await online.downloads?.value
        XCTAssertEqual(Array(requests.prefix(5)).map(\.httpMethod), ["GET", "GET", "POST", "PATCH", "DELETE"])
        XCTAssertEqual(requests.first?.url?.path, "/api/instance")
        XCTAssertEqual(online.waiting, 0)
        XCTAssertEqual(online.entries.map(\.title), ["The local title"])
        let stored = try await online.files.open()
        XCTAssertTrue(stored.edits.isEmpty)
        XCTAssertEqual(stored.snapshot?.revision, 4)
        try await online.close()
    }

    @MainActor
    func testSameAccountCanRecoverAnUnsentRenameAfterExpiry() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session, outbox = newOutbox()
        let initial = Entry(bookmark: entry.bookmark, article: nil, narration: nil)
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [initial], capabilities: info.capabilities))
        _ = try await files.changeEdits(adding: [LibraryEdit(initial, title: "My local title")])
        let server = try json(info)
        let expired = Library(account, client: api([server, "expired"]).client, root: root, outbox: outbox)
        await expired.refresh()
        XCTAssertTrue(expired.expired)
        XCTAssertEqual(expired.waiting, 1)
        // AccountView closes this library on expiry. The next login gets a fresh library ID.
        try await expired.close(keepEdits: true)
        _ = try await LibraryFiles.restoreSession(root: root) { nil }
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appending(path: account.libraryID.uuidString).path))
        let next = session
        XCTAssertNotEqual(next.libraryID, account.libraryID)
        XCTAssertEqual(Outbox.owner(next), Outbox.owner(account))
        var renamed = initial
        renamed.bookmark.title = "My local title"
        renamed.bookmark.title_source = "user"
        let rev1 = #"{"revision":1}"#, rev2 = #"{"revision":2}"#
        var writes = [URLRequest]()
        let connection = api([
            server, rev1, #"{"revision":1,"items":[\#(try json(initial))],"next_cursor":null}"#,
            #"{"item":\#(try json(renamed))}"#,
            server, rev2, #"{"revision":2,"items":[\#(try json(renamed))],"next_cursor":null}"#
        ]) { if $0.httpMethod != "GET" { writes.append($0) } }
        let signedIn = Library(next, client: connection.client, root: root, outbox: outbox)
        await signedIn.refresh()
        XCTAssertEqual(writes.map(\.httpMethod), ["PATCH"])
        XCTAssertEqual(signedIn.waiting, 0)
        XCTAssertEqual(signedIn.entries.first?.title, "My local title")
        try await signedIn.close()
    }

    func testPendingEditsArePrivateAndExplicitSignOutRemovesThem() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        let deletion = LibraryEdit(entry, title: nil)
        _ = try await files.changeEdits(adding: [deletion])
        try await files.close(keepEdits: true)
        let restored = Instance(capabilities: info.capabilities, id: info.id, epoch: "new",
                                protocol: 1, setup_required: false, limits: info.limits)
        for different in [
            Session(origin: origin, instance: info, libraryID: UUID(), token: "other",
                    user: .init(id: "someone else", email: "other@example.test")),
            Session(origin: origin, instance: restored, libraryID: UUID(), token: "other", user: account.user)
        ] {
            let other = LibraryFiles(session: different, root: root)
            let local = try await other.open()
            XCTAssertTrue(local.edits.isEmpty)
            try await other.close()
        }
        let again = LibraryFiles(session: session, root: root)
        let recovered = try await again.open()
        XCTAssertEqual(recovered.edits, [deletion])
        try await again.close()
        let fresh = try await LibraryFiles(session: session, root: root).open()
        XCTAssertTrue(fresh.edits.isEmpty)
    }

    @MainActor
    func testAQueuedRenameDeleteAndResaveUseServerVersionsAndKeepTheNewSave() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session, outbox = newOutbox()
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        var initial = entry
        initial.bookmark.updated_at = "2026-12-12T00:00:00.000Z"
        try await files.install(.init(revision: 1, entries: [initial], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>On the phone</p>".utf8), id: article)
        var renamed = initial
        renamed.bookmark.title = "Edited"
        renamed.bookmark.title_source = "user"
        renamed.bookmark.updated_at = "2026-12-14T00:00:00.000Z"
        _ = try await files.changeEdits(adding: [
            LibraryEdit(initial, title: renamed.title), LibraryEdit(renamed, title: nil)
        ])
        try outbox.add(SharedPage(initial.bookmark.url)!, for: account)
        let server = try json(info), empty = #"{"revision":3,"items":[],"next_cursor":null}"#
        let removed = #"{"revision":3}"#, latest = #"{"revision":4}"#
        let newID = UUID().uuidString
        let newItem = try json(Entry(bookmark: initial.bookmark, article: nil, narration: nil))
            .replacingOccurrences(of: id, with: newID)
        var writes = [URLRequest]()
        let connection = api([
            server, #"{"revision":1}"#, #"{"item":\#(try json(renamed))}"#, "ok",
            server, removed, empty, saved("queued", bookmark: newID),
            server, latest, #"{"revision":4,"items":[\#(newItem)],"next_cursor":null}"#
        ]) { if $0.httpMethod != "GET" { writes.append($0) } }
        let phone = Library(account, client: connection.client, root: root, outbox: outbox)
        await phone.refresh()
        XCTAssertEqual(writes.map(\.httpMethod), ["PATCH", "DELETE", "POST"])
        XCTAssertEqual(writes.first?.value(forHTTPHeaderField: "X-URL-Keep-Updated"), initial.bookmark.updated_at)
        let remove = try XCTUnwrap(writes.first { $0.httpMethod == "DELETE" })
        XCTAssertEqual(remove.value(forHTTPHeaderField: "X-URL-Keep-Updated"), renamed.bookmark.updated_at)
        XCTAssertEqual(remove.value(forHTTPHeaderField: "X-URL-Keep-Base"), article)
        XCTAssertEqual(phone.waiting, 0)
        XCTAssertEqual(phone.entries.map(\.id), [newID])
        try await phone.close()
    }

    @MainActor
    func testInterruptedSyncAfterSendingAPageKeepsItReadableWithoutSendingTwice() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session, outbox = newOutbox()
        try outbox.add(page("paper"), for: account)
        let server = try json(info), empty = #"{"revision":1,"items":[],"next_cursor":null}"#, v1 = #"{"revision":1}"#
        let interrupted = api([server, v1, empty, saved("queued"), saved("captured", copy: article), "down"])
        let phone = Library(account, client: interrupted.client, root: root, outbox: outbox)
        await phone.refresh()
        XCTAssertEqual(phone.unsent.first?.sent, true)
        let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let reopened = Library(account, client: offline, root: root, outbox: outbox)
        await reopened.refresh()
        XCTAssertEqual(reopened.unsent.first?.html, page("paper").html)
        let v2 = #"{"revision":2}"#
        let newItem = try json(Entry(bookmark: entry.bookmark, article: nil, narration: nil))
        let restored = api([server, v2, #"{"revision":2,"items":[\#(newItem)],"next_cursor":null}"#]) {
            XCTAssertEqual($0.httpMethod, "GET")
        }
        let online = Library(account, client: restored.client, root: root, outbox: outbox)
        await online.refresh()
        XCTAssertEqual(online.waiting, 0)
        XCTAssertEqual(online.entries.first?.id, id)
        try await online.close()
    }

    @MainActor
    func testLargeLibraryLaunchPageAlwaysBelongsToTheIndexAndIncludesPendingEdits() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        var items = [entry]
        for index in 1...1000 {
            let bookmark = Entry.Bookmark(id: UUID().uuidString, title: "Save \(index)",
                                          url: URL(string: "https://news.test/\(index)")!, bucket: "reading",
                                          created_at: entry.bookmark.created_at, extraction_status: nil, share_url: nil)
            items.append(Entry(bookmark: bookmark, article: nil, narration: nil))
        }
        try await files.install(.init(revision: 1, entries: items, capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Recent</p>".utf8), id: article)
        _ = try await files.changeEdits(adding: [LibraryEdit(entry, title: "Local title"), LibraryEdit(items[1], title: nil)])
        var preview = [Entry]()
        let opened = try await files.open { page in
            XCTAssertEqual(page.snapshot?.entries.count, 100)
            XCTAssertNil(page.snapshot?.revision)
            XCTAssertEqual(page.articles, [self.article])
            preview = LibraryEdit.applying(page.edits, to: page.snapshot?.entries ?? [])
        }
        XCTAssertEqual(preview.count, 99)
        XCTAssertEqual(preview.first?.title, "Local title")
        XCTAssertEqual(opened.snapshot?.entries.count, 1001)
        let rows = LibraryRows(items)
        var visited = 0
        let matches = rows.filtered(limit: 121) { _ in visited += 1; return visited % 2 == 0 }
        XCTAssertEqual(matches.count, 121)
        XCTAssertEqual(visited, 242)
        XCTAssertEqual(rows.articleCount, 1)
        let replacement = UUID().uuidString
        items[0] = try JSONDecoder().decode(Entry.self, from: Data(try json(entry)
            .replacingOccurrences(of: article, with: replacement).utf8))
        try await files.install(.init(revision: 2, entries: items, capabilities: info.capabilities,
                                      previousArticles: [replacement: try XCTUnwrap(entry.readable)]))
        var showedPrevious = false
        _ = try await files.open { page in
            showedPrevious = true
            XCTAssertEqual(page.snapshot?.previousArticles?[replacement]?.id, self.article)
            XCTAssertEqual(page.articles, [self.article])
        }
        XCTAssertTrue(showedPrevious)
        items[0] = entry
        let cache = root.appending(path: account.libraryID.uuidString + "/recent")
        let old = try Data(contentsOf: cache)
        items.remove(at: 2)
        try await files.install(.init(revision: 2, entries: items, capabilities: info.capabilities))
        XCTAssertFalse(FileManager.default.fileExists(atPath: cache.path))
        for invalid in [old, Data("broken".utf8)] {
            try invalid.write(to: cache)
            let current = try await files.open { _ in XCTFail("Stale or unreadable page") }
            XCTAssertEqual(current.snapshot?.revision, 2)
            XCTAssertEqual(current.snapshot?.entries.count, 1000)
            XCTAssertEqual(current.articles, [article])
        }
    }

    @MainActor
    func testFirstLoginKeepsRecentSavesWhenLaterPagesFailAndResumesAtTheCursor() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer {
            UserDefaults.standard.set(previous, forKey: "downloads")
            try? FileManager.default.removeItem(at: root)
        }
        let account = session
        let server = try json(info)
        let rev = #"{"revision":3}"#
        let first = #"{"revision":3,"items":[\#(try json(entry))],"next_cursor":"next-page"}"#
        let articleID = article
        let client = KeepClient(origin: origin) { request in
            let url = request.url!
            let text: String
            switch url.lastPathComponent {
            case "instance": text = server
            case "revision": text = rev
            case "manifest" where url.query == nil: text = first
            case "manifest": throw URLError(.networkConnectionLost)
            case "body" where url.path.contains(articleID): text = "<p>Recent save</p>"
            default: throw KeepError.invalidRequest
            }
            return (Data(text.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let library = Library(account, client: client, root: root)
        library.policy = .opened
        await library.refresh()
        XCTAssertEqual(library.entries.map(\.id), [id])
        XCTAssertNil(library.snapshot?.revision)
        XCTAssertEqual(library.snapshot?.firstPage?.cursor, "next-page")
        _ = try await library.body(article)
        let other = try json(entry).replacingOccurrences(of: id, with: UUID().uuidString)
            .replacingOccurrences(of: article, with: UUID().uuidString)
        let second = #"{"revision":3,"items":[\#(other)],"next_cursor":"third-page"}"#
        var queries = [String?]()
        let restored = api([server, rev, second, "down"]) {
            if $0.url?.lastPathComponent == "manifest" { queries.append($0.url?.query) }
        }
        let phone = Library(account, client: restored.client, root: root)
        await phone.refresh()
        XCTAssertEqual(queries, ["cursor=next-page", "cursor=third-page"])
        XCTAssertEqual(phone.entries.count, 2)
        XCTAssertEqual(phone.articles, [article])
        XCTAssertNil(phone.snapshot?.revision)
        XCTAssertEqual(phone.snapshot?.firstPage?.cursor, "third-page")

        // After two interruptions and two relaunches, only the last page is missing.
        let last = #"{"revision":3,"items":[],"next_cursor":null}"#
        queries = []
        let resumed = api([server, rev, last]) {
            if $0.url?.lastPathComponent == "manifest" { queries.append($0.url?.query) }
        }
        let ready = Library(account, client: resumed.client, root: root)
        await ready.refresh()
        await ready.downloads?.value
        XCTAssertEqual(queries, ["cursor=third-page"])
        XCTAssertEqual(ready.entries.count, 2)
        XCTAssertEqual(ready.articles, [article])
        XCTAssertEqual(ready.snapshot?.revision, 3)
        XCTAssertNil(ready.snapshot?.firstPage)
        try await ready.close()
    }

    @MainActor
    func testRequestedDownloadSurvivesOfflineRelaunchAndNewCopyEvenWithAutomaticDownloadsOff() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer {
            UserDefaults.standard.set(previous, forKey: "downloads")
            try? FileManager.default.removeItem(at: root)
        }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        let disconnected = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let phone = Library(account, client: disconnected, root: root)
        phone.policy = .opened
        await phone.refresh()
        let queued = try await phone.queueOfflineRead(entry)
        XCTAssertTrue(queued)
        XCTAssertTrue(phone.requested.contains(id))
        let replacement = UUID().uuidString
        let changed = try json(entry).replacingOccurrences(of: article, with: replacement)
        let rev = #"{"revision":2}"#
        let online = api([try json(info), rev, #"{"revision":2,"items":[\#(changed)],"next_cursor":null}"#, "<p>On the phone</p>"])
        let reopened = Library(account, client: online.client, root: root)
        await reopened.refresh()
        await reopened.downloads?.value
        XCTAssertTrue(reopened.requested.isEmpty)
        XCTAssertEqual(reopened.articles, [replacement])
        let offline = Library(account, client: disconnected, root: root)
        await offline.refresh()
        XCTAssertTrue(offline.requested.isEmpty)
        let saved = try XCTUnwrap(offline.entries.first)
        XCTAssertTrue(offline.downloaded(saved))
        let queuedAgain = try await offline.queueOfflineRead(saved)
        XCTAssertFalse(queuedAgain)
        let blocks = try await offline.blocks(saved)
        XCTAssertEqual(blocks.map { String($0.text.characters) }, ["On the phone"])
        try await offline.close()
    }

    @MainActor
    func testInterruptedReadQueuesTheCopyWithoutAnotherNetworkRequest() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer {
            UserDefaults.standard.set(previous, forKey: "downloads")
            try? FileManager.default.removeItem(at: root)
        }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        let connected = api([try json(info), #"{"revision":1}"#])
        let library = Library(account, client: connected.client, root: root)
        library.policy = .opened
        await library.refresh()
        XCTAssertFalse(library.offline)
        let queued = try await library.queueOfflineRead(entry, after: URLError(.networkConnectionLost))
        XCTAssertTrue(queued)
        XCTAssertTrue(library.offline)
        let local = try await files.open()
        XCTAssertEqual(local.requested, [id])
        try await library.close()
    }

    @MainActor
    func testRollingArticleUpdatesKeepOnlyTheLastReadableCopyUntilNewTextIsStored() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer {
            UserDefaults.standard.set(previous, forKey: "downloads")
            try? FileManager.default.removeItem(at: root)
        }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Already available</p>".utf8), id: article)
        let server = try json(info)
        let latest = UUID().uuidString
        for version in 2...3 {
            let revision = #"{"revision":\#(version)}"#
            let next = try json(entry).replacingOccurrences(of: article, with: version == 2 ? UUID().uuidString : latest)
            let lost = api([server, revision, #"{"revision":\#(version),"items":[\#(next)],"next_cursor":null}"#, "down"])
            let phone = Library(account, client: lost.client, root: root)
            phone.policy = .opened
            await phone.refresh()
            await phone.downloads?.value
            let offline = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
            let reopened = Library(account, client: offline, root: root)
            await reopened.refresh()
            let item = try XCTUnwrap(reopened.entries.first)
            XCTAssertTrue(reopened.downloaded(item))
            XCTAssertEqual(reopened.previousArticle(item)?.id, article)
            let blocks = try await reopened.blocks(reopened.readingCopy(item))
            XCTAssertEqual(blocks.map { String($0.text.characters) }, ["Already available"])
        }
        let connected = api([server, #"{"revision":3}"#, "<p>Latest version</p>"])
        let phone = Library(account, client: connected.client, root: root)
        await phone.refresh()
        await phone.downloads?.value
        XCTAssertEqual(phone.articles, [latest])
        XCTAssertNil(phone.previousArticle(try XCTUnwrap(phone.entries.first)))
        let disk = try await files.open()
        XCTAssertEqual(disk.articles, [latest])
        XCTAssertNil(disk.snapshot?.previousArticles?[latest])
        try await phone.close()
    }

    @MainActor
    func testUnreadableEditQueueNeverHidesDownloadsOrGetsOverwritten() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Still here</p>".utf8), id: article)
        let path = files.editFile
        try LibraryFiles.prepareDirectory(path.deletingLastPathComponent())
        let malformed = Data("[".utf8)
        try malformed.write(to: path)
        let disconnected = KeepClient(origin: origin) { _ in throw URLError(.notConnectedToInternet) }
        let library = Library(account, client: disconnected, root: root)
        await library.refresh()
        XCTAssertTrue(library.downloaded(entry))
        XCTAssertNotNil(library.issue)
        do {
            try await library.edit([entry], title: "New")
            XCTFail("Should not overwrite a queue we cannot read")
        } catch KeepError.storage {}
        XCTAssertEqual(try Data(contentsOf: library.files.editFile), malformed)
        try await library.close()
    }

    @MainActor
    func testOfflineDeleteDoesNotRemoveAReplacementCopy() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        try await files.saveArticle(Data("<p>Keep on conflict</p>".utf8), id: article)
        _ = try await files.changeEdits(adding: [LibraryEdit(entry, title: nil)])
        let newer = try json(entry).replacingOccurrences(of: article, with: UUID().uuidString)
        let rev = #"{"revision":2}"#
        let connection = api([try json(info), rev, #"{"revision":2,"items":[\#(newer)],"next_cursor":null}"#])
        let library = Library(account, client: connection.client, root: root)
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        library.policy = .opened
        await library.refresh()
        XCTAssertNotNil(library.issue)
        XCTAssertEqual(library.entries.map(\.id), [id])
        XCTAssertEqual(library.downloadedArticles, 1)
        XCTAssertEqual(library.previousArticle(try XCTUnwrap(library.entries.first))?.id, article)
        XCTAssertEqual(library.waiting, 0)
        try await library.close()
    }

    @MainActor
    func testDownloadSharesTextWithReaderAndDoesNotWaitForPhotos() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let current = session
        let first = try json(entry)
        let other = UUID().uuidString
        let second = first.replacingOccurrences(of: id, with: UUID().uuidString)
            .replacingOccurrences(of: article, with: other)
        let server = try json(info)
        let manifest = #"{"revision":1,"items":[\#(first),\#(second)],"next_cursor":null}"#
        let held = AsyncStream<Void>.makeStream()
        let photo = AsyncStream<Void>.makeStream()
        defer { held.continuation.finish(); photo.continuation.finish() }
        let started = expectation(description: "First download")
        let otherReady = expectation(description: "Second request while the first is stalled")
        let photoStarted = expectation(description: "Photo download")
        let articleID = article
        let client = KeepClient(origin: origin) { request in
            let url = request.url!
            let body: String
            switch url.lastPathComponent {
            case "instance": body = server
            case "revision": body = #"{"revision":1}"#
            case "manifest": body = manifest
            case "body" where url.path.contains(articleID):
                started.fulfill()
                for await _ in held.stream { break }
                body = #"<p>First</p><img src="https://example.test/photo">"#
            case "body":
                otherReady.fulfill()
                body = "<p>Second</p>"
            default: throw KeepError.invalidRequest
            }
            return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let library = Library(current, client: client, root: root, photos: { _ in
            photoStarted.fulfill()
            for await _ in photo.stream { break }
            throw KeepError.unavailable
        })
        library.policy = .recent
        await library.refresh()
        await fulfillment(of: [started, otherReady], timeout: 3)
        let reader = Task { try await library.body(articleID) }
        await Task.yield()
        held.continuation.finish()
        await fulfillment(of: [photoStarted], timeout: 3)
        XCTAssertEqual(library.articles, [articleID, other])
        let read = try await reader.value
        XCTAssertTrue(String(decoding: read, as: UTF8.self).contains("First"))
        photo.continuation.finish()
        await library.downloads?.value
        await library.clearDownloads()
        XCTAssertNil(library.layout(articleID))
        XCTAssertTrue(library.articles.isEmpty)
        try await library.close()
    }

    func testOfflineLaunchReplacementAndSignOut() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let account = session
        let files = LibraryFiles(session: account, root: root)
        _ = try await files.open()
        try await files.install(.init(revision: 1, entries: [entry], capabilities: info.capabilities))
        let data = Data("private".utf8)
        try await files.saveArticle(data, id: article)
        let place = ReadingPlace(block: 3, count: 15, atEnd: false)
        try await files.savePlaces([article: place])
        let reopened = LibraryFiles(session: account, root: root)
        let local = try await reopened.open()
        XCTAssertEqual(local.articles, [article])
        XCTAssertEqual(local.places[article], place)
        let copy = await reopened.article(article)
        XCTAssertEqual(copy, data)
        let other = LibraryFiles(session: session, root: root)
        let otherLocal = try await other.open()
        XCTAssertTrue(otherLocal.articles.isEmpty)
        XCTAssertNil(otherLocal.snapshot)
        try await reopened.install(.init(revision: 2, entries: [], capabilities: info.capabilities))
        let pruned = try await reopened.open()
        XCTAssertTrue(pruned.articles.isEmpty)
        try await reopened.close()
        do { try await reopened.saveArticle(data, id: article); XCTFail("Recreated deleted library") }
        catch is CancellationError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appending(path: account.libraryID.uuidString).path))
    }
}

extension LibraryTests {
    private func post(_ postID: String, title: String? = nil) -> Entry {
        let x = XSummary(post_id: postID, title: "Native Article", handle: "answer", article: true,
                         name: "Reader Test", status: "ready", words: 543, group_id: id, version: article,
                         expires_at: Date.now.addingTimeInterval(86400).timeIntervalSince1970 * 1000, count: 2)
        return Entry(bookmark: .init(id: UUID().uuidString, title: title ?? "X", url: URL(string: "https://x.com/answer/status/" + postID)!,
                                     bucket: "reading", created_at: "2026-12-10T10:00:00.000Z", extraction_status: nil,
                                     x: x, title_source: title != nil ? "user" : "client"), article: nil, narration: nil)
    }

    private var xCopy: String {
        """
        {"version":"\(article)","checked_at":1000,"earlier":false,"later":false,"branches":[],
         "images":{"photo":"data:image/png;base64,YWJj"},"posts":[
          {"id":"101","author_id":"10","name":"Reader Test","handle":"answer","published":"","parts":[],
           "media":[],"sensitive":false,"preview":false,"parent":null,"headline":"Native Article",
           "blocks":[{"kind":"heading","parts":[{"text":"First section"}]},
                     {"kind":"list","parts":[{"text":"Detail","bold":true}]},
                     {"kind":"code","parts":[{"text":"let t = 42"}]}]},
          {"id":"102","author_id":"10","name":"Reader Test","handle":"answer","published":"",
           "parent":"101","parts":[{"text":"First paragraph.\\n\\nNext paragraph."}],"media":[],
           "sensitive":false,"preview":false}]}
        """
    }

    func testXLibraryKeepsOriginalLinksOnRenameAcrossOneGroup() throws {
        let head = post("101", title: "My choice")
        let tail = post("102")
        let rows = Entry.grouped([tail, entry, head])
        XCTAssertEqual(rows.map(\.title), ["My choice", "Tides"])
        XCTAssertEqual(rows[0].id, tail.id)
        XCTAssertEqual(rows[0].bookmark.url, tail.bookmark.url)
        XCTAssertEqual(rows[0].saves(in: [tail, entry, head]).map(\.id), [tail.id, head.id])
        XCTAssertNil(rows[0].readable)
        XCTAssertEqual(rows[0].x?.label, "Article · 3 min")
        for query in ["reader test", "@answer", "101", "My choice"] {
            XCTAssertEqual(Entry.grouped([tail, head], search: query).map(\.id), [tail.id])
        }
    }

    func testXReaderOffersAnOutlineForThreadsAndArticleHeadingsOnly() throws {
        let copy = try XThread.decode(Data(xCopy.utf8), for: XCTUnwrap(post("102").x))
        func alone(_ post: XThread.Post) -> XThread {
            XThread(version: copy.version, checked_at: copy.checked_at, earlier: false, later: false,
                    branches: [], posts: [post], images: copy.images)
        }
        XCTAssertTrue(copy.hasOutline)
        XCTAssertTrue(alone(copy.posts[0]).hasOutline)
        XCTAssertFalse(alone(copy.posts[1]).hasOutline)
    }

    func testXReaderKeepsExactSectionIDsAndRejectsWrongVersionOrAnchor() throws {
        let data = Data(xCopy.utf8)
        let x = try XCTUnwrap(post("102").x)
        let copy = try XThread.decode(data, for: x)
        XCTAssertEqual(copy.sections.map(\.id), ["101", "101:b0", "101:b1", "101:b2", "102", "102:p0", "102:p1"])
        XCTAssertEqual(copy.posts.first?.blocks?.first?.title, "First section")
        XCTAssertEqual(copy.posts.first?.blocks?[1].parts.first?.bold, true)
        XCTAssertEqual(copy.image("photo"), Data("abc".utf8))
        XCTAssertNil(XThread.link("javascript:alert()"))
        XCTAssertNil(XThread.link("file:///private"))
        XCTAssertNil(XThread.link("https://somebody@example.com"))
        XCTAssertThrowsError(try XThread.decode(data, for: post("103").x!))
        var other = x
        other.version = UUID().uuidString
        XCTAssertThrowsError(try XThread.decode(data, for: other))
        other = x
        other.expires_at = 1000
        XCTAssertThrowsError(try XThread.decode(data, for: other))
        XCTAssertThrowsError(try XThread.decode(Data(xCopy.replacingOccurrences(of: "\"parent\":\"101\"",
                                        with: "\"parent\":\"104\"").utf8), for: x))
    }

    @MainActor
    func testXDownloadOncePerGroupOfflineReopenRemovalAndSignOut() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let previous = UserDefaults.standard.string(forKey: "downloads")
        defer { UserDefaults.standard.set(previous, forKey: "downloads") }
        let head = post("101")
        let tail = post("102")
        let page = #"{"revision":1,"items":[\#(try json(tail)),\#(try json(head))],"next_cursor":null}"#
        let server = try json(info)
        let rev = #"{"revision":1}"#
        var requests = [URL]()
        let api = api([server, rev, page, xCopy, server, rev]) { request in
            if request.url?.lastPathComponent == "x" { requests.append(request.url!) }
        }
        let library = Library(api.session, client: api.client, root: root, outbox: nil)
        library.policy = .recent
        await library.refresh()
        await library.downloads?.value
        XCTAssertNil(library.downloadError)
        XCTAssertEqual(library.threads, [article])
        XCTAssertEqual(requests.map(\.path), ["/api/bookmarks/\(tail.id)/x"])
        XCTAssertEqual(requests.first?.query, "version=" + article)
        library.rememberX("101:b2", in: tail)
        await library.refresh()
        let offline = Library(api.session, client: KeepClient(origin: origin) { _ in
            throw URLError(.notConnectedToInternet)
        }, root: root, outbox: nil)
        await offline.refresh()
        XCTAssertEqual(offline.threads, [article])
        XCTAssertEqual(offline.xPlaces[head.id], "101:b2")
        let local = try await offline.thread(head)
        XCTAssertEqual(local.image("photo"), Data("abc".utf8))
        XCTAssertEqual(local.posts.count, 2)
        try await offline.files.install(.init(revision: 2, entries: [], capabilities: offline.capabilities))
        let empty = try await offline.files.open()
        XCTAssertTrue(empty.threads.isEmpty)
        do { _ = try await offline.thread(head); XCTFail("Removed version") }
        catch KeepError.changed {}
        try await offline.close()
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appending(path: api.session.libraryID.uuidString).path))
    }
}
