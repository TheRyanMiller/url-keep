import Foundation

// A page shared while URL Keep couldn't be reached.
struct QueuedSave: Codable, Equatable {
    let id: UUID
    // The server and account it was shared to. Another sign-in never sends it.
    let owner: String
    let url: URL
    let title: String?
    let html: String?
    let queued: Date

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

    func add(_ page: SharedPage, for session: Session) throws {
        let item = QueuedSave(id: UUID(), owner: Self.owner(session), url: page.url, title: page.title,
                              html: page.html, queued: .now)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(item).write(to: file(item.id), options: .atomic)
    }

    // Oldest first. A file that can't be read can never be sent, so it goes.
    func items() -> [QueuedSave] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }.compactMap { file in
            guard let data = try? Data(contentsOf: file),
                  let item = try? JSONDecoder().decode(QueuedSave.self, from: data) else {
                try? FileManager.default.removeItem(at: file)
                return nil
            }
            return item
        }.sorted { $0.queued < $1.queued }
    }

    func clear() { try? FileManager.default.removeItem(at: folder) }

    // Sends this account's saves in order and drops any other account's. Stops at the first
    // one that has to wait, so saves arrive in the order they were shared.
    func deliver(as session: Session, client: KeepClient) async -> (waiting: Int, refused: [String]) {
        let owner = Self.owner(session)
        var pending = [QueuedSave]()
        for item in items() {
            if item.owner == owner { pending.append(item) } else { remove(item) }
        }
        var refused = [String]()
        while let item = pending.first {
            if let page = item.page {
                do { _ = try await client.save(page, token: session.token) }
                catch where Self.later(error) || error is CancellationError || (error as? KeepError) == .signIn {
                    break
                } catch { refused.append(item.title ?? item.url.host ?? item.url.absoluteString) }
            }
            remove(item)
            pending.removeFirst()
        }
        return (pending.count, refused)
    }

    private func remove(_ item: QueuedSave) { try? FileManager.default.removeItem(at: file(item.id)) }

    private func file(_ id: UUID) -> URL { folder.appending(path: id.uuidString + ".json") }
}
