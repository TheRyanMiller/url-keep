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
    // A verified prefix and the cursor for the next missing page on first login.
    struct FirstPage: Codable {
        let revision: Int
        let cursor: String
    }
    var revision: Int?
    var entries: [Entry]
    let capabilities: Instance.Capabilities
    // Older indices predate recording durations. A server can still legitimately omit one.
    var format: Int? = 1
    // Keep refreshing previously downloaded saves even outside the automatic download window.
    var replacements: Set<String>?
    // Current article ID to the last readable version of this same bookmark.
    var previousArticles: [String: Entry.Article]?
    // The last verified snapshot, when a local edit has been acknowledged since then.
    var baseRevision: Int?
    var firstPage: FirstPage?
}

struct LibraryAPI {
    let session: Session
    let client: KeepClient

    init(_ session: Session, client: KeepClient? = nil) {
        self.session = session
        self.client = client ?? KeepClient(origin: session.origin, captureBytes: session.instance.limits.capture_bytes)
    }

    private struct Revision: Decodable {
        struct Changes: Decodable {
            let since: Int
            let items: [Entry]
            let removed: [String]
        }
        let revision: Int
        let changes: Changes?
    }

    private func revision(since: Int? = nil) async throws -> Revision {
        let query = since.map { [URLQueryItem(name: "since", value: String($0))] } ?? []
        let data = try await client.request("sync/revision", token: session.token, query: query)
        return try JSONDecoder().decode(Revision.self, from: data)
    }

    private func valid(_ entry: Entry) -> Bool {
        UUID(uuidString: entry.id) != nil && SharedPage(entry.bookmark.url) != nil &&
        (entry.bookmark.x.map { $0.valid && entry.bookmark.url.xAddress != nil && entry.readable == nil } ?? true) &&
        (entry.article.map { UUID(uuidString: $0.id) != nil } ?? true) &&
        (entry.narration.map { UUID(uuidString: $0.id) != nil && $0.article_id == entry.readable?.id } ?? true)
    }

    private func merge(_ changes: Revision.Changes, into existing: [Entry]) -> [Entry]? {
        let ids = changes.removed + changes.items.map(\.id)
        let touched = Set(ids)
        guard (1...100).contains(ids.count), ids.count == touched.count,
              changes.removed.allSatisfy({ UUID(uuidString: $0) != nil }),
              changes.items.allSatisfy(valid) else { return nil }
        var updated = existing.filter { !touched.contains($0.id) }
        updated.append(contentsOf: changes.items)
        let articles = updated.compactMap { $0.article?.id }
        guard Set(articles).count == articles.count else { return nil }
        updated.sort { first, second in
            let a = first.bookmark.created_at, b = second.bookmark.created_at
            return a == b ? first.id > second.id : a > b
        }
        return updated
    }

    // A cursor belongs to one pass. Never install a mixture of different revisions.
    func sync(after previous: LibrarySnapshot?,
              saveProgress: ((LibrarySnapshot) async throws -> Void)? = nil) async throws -> LibrarySnapshot? {
        let info = try await client.discover()
        guard info.id == session.instance.id, info.epoch == session.instance.epoch,
              !info.setup_required else { throw KeepError.signIn }
        let since = info.capabilities == previous?.capabilities ? previous?.revision ?? previous?.baseRevision : nil
        let response = try await revision(since: since)
        var start = response.revision
        if start == previous?.revision && info.capabilities == previous?.capabilities { return nil }
        if let previous, let changes = response.changes, changes.since == since, start > changes.since,
           let entries = merge(changes, into: previous.entries) {
            return LibrarySnapshot(revision: start, entries: entries, capabilities: info.capabilities)
        }
        // An older server, a long absence or a change affecting the whole library.
        for _ in 0..<3 {
            let resume = previous?.firstPage?.revision == start && previous?.capabilities == info.capabilities
                ? previous : nil
            switch try await manifest(at: start, resuming: resume, capabilities: info.capabilities,
                                      saveProgress: previous == nil || resume != nil ? saveProgress : nil) {
            case .complete(let entries):
                return LibrarySnapshot(revision: start, entries: entries, capabilities: info.capabilities)
            case .changed(let current):
                start = current
            }
        }
        throw KeepError.changed
    }

    private enum ManifestRead {
        case complete([Entry])
        case changed(Int)
    }

    private func manifest(at revision: Int, resuming: LibrarySnapshot?, capabilities: Instance.Capabilities,
                          saveProgress: ((LibrarySnapshot) async throws -> Void)?) async throws -> ManifestRead {
        struct Page: Decodable { let items: [Entry]; let next_cursor: String?; let revision: Int? }
        var entries = resuming?.entries ?? []
        var ids = Set(entries.map(\.id))
        var cursors = Set<String>()
        var cursor = resuming?.firstPage?.cursor
        var batch = cursor != nil
        var stamped = true
        var saved = entries.count
        var lastSave = ContinuousClock.now
        func prefix(_ cursor: String) -> LibrarySnapshot {
            .init(revision: nil, entries: entries, capabilities: capabilities,
                  firstPage: .init(revision: revision, cursor: cursor))
        }
        while true {
            var query = cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? []
            if batch { query.append(URLQueryItem(name: "batch", value: "1")) }
            let data: Data
            do {
                data = try await client.request("sync/manifest", token: session.token, query: query)
            } catch {
                // Save the last good cursor on a drop, including pages received since a relaunch.
                if stamped, entries.count > saved, let cursor, let saveProgress,
                   error is URLError || (error as? KeepError) == .server || (error as? KeepError) == .limited {
                    try await saveProgress(prefix(cursor))
                }
                throw error
            }
            let page = try JSONDecoder().decode(Page.self, from: data)
            if let current = page.revision, current != revision { return .changed(current) }
            if page.revision == nil { stamped = false }
            guard page.items.count <= (batch ? 500 : 100) else { throw KeepError.incompatible }
            for entry in page.items {
                guard valid(entry) else { throw KeepError.incompatible }
                if ids.insert(entry.id).inserted { entries.append(entry) }
            }
            guard let next = page.next_cursor else {
                // Current servers check each page against its revision. Only legacy pages
                // need another round trip before we can keep the completed library.
                if !stamped {
                    let end = try await self.revision().revision
                    if end != revision { return .changed(end) }
                }
                return .complete(entries)
            }
            guard !next.isEmpty, !page.items.isEmpty, cursors.count < 250,
                  cursor != next, cursors.insert(next).inserted else {
                throw KeepError.incompatible
            }
            batch = page.revision != nil
            // On a slow first import, double the checkpoint size to bound disk writes.
            if stamped, let saveProgress,
               cursor == nil || (entries.count >= saved * 2 && ContinuousClock.now - lastSave >= .seconds(2)) {
                try await saveProgress(prefix(next))
                saved = entries.count
                lastSave = .now
            }
            cursor = next
        }
    }

    func body(_ id: String) async throws -> Data {
        let data = try await client.request("articles/\(id)/body", token: session.token)
        guard (1...1_500_000).contains(data.count) else { throw KeepError.incompatible }
        return data
    }

    @discardableResult
    func rename(_ entry: Entry, to title: String) async throws -> String? {
        struct Response: Decodable { let item: Entry }
        let data = try await client.request("bookmarks/\(entry.id)", method: "PATCH", token: session.token,
                                           json: ["title": title], updated: entry.bookmark.updated_at)
        return try? JSONDecoder().decode(Response.self, from: data).item.bookmark.updated_at
    }

    func remove(_ entry: Entry) async throws {
        // Already deleted elsewhere counts as deleted.
        _ = try await client.request("bookmarks/\(entry.id)", method: "DELETE", token: session.token,
                                     base: entry.article?.id ?? "none", updated: entry.bookmark.updated_at,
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
