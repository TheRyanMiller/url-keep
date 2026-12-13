import Foundation

// A page shared while URL Keep couldn't be reached.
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
    let title: String?
    let html: String?
    let queued: Date
    // Everything below is optional so a page queued by an earlier version still reads.
    var epoch: String?
    // The bookmark, and the copy it had, when the first request reached the server.
    var bookmark: String?
    var base: String?
    var held: Hold?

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

    // The phone is offline or the server is down or busy: try again later.
    static func later(_ error: Error) -> Bool {
        if let error = error as? URLError { return error.code != .cancelled }
        guard let error = error as? KeepError else { return false }
        return error == .server || error == .limited
    }

    // The bookmark and base are known when the server answered before the page upload failed.
    func add(_ page: SharedPage, for session: Session, bookmark: String? = nil, base: String? = nil) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try write(QueuedSave(id: UUID(), owner: Self.owner(session), url: page.url, title: page.title,
                             html: page.html, queued: .now, epoch: session.instance.epoch,
                             bookmark: bookmark, base: base))
    }

    // This account's pages, oldest first. Another account's pages and files that can't be read
    // are left where they are.
    func items(for session: Session) async -> [QueuedSave] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }.compactMap { file in
            (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(QueuedSave.self, from: $0) }
        }.filter { $0.owner == Self.owner(session) }.sorted { $0.queued < $1.queued }
    }

    // Finishes this account's saves in order, each as it stood when it was shared. A page that
    // needs the user is held and skipped from then on, so it never blocks the ones behind it.
    // Returns how many arrived.
    func deliver(as session: Session, client: KeepClient) async -> Int {
        var sent = 0
        for var item in await items(for: session) where item.held == nil {
            // A page queued before epochs were recorded has none and is sent as it is.
            guard item.epoch == nil || item.epoch == session.instance.epoch else {
                hold(item, .restored)
                continue
            }
            let known = item.bookmark
            do {
                switch try await client.retry(&item, token: session.token) {
                case .captured, .unchanged, .link, .video, .queued, .preserved:
                    discard(item)
                    sent += 1
                case .stale, .review: hold(item, .conflict)
                case .failedPending, .failedPreserved: hold(item, .rejected)
                case .unconfirmed, .waiting: return sent
                }
            } catch where error is URLError || error is CancellationError || Self.later(error)
                        || (error as? KeepError) == .signIn {
                // Nothing was decided. Keep the bookmark this try found and stop until the next run.
                if item.bookmark != known { update(item) }
                return sent
            } catch { hold(item, .rejected) }
        }
        return sent
    }

    // The user asked for another try. After a restore it starts over as a new save.
    func release(_ item: QueuedSave, for session: Session) async {
        var item = item
        if item.epoch != session.instance.epoch {
            item.epoch = session.instance.epoch
            item.bookmark = nil
            item.base = nil
        }
        item.held = nil
        update(item)
    }

    // The user chose the queued page over the saved copy. Unlike a retry this is a new save made
    // now: it replaces the copy saved at this moment and approves what the server asks to review.
    func replace(_ item: QueuedSave, as session: Session, client: KeepClient) async throws -> SaveResult {
        guard let page = item.page else { throw KeepError.unsupported }
        var result = try await client.save(page, token: session.token)
        if case .review(let review) = result {
            result = try await client.save(page, token: session.token, replacing: review)
        }
        switch result {
        case .captured, .unchanged, .link, .video, .queued, .preserved: discard(item)
        case .stale, .review, .failedPending, .failedPreserved, .unconfirmed, .waiting: break
        }
        return result
    }

    func discard(_ item: QueuedSave) { try? FileManager.default.removeItem(at: file(item.id)) }

    // A voluntary sign-out takes only this account's pages.
    func discardAll(for session: Session) async {
        for item in await items(for: session) { discard(item) }
    }

    private func hold(_ item: QueuedSave, _ reason: QueuedSave.Hold) {
        var item = item
        item.held = reason
        update(item)
    }

    // A page discarded in the meantime, by the user or a sign-out, stays gone.
    private func update(_ item: QueuedSave) {
        if FileManager.default.fileExists(atPath: file(item.id).path) { try? write(item) }
    }

    private func write(_ item: QueuedSave) throws {
        try JSONEncoder().encode(item).write(to: file(item.id), options: .atomic)
    }

    private func file(_ id: UUID) -> URL { folder.appending(path: id.uuidString + ".json") }
}
