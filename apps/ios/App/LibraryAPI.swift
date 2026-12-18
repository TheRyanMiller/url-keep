import Foundation

struct Entry: Codable, Identifiable {
    struct Video: Codable {
        let provider: String
        let id: String
        let start: Int
    }

    struct Bookmark: Codable {
        let id: String
        var title: String
        let url: URL
        let bucket: String
        let created_at: String
        let extraction_status: String?
        // The live reader link, when this save is shared.
        var share_url: URL?
        var site_name: String? = nil
        var image_url: String? = nil
        var video: Video? = nil
        var x: XSummary? = nil
        var title_source: String? = nil
        var updated_at: String? = nil
    }

    struct Article: Codable {
        let id: String
        let status: String
        let word_count: Int
        let author: String?
        let published_date: String?
        // The copy may stop where the site's paywall or sign-up prompt began.
        let preview: Bool
    }

    struct Recording: Codable {
        let id: String
        let article_id: String
        let byte_size: Int
        let sha256: String
        var duration_ms: Int? = nil

        /// How long the recording runs, to the minute.
        var minutes: Int? { duration_ms.map { max(1, Int((Double($0) / 60_000).rounded())) } }
    }

    var bookmark: Bookmark
    let article: Article?
    let narration: Recording?

    var id: String { bookmark.id }
    var title: String {
        if let x, bookmark.title_source != "user" { return x.title }
        return bookmark.title.isEmpty ? domain : bookmark.title
    }
    var domain: String {
        let host = bookmark.url.host ?? bookmark.url.absoluteString
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
    var readable: Article? { article?.status == "complete" ? article : nil }
    var savedDate: Date? {
        let format = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        return (try? format.parse(bookmark.created_at)) ?? (try? Date(bookmark.created_at, strategy: .iso8601))
    }
    var video: Bool { bookmark.bucket == "videos" }
    /// The picture a list row shows beside the title.
    var picture: URL? {
        guard let raw = bookmark.image_url, let url = URL(string: raw), url.scheme == "https" else { return nil }
        return url
    }
    var pending: Bool { bookmark.extraction_status == "pending" || x?.status == "loading" }
    var failed: Bool { bookmark.extraction_status == "failed" && x == nil }
    var shared: Bool { bookmark.share_url != nil }
    var preview: Bool { readable?.preview == true }
    var minutes: Int { max(1, Int(ceil(Double(article?.word_count ?? 0) / 230))) }

    func matches(_ query: String) -> Bool {
        query.isEmpty || title.localizedStandardContains(query) ||
            bookmark.url.absoluteString.localizedStandardContains(query) ||
            bookmark.site_name?.localizedStandardContains(query) == true ||
            x?.name?.localizedStandardContains(query) == true ||
            x?.handle.map { ("@" + $0).localizedStandardContains(query) } == true ||
            article?.author?.localizedStandardContains(query) == true
    }
}

struct LibrarySnapshot: Codable {
    var revision: Int?
    var entries: [Entry]
    let capabilities: Instance.Capabilities
    // Older indices predate recording durations. A server can still legitimately omit one.
    var format: Int? = 1
}

struct LibraryAPI {
    let session: Session
    let client: KeepClient

    init(_ session: Session, client: KeepClient? = nil) {
        self.session = session
        self.client = client ?? KeepClient(origin: session.origin, captureBytes: session.instance.limits.capture_bytes)
    }

    private func revision() async throws -> Int {
        struct Response: Decodable { let revision: Int }
        let data = try await client.request("sync/revision", token: session.token)
        return try JSONDecoder().decode(Response.self, from: data).revision
    }

    // A cursor belongs to one pass. Never install a mixture of different revisions.
    func sync(after previous: LibrarySnapshot?) async throws -> LibrarySnapshot? {
        let info = try await client.discover()
        guard info.id == session.instance.id, info.epoch == session.instance.epoch,
              !info.setup_required else { throw KeepError.signIn }
        var start = try await revision()
        if start == previous?.revision && info.capabilities == previous?.capabilities { return nil }
        for _ in 0..<3 {
            let entries = try await manifest()
            let end = try await revision()
            if start == end {
                return LibrarySnapshot(revision: end, entries: entries, capabilities: info.capabilities)
            }
            start = end
        }
        throw KeepError.changed
    }

    private func manifest() async throws -> [Entry] {
        struct Page: Decodable { let items: [Entry]; let next_cursor: String? }
        var entries = [Entry]()
        var ids = Set<String>()
        var cursors = Set<String>()
        var query = [URLQueryItem]()
        while true {
            let data = try await client.request("sync/manifest", token: session.token, query: query)
            let page = try JSONDecoder().decode(Page.self, from: data)
            guard page.items.count <= 100 else { throw KeepError.incompatible }
            for entry in page.items {
                guard UUID(uuidString: entry.id) != nil, SharedPage(entry.bookmark.url) != nil,
                      entry.bookmark.x.map({ $0.valid && entry.bookmark.url.xAddress != nil && entry.readable == nil }) ?? true,
                      entry.article.map({ UUID(uuidString: $0.id) != nil }) ?? true,
                      entry.narration.map({ UUID(uuidString: $0.id) != nil && $0.article_id == entry.readable?.id }) ?? true
                else { throw KeepError.incompatible }
                if ids.insert(entry.id).inserted { entries.append(entry) }
            }
            guard let cursor = page.next_cursor else { return entries }
            guard !page.items.isEmpty, cursors.count < 250, cursors.insert(cursor).inserted else {
                throw KeepError.incompatible
            }
            query = [URLQueryItem(name: "cursor", value: cursor)]
        }
    }

    func body(_ id: String) async throws -> Data {
        let data = try await client.request("articles/\(id)/body", token: session.token)
        guard (1...1_500_000).contains(data.count) else { throw KeepError.incompatible }
        return data
    }

    func rename(_ entry: Entry, to title: String) async throws {
        _ = try await client.request("bookmarks/\(entry.id)", method: "PATCH", token: session.token,
                                     json: ["title": title])
    }

    func remove(_ entry: Entry) async throws {
        // Already deleted elsewhere counts as deleted.
        _ = try await client.request("bookmarks/\(entry.id)", method: "DELETE", token: session.token,
                                     allowMissing: true)
    }

    func retry(_ entry: Entry) async throws {
        _ = try await client.request("bookmarks/\(entry.id)/extract", method: "POST", token: session.token)
    }

    func share(_ entry: Entry, publish: Bool = false) async throws -> URL? {
        struct Response: Decodable {
            struct Item: Decodable { let enabled: Bool; let share_url: URL? }
            let item: Item
        }
        guard let article = entry.readable else { throw KeepError.changed }
        let data = try await client.request("bookmarks/\(entry.id)/share", method: publish ? "PUT" : "GET",
                                            token: session.token, json: publish ? ["article_id": article.id] : nil)
        guard let item = try? JSONDecoder().decode(Response.self, from: data).item else {
            throw KeepError.invalidShare
        }
        if !item.enabled && !publish && item.share_url == nil { return nil }
        guard item.enabled, let url = item.share_url, let link = checked(url) else { throw KeepError.invalidShare }
        return link
    }

    // The save's live reader link, if it points at this server.
    func readerLink(_ entry: Entry) -> URL? { entry.bookmark.share_url.flatMap(checked) }

    private func checked(_ url: URL) -> URL? {
        guard url.path.wholeMatch(of: #/\/s\/[a-f0-9]{32}/#) != nil,
              let origin = try? client.serverFor(url, path: url.path) else { return nil }
        return origin.appending(path: url.path)
    }

    func revoke(_ entry: Entry) async throws {
        _ = try await client.request("bookmarks/\(entry.id)/share", method: "DELETE", token: session.token)
    }
}

/// The heading a saved item falls under, by the day it was saved.
enum SavedGroup {
    static func title(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date),
                                           to: calendar.startOfDay(for: now)).day ?? 0
        if days <= 0 { return "Today" }
        if days == 1 { return "Yesterday" }
        if days < 7 { return "This week" }
        let thisYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        var format = Date.FormatStyle.dateTime.month(.wide)
        format.calendar = calendar
        format.timeZone = calendar.timeZone
        return date.formatted(thisYear ? format : format.year())
    }
}
