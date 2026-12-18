import Foundation

struct XSummary: Codable {
    let post_id: String
    var post_number: Int?
    let title: String
    let handle: String?
    var article: Bool
    var name: String?
    var status = "link"
    var words = 0
    var group_id: String?
    var version: String?
    var expires_at: Double?
    var count = 0
    var partial = false

    var valid: Bool {
        post_id.wholeMatch(of: #/[1-9][0-9]{0,19}/#) != nil &&
        (group_id.map { UUID(uuidString: $0) != nil } ?? true) &&
        (version.map { UUID(uuidString: $0) != nil } ?? true) &&
        (0...100).contains(count) && (post_number.map { $0 > 0 && $0 <= count } ?? true) && words >= 0
    }
    var copyID: String? {
        guard let expires_at, expires_at / 1000 > Date.now.timeIntervalSince1970 else { return nil }
        return version
    }
    var key: String { group_id ?? "post-" + post_id }

    var label: String {
        if status == "loading" && version == nil { return "loading…" }
        if copyID == nil { return status == "unavailable" ? "unavailable" : article ? "X Article" : "link only" }
        if article { return words > 0 ? "Article · \(Int(ceil(Double(words) / 230))) min" : "X Article" }
        return count == 1 ? "1 post" : "\(count) posts"
    }

    // Also clean a pre-upgrade, offline manifest. Never write the cleaned title to the bookmark.
    static func legacy(_ bookmark: Entry.Bookmark) -> XSummary? {
        guard bookmark.bucket == "reading", bookmark.extraction_status != "complete",
              let address = bookmark.url.xAddress else { return nil }
        var text = bookmark.title.replacing(#/(?i)^[^\n]{1,120}? on (?:X|Twitter):\s*["“]?/#, with: "")
            .replacing(#/(?i)\s*(?:\/|\||[-–—])\s*(?:X|Twitter)\s*$/#, with: "")
            .replacing(#/["”]$/#, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        if let first = text.split(whereSeparator: \.isNewline).first { text = String(first) }
        if let match = text.prefixMatch(of: #/[A-Z0-9][A-Z0-9’'&-]*(?: +[A-Z0-9][A-Z0-9’'&-]*){2,12}(?= +[A-Z][a-z]{2,} +[a-z])/#) {
            text = String(match.0)
        } else if let end = text.firstMatch(of: #/[.!?。！？]\s/#) {
            text = String(text[...end.range.lowerBound])
        }
        if text.isEmpty || text == bookmark.url.absoluteString || text == bookmark.url.host {
            text = address.handle.map { "Post by @" + $0 } ?? "Post on X"
        }
        if text.count > 100 { text = String(text.prefix(99)) + "…" }
        return XSummary(post_id: address.id, title: text, handle: address.handle, article: address.article)
    }
}

extension Entry {
    var x: XSummary? { bookmark.x ?? XSummary.legacy(bookmark) }
    var downloadID: String? { readable?.id ?? x?.copyID }

    func saves(in entries: [Entry]) -> [Entry] {
        guard let key = x?.key else { return [self] }
        return entries.filter { $0.x?.key == key }
    }

    // Manifest order is newest first. Keep the most recent save as the original link,
    // even when an earlier anchor matched the search or has the most recent rename.
    static func grouped(_ entries: [Entry], search: String = "") -> [Entry] {
        if !entries.contains(where: { $0.x != nil }) {
            return search.isEmpty ? entries : entries.filter { !Task.isCancelled && $0.matches(search) }
        }
        var rows = [Entry]()
        rows.reserveCapacity(entries.count)
        var indices = [String: Int]()
        var matching = Set<Int>()
        for entry in entries {
            if !search.isEmpty, Task.isCancelled { return [] }
            let summary = entry.x
            let index: Int
            if let x = summary, let prior = indices[x.key] {
                index = prior
                let original = rows[index].bookmark
                if entry.bookmark.title_source == "user" &&
                    (original.title_source != "user" || (original.updated_at ?? "") < (entry.bookmark.updated_at ?? "")) {
                    rows[index].bookmark.title = entry.bookmark.title
                    rows[index].bookmark.title_source = "user"
                    rows[index].bookmark.updated_at = entry.bookmark.updated_at
                }
            } else {
                index = rows.count
                if let x = summary { indices[x.key] = index }
                rows.append(entry)
            }
            if !search.isEmpty && entry.matches(search) { matching.insert(index) }
        }
        if search.isEmpty { return rows }
        return rows.indices.compactMap { matching.contains($0) ? rows[$0] : nil }
    }
}

// Group and count once per list change. Audio ticks, sync banners and opening a menu should
// not scan a large library. A search keeps all matching anchors in a single thread row.
struct LibraryRows {
    let items: [Entry]
    private(set) var videos = 0
    private(set) var articleCount = 0
    private(set) var recordingCount = 0
    private var threads = [XSummary]()
    var xCount: Int { threads.count }
    // Re-evaluate expiration without scanning unrelated saves.
    var threadCopies: Set<String> { Set(threads.compactMap(\.copyID)) }

    init(_ entries: [Entry], search: String = "") {
        items = Entry.grouped(entries, search: search)
        for item in items {
            if item.video { videos += 1 }
            if let x = item.x { threads.append(x) }
            if item.readable != nil { articleCount += 1 }
            if item.narration != nil { recordingCount += 1 }
        }
    }

    func filtered(limit: Int, including: (Entry) -> Bool) -> [Entry] {
        var matches = [Entry]()
        matches.reserveCapacity(min(limit, items.count))
        for item in items where including(item) {
            matches.append(item)
            if matches.count == limit { break }
        }
        return matches
    }
}

struct XThread: Decodable {
    let version: String
    let checked_at: Double
    let earlier: Bool
    let later: Bool
    let branches: [String]
    let posts: [Post]
    let images: [String: String]

    struct Part: Decodable {
        var text: String
        let href: String?
        let article: String?
        let bold, italic, strike, code: Bool?
    }

    struct Media: Decodable {
        let url: String
        let alt: String
        let width, height: Double
        let video: Bool
    }

    struct Block: Decodable {
        let kind: String
        let parts: [Part]
        let image: Media?
        let depth, number: Int?

        var title: String? {
            guard kind == "heading" || kind == "subheading" else { return nil }
            return parts.map(\.text).joined()
        }
    }

    struct Option: Decodable {
        let label: String
        let votes: Int
    }

    final class Post: Decodable, Identifiable {
        let id, handle, name, author_id, published: String
        let avatar, headline, reposted_by, parent: String?
        let media: [Media]
        let parts: [Part]
        let blocks: [Block]?
        let poll: [Option]?
        let sensitive, preview: Bool
        let quote: Post?
        let quote_missing: Bool?
        var profile: URL { URL(string: "https://x.com")!.appending(path: handle) }
        var url: URL { profile.appending(path: "status").appending(path: id) }
        var valid: Bool {
            id.wholeMatch(of: #/[1-9][0-9]{0,19}/#) != nil &&
                handle.wholeMatch(of: #/[a-zA-Z0-9_]{1,15}/#) != nil
        }
    }

    static func decode(_ data: Data, for summary: XSummary) throws -> XThread {
        guard (1...4_000_000).contains(data.count), let copyID = summary.copyID else { throw KeepError.changed }
        let copy = try JSONDecoder().decode(Self.self, from: data)
        guard copy.version == copyID, (1...100).contains(copy.posts.count),
              copy.posts.count == summary.count, copy.posts.contains(where: { $0.id == summary.post_id }),
              Set(copy.posts.map(\.id)).count == copy.posts.count,
              copy.posts.allSatisfy({ $0.valid && ($0.quote?.valid ?? true) && $0.author_id == copy.posts.first?.author_id }),
              zip(copy.posts, copy.posts.dropFirst()).allSatisfy({ $0.id == $1.parent }) else { throw KeepError.incompatible }
        return copy
    }

    static func link(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value), SharedPage(url) != nil else { return nil }
        return url
    }

    func image(_ key: String?) -> Data? {
        guard let key, let uri = images[key], let comma = uri.firstIndex(of: ","),
              ["data:image/jpeg;base64", "data:image/webp;base64", "data:image/png;base64"].contains(String(uri[..<comma]))
        else { return nil }
        return Data(base64Encoded: String(uri[uri.index(after: comma)...]))
    }
}

extension LibraryAPI {
    func xThread(_ entry: Entry, version: String) async throws -> Data {
        try await client.request("bookmarks/\(entry.id)/x", token: session.token,
                                 query: [URLQueryItem(name: "version", value: version)])
    }

    func refreshX(_ entry: Entry) async throws {
        _ = try await client.request("bookmarks/\(entry.id)/x/refresh", method: "POST", token: session.token)
    }
}

// Flatten the article into scroll targets. A position survives an earlier post
// being discovered or a new version changing the thread's ordinal numbers.
extension XThread {
    var hasOutline: Bool {
        posts.count > 1 || posts.first?.blocks?.contains(where: { $0.title != nil }) == true
    }

    struct SectionItem: Identifiable {
        enum Kind {
            case opening(String?)
            case paragraph([Part])
            case attachments
            case block(Block)
            case closing
        }

        let id: String
        let post: Post
        let index: Int
        let kind: Kind
    }

    var sections: [SectionItem] {
        var items = [SectionItem]()
        for (index, post) in posts.enumerated() {
            func add(_ suffix: String, _ kind: SectionItem.Kind) {
                items.append(SectionItem(id: post.id + suffix, post: post, index: index, kind: kind))
            }
            var parts = post.parts
            var headline = post.headline
            if headline == nil, let first = parts.first, first.href == nil,
               let match = first.text.prefixMatch(of: #/([^\n]{2,87}[^.\n。])\n\s*\n/#) {
                headline = String(match.1)
                parts[0].text = String(first.text[match.range.upperBound...])
            }
            add("", .opening(headline))
            var paragraph = [Part]()
            var number = 0
            func finish() {
                if !paragraph.isEmpty {
                    add(":p\(number)", .paragraph(paragraph))
                    paragraph = []
                    number += 1
                }
            }
            for var part in parts {
                for (i, text) in part.text.components(separatedBy: "\n\n").enumerated() {
                    if i > 0 { finish() }
                    if !text.isEmpty { part.text = text; paragraph.append(part) }
                }
            }
            finish()
            if !post.media.isEmpty || post.poll != nil { add(":media", .attachments) }
            for (i, block) in (post.blocks ?? []).enumerated() { add(":b\(i)", .block(block)) }
            if post.preview || post.quote != nil || post.quote_missing == true || post.parts.contains(where: { $0.article != nil }) {
                add(":end", .closing)
            }
        }
        return items
    }
}
