import CryptoKit
import Foundation

// One name for an article's address, whichever of its anchors was shared. The query is kept:
// it can select an article.
private func pageKey(_ url: URL) -> String {
    var parts = URLComponents(url: url.articleAddress, resolvingAgainstBaseURL: false)
    parts?.fragment = nil
    parts?.host = url.host?.lowercased()
    if parts?.path == "" { parts?.path = "/" }
    let address = parts?.string ?? url.absoluteString
    return SHA256.hash(data: Data(address.utf8)).map { String(format: "%02x", $0) }.joined()
}

// An article the share sheet may not have sent whole: its page keeps the rest for a reader the
// site knows, or iOS stopped the sheet before the page had loaded. It is written as the share
// begins and removed once the page is known to need nothing more, so the app finishes whatever
// is left. It opens the page as the reader signed in to that site in the app, and sends the rest.
struct PageUpgrade: Codable, Equatable {
    let url: URL
    let asked: Date
    var bookmark: String?
    // What the copy the sheet sent showed of the article, to tell a fuller page from the same one.
    var words: Int?
    var part: Int?
    // The sheet is still reading the page, so the app leaves it alone. The sheet renews this every
    // few seconds while it runs: once iOS stops it, the app takes over in as many.
    var claimed: Date?
    // The app opened the page and was shown no more. It is opened again after a sign-in to its site.
    var tried: Date?
}

// One file for each address, in a folder for each sign-in to URL Keep.
struct PageUpgrades {
    let folder: URL
    // Time enough to sign in to the site. Past that the saved copy is what there is.
    static let life: TimeInterval = 7 * 86_400

    private func file(_ url: URL) -> URL { folder.appending(path: pageKey(url) + ".json") }

    func get(_ url: URL) -> PageUpgrade? {
        (try? Data(contentsOf: file(url))).flatMap { try? JSONDecoder().decode(PageUpgrade.self, from: $0) }
    }

    func set(_ upgrade: PageUpgrade) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? JSONEncoder().encode(upgrade).write(to: file(upgrade.url), options: .atomic)
    }

    // One the app finished in the meantime stays finished.
    func update(_ upgrade: PageUpgrade) {
        if FileManager.default.fileExists(atPath: file(upgrade.url).path) { set(upgrade) }
    }

    func remove(_ url: URL) { try? FileManager.default.removeItem(at: file(url)) }

    // The sheet is still running. Only a claim it has not let go of is kept up.
    func renew(_ url: URL, until: Date) {
        guard var upgrade = get(url), upgrade.claimed != nil else { return }
        upgrade.claimed = until
        set(upgrade)
    }

    // Oldest first. One past its time is dropped.
    func all() -> [PageUpgrade] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { file -> PageUpgrade? in
            guard let data = try? Data(contentsOf: file),
                  let upgrade = try? JSONDecoder().decode(PageUpgrade.self, from: data),
                  upgrade.asked.timeIntervalSinceNow > -Self.life else {
                try? FileManager.default.removeItem(at: file)
                return nil
            }
            return upgrade
        }.sorted { $0.asked < $1.asked }
    }

    func clear() { try? FileManager.default.removeItem(at: folder) }
}

// What became of a share and when, in seconds from its start. iOS decides how long a share sheet
// goes on once it has closed, and says nothing about it, so this is how that is measured on a real
// iPhone. The latest shares only, by site, and nothing of it leaves the iPhone.
struct ShareTiming: Codable, Equatable {
    let asked: Date
    let host: String
    // False when only the address came and the sheet opened the page itself.
    let page: Bool
    // The sheet closed, the server had the link, the page was read here, and the page reached the server.
    var closed: Double?
    var linked: Double?
    var read: Double?
    var sent: Double?
    // What the server made of the page.
    var answer: String?
    // The sheet saved the article whole. Otherwise the app did, once it was open.
    var whole: Double?
    var app: Double?
    // When the sheet was last running, and whether it finished or iOS stopped it first.
    var alive = 0.0
    var ended = false
}

struct ShareTimings {
    let folder: URL
    static let life: TimeInterval = 30 * 86_400

    private func file(_ url: URL) -> URL { folder.appending(path: pageKey(url) + ".json") }

    func set(_ timing: ShareTiming, for url: URL) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? JSONEncoder().encode(timing).write(to: file(url), options: .atomic)
    }

    // The share of this address, as it stands now.
    func note(_ url: URL, _ change: (inout ShareTiming) -> Void) {
        guard let data = try? Data(contentsOf: file(url)),
              var timing = try? JSONDecoder().decode(ShareTiming.self, from: data) else { return }
        change(&timing)
        set(timing, for: url)
    }

    // Oldest first. One past its time is dropped.
    func all() -> [ShareTiming] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { file -> ShareTiming? in
            guard let data = try? Data(contentsOf: file),
                  let timing = try? JSONDecoder().decode(ShareTiming.self, from: data),
                  timing.asked.timeIntervalSinceNow > -Self.life else {
                try? FileManager.default.removeItem(at: file)
                return nil
            }
            return timing
        }.sorted { $0.asked < $1.asked }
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
    // The reader's optional upgrade should never trade one preview for another.
    var fullOnly: Bool?
    // Nobody looked at this page: the sheet or the app opened it on no screen. It never waits
    // for the person.
    var unseen: Bool?
    var held: Hold?
    // The share sheet may still be sending it until then, so the app leaves it alone. Past that,
    // iOS has stopped the sheet and the app finishes what it left.
    var claimed: Date?
    // The server accepted it. Keep the local page available until a fresh library arrives.
    var sent: Bool?

    var page: SharedPage? { SharedPage(url, title: title, html: html) }
    var ready: Bool { held == nil && sent != true && (claimed ?? .distantPast) <= .now }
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

    func upgrades(for session: Session) -> PageUpgrades {
        PageUpgrades(folder: folder.appending(path: "upgrades-" + session.libraryID.uuidString, directoryHint: .isDirectory))
    }

    func timings(for session: Session) -> ShareTimings {
        ShareTimings(folder: folder.appending(path: "timings/" + session.libraryID.uuidString, directoryHint: .isDirectory))
    }

    /// What the last sign-in page did, kept on this iPhone to tell why a sign-in got stuck: sites
    /// and the start of each address, never a query. Nil removes it.
    func keep(trail: [String]?, for session: Session) {
        let file = folder.appending(path: "trail/" + session.libraryID.uuidString + ".json")
        guard let trail, let data = try? JSONEncoder().encode(trail) else {
            try? FileManager.default.removeItem(at: file)
            return
        }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }

    // How long the app leaves alone a page it is sending itself. A share sheet claims for a few
    // seconds at a time and renews as often as `beat` while it runs, so what it leaves when iOS
    // stops it is the app's within seconds.
    static let claim: TimeInterval = 60
    static let sheetClaim: TimeInterval = 6
    static let beat: TimeInterval = 2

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
             claimed: Bool = false, lasting: TimeInterval = claim, fullOnly: Bool = false,
             unseen: Bool = false) throws -> QueuedSave {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let item = QueuedSave(id: UUID(), owner: Self.owner(session), url: page.url, title: page.title,
                              html: page.html, queued: .now, epoch: session.instance.epoch,
                              bookmark: bookmark, base: base, fullOnly: fullOnly ? true : nil,
                              unseen: unseen ? true : nil, claimed: claimed ? .now + lasting : nil)
        try write(item)
        return item
    }

    // The sheet is still running. Only a page it still claims is kept: one held for the person,
    // let go or sent stays as it is.
    func renew(_ id: UUID, until: Date) {
        guard let data = try? Data(contentsOf: file(id)),
              var item = try? JSONDecoder().decode(QueuedSave.self, from: data),
              item.claimed != nil, item.held == nil else { return }
        item.claimed = until
        try? write(item)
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
    func deliver(as session: Session, client: KeepClient, before: Date = .distantFuture,
                 keepUntilSync: Bool = false) async -> Int {
        var sent = 0
        for var item in await items(for: session) where item.queued < before && item.ready {
            let known = item.bookmark
            do {
                let result = try await client.retry(&item, token: session.token)
                if settle(item, result, keepUntilSync: keepUntilSync) == nil { sent += 1 }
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
            item.sent = nil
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
    func settle(_ item: QueuedSave, _ result: SaveResult, keepUntilSync: Bool = false) -> QueuedSave? {
        // A page nobody looked at is not something to ask the person about. The saved copy
        // stands, and the app opens the page again itself where there may be more to it.
        if item.unseen == true {
            switch result {
            case .stale, .review, .failedPending, .failedPreserved:
                discard(item)
                return nil
            default: break
            }
        }
        switch result {
        case .captured, .unchanged, .link, .video, .queued, .preserved:
            if keepUntilSync {
                var receipt = item
                receipt.sent = true
                update(receipt)
            } else { discard(item) }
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
