import CryptoKit
import Foundation

// A hint to offer Open page on the next address-only share. Each sign-in has its own folder
// of empty files. Neither the address nor a bookmark ID is needed to make this decision.
struct PageRecovery {
    let folder: URL

    private func key(_ url: URL) -> String {
        // Different anchors in one article share its hint. Keep the query, which can select an article.
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        parts?.fragment = nil
        parts?.host = url.host?.lowercased()
        if parts?.path == "" { parts?.path = "/" }
        let address = parts?.string ?? url.absoluteString
        return SHA256.hash(data: Data(address.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func contains(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: folder.appending(path: key(url)).path)
    }

    func set(_ needed: Bool, for url: URL) {
        let file = folder.appending(path: key(url))
        guard FileManager.default.fileExists(atPath: file.path) != needed else { return }
        if needed {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? Data().write(to: file)
        } else {
            try? FileManager.default.removeItem(at: file)
        }
    }

    // Publish only changes when the app receives a fresh library. The share extension can also
    // learn about a preview before the next sync, even after its sheet has closed.
    func update(_ urls: [URL], keepingOthers: Bool) {
        let files = FileManager.default
        let previous = Set((try? files.contentsOfDirectory(atPath: folder.path)) ?? [])
        let next = Set(urls.map(key))
        guard previous != next else { return }
        try? files.createDirectory(at: folder, withIntermediateDirectories: true)
        for name in next.subtracting(previous) { try? Data().write(to: folder.appending(path: name)) }
        if !keepingOthers {
            for name in previous.subtracting(next) { try? files.removeItem(at: folder.appending(path: name)) }
        }
    }

    func clear() { try? FileManager.default.removeItem(at: folder) }
}

// A share on its way to the server. It is written when the share sheet opens and gains the
// bookmark and the page as they arrive, so whatever iOS cuts short the app finishes later.
struct QueuedSave: Codable, Equatable, Identifiable {
    // Why a page waits for the user instead of the next automatic try.
    enum Hold: String, Codable {
        // A different copy is saved, or this one is much shorter or a possible preview.
        case conflict
        case rejected
        // The server was restored from a backup after the page was queued.
        case restored
    }

    let id: UUID
    // The server and account it was shared to. Another sign-in never sends it.
    let owner: String
    let url: URL
    var title: String?
    var html: String?
    let queued: Date
    // An unknown epoch also requires a fresh decision.
    var epoch: String?
    // The bookmark, and the copy it had, when the first request reached the server.
    var bookmark: String?
    var base: String?
    var held: Hold?
    // The share sheet may still be sending it until then, so the app leaves it alone. Past that,
    // iOS has stopped the sheet and the app finishes what it left.
    var claimed: Date?

    var page: SharedPage? { SharedPage(url, title: title, html: html) }
}

// Saves wait here, in the folder the app and the Share extension share, until the app sends them.
struct Outbox {
    let folder: URL

    // Nil in a build without the shared App Group: saving then needs a connection.
    static var shared: Outbox? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "URLKeepAppGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
            return nil
        }
        return Outbox(folder: container.appending(path: "Outbox", directoryHint: .isDirectory))
    }

    static func owner(_ session: Session) -> String { session.instance.id + "/" + session.user.id }

    func recovery(for session: Session) -> PageRecovery {
        PageRecovery(folder: folder.appending(path: "recovery-" + session.libraryID.uuidString, directoryHint: .isDirectory))
    }

    // Longer than iOS lets a share sheet go on once it has closed.
    static let claim: TimeInterval = 60

    // The phone is offline or the server is down or busy: try again later.
    static func later(_ error: Error) -> Bool {
        if let error = error as? URLError { return error.code != .cancelled }
        guard let error = error as? KeepError else { return false }
        return error == .server || error == .limited
    }

    // The bookmark and base are known when the server answered before the page upload failed. The
    // share sheet claims the pages it goes on sending.
    @discardableResult
    func add(_ page: SharedPage, for session: Session, bookmark: String? = nil, base: String? = nil,
             claimed: Bool = false) throws -> QueuedSave {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let item = QueuedSave(id: UUID(), owner: Self.owner(session), url: page.url, title: page.title,
                              html: page.html, queued: .now, epoch: session.instance.epoch,
                              bookmark: bookmark, base: base, claimed: claimed ? .now + Self.claim : nil)
        try write(item)
        return item
    }

    // Nothing was decided: the page is tried again later, as it is.
    static func undecided(_ error: Error) -> Bool {
        error is URLError || error is CancellationError || later(error) || (error as? KeepError) == .signIn
    }

    // This account's pages, oldest first. Another account's pages and files that can't be read
    // are left where they are.
    func items(for session: Session) async -> [QueuedSave] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }.compactMap { file -> QueuedSave? in
            guard let data = try? Data(contentsOf: file),
                  var item = try? JSONDecoder().decode(QueuedSave.self, from: data),
                  item.owner == Self.owner(session) else { return nil }
            if item.epoch != session.instance.epoch { item.held = .restored }
            return item
        }.sorted { $0.queued < $1.queued }
    }

    // Finishes this account's saves in order, each as it stood when it was shared. A page that
    // needs the user is held and skipped from then on, so it never blocks the ones behind it, and
    // one the share sheet is still sending is left to it. Returns how many arrived.
    func deliver(as session: Session, client: KeepClient) async -> Int {
        var sent = 0
        for var item in await items(for: session) where item.held == nil && (item.claimed ?? .distantPast) <= .now {
            let known = item.bookmark
            do {
                let result = try await client.retry(&item, token: session.token)
                if settle(item, result) == nil { sent += 1 }
            } catch where Self.undecided(error) {
                // Nothing was decided. Keep the bookmark this try found and stop until the next run.
                if item.bookmark != known { update(item) }
                return sent
            } catch { hold(item, .rejected) }
        }
        return sent
    }

    // The user asked for another try. After a restore it starts over as a new save.
    func release(_ item: QueuedSave, for session: Session) async {
        guard item.owner == Self.owner(session) else { return }
        var item = item
        if item.epoch != session.instance.epoch {
            item.epoch = session.instance.epoch
            item.bookmark = nil
            item.base = nil
        }
        item.held = nil
        item.claimed = nil
        update(item)
    }

    // The review and its approval both use the held HTML and bookmark. Never start a fresh save.
    func review(_ item: QueuedSave, as session: Session, client: KeepClient,
                approving review: CaptureReview? = nil) async throws -> SaveResult {
        guard item.owner == Self.owner(session), item.epoch == session.instance.epoch,
              item.held == .conflict, let bookmark = item.bookmark, let page = item.page,
              FileManager.default.fileExists(atPath: file(item.id).path) else { throw KeepError.changed }
        let result: SaveResult
        if let review {
            guard review.bookmark == bookmark else { throw KeepError.changed }
            result = try await client.save(page, token: session.token, replacing: review)
        } else {
            result = try await client.review(page, bookmark: bookmark, token: session.token)
        }
        if !result.needsAttention { discard(item) }
        return result
    }

    // Records the server's answer: an item that arrived is gone, one that needs the person is held.
    // Returns the item as it now stands, or nil once it arrived.
    @discardableResult
    func settle(_ item: QueuedSave, _ result: SaveResult) -> QueuedSave? {
        switch result {
        case .captured, .unchanged, .link, .video, .queued, .preserved:
            discard(item)
            return nil
        case .stale, .review: return hold(item, .conflict)
        case .failedPending, .failedPreserved: return hold(item, .rejected)
        case .unconfirmed, .waiting: return item
        }
    }

    func discard(_ item: QueuedSave) { try? FileManager.default.removeItem(at: file(item.id)) }

    // A voluntary sign-out takes only this account's pages.
    func discardAll(for session: Session) async {
        for item in await items(for: session) { discard(item) }
    }

    // A held page waits for the person, not the share sheet.
    @discardableResult
    func hold(_ item: QueuedSave, _ reason: QueuedSave.Hold) -> QueuedSave {
        var item = item
        item.held = reason
        item.claimed = nil
        update(item)
        return item
    }

    // A page discarded in the meantime, by the user, a sign-out or the app sending it, stays gone.
    func update(_ item: QueuedSave) {
        if FileManager.default.fileExists(atPath: file(item.id).path) { try? write(item) }
    }

    private func write(_ item: QueuedSave) throws {
        try JSONEncoder().encode(item).write(to: file(item.id), options: .atomic)
    }

    private func file(_ id: UUID) -> URL { folder.appending(path: id.uuidString + ".json") }
}
