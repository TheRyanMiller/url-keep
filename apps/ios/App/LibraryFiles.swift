import Foundation
import CryptoKit

// Keep the server index intact until it confirms these changes. A missing title means delete.
struct LibraryEdit: Codable, Identifiable, Equatable {
    let id: UUID
    let bookmark: String
    let original: String
    let article: String?
    let title: String?
    let date: Date

    init(_ entry: Entry, title: String?) {
        id = UUID()
        bookmark = entry.id
        original = entry.bookmark.title
        article = entry.article?.id
        self.title = title
        date = .now
    }

    func apply(to entry: Entry) -> Entry? {
        guard let title else { return nil }
        var renamed = entry
        renamed.bookmark.title = title
        renamed.bookmark.title_source = "user"
        renamed.bookmark.updated_at = date.ISO8601Format(.init(includingFractionalSeconds: true))
        return renamed
    }

    static func applying(_ edits: [LibraryEdit], to saved: [Entry]) -> [Entry] {
        guard !edits.isEmpty else { return saved }
        let latest = Dictionary(edits.map { ($0.bookmark, $0) }, uniquingKeysWith: { _, last in last })
        return saved.compactMap { entry in
            guard let edit = latest[entry.id] else { return entry }
            return edit.apply(to: entry)
        }
    }
}

struct ReadingPlace: Codable, Equatable {
    let block: Int
    let fraction: Double

    init(block: Int, count: Int, atEnd: Bool) {
        self.block = min(block, count - 1)
        fraction = atEnd ? 1 : Double(max(0, self.block)) / Double(max(1, count))
    }
}

// One directory per login. Only immutable article and recording IDs name content.
// Serializing writes here also prevents a late request from recreating a signed-out library.
actor LibraryFiles {
    static let root = URL.applicationSupportDirectory.appending(path: "Library", directoryHint: .isDirectory)
    private static let pending = "Pending"

    // A sign-in that has ended must not leave its library on disk. A Keychain that can't be read,
    // as when the app starts behind the lock screen, says nothing about the sign-in: keep everything.
    static func restoreSession(root: URL = LibraryFiles.root, read: () throws -> Session?) async throws -> Session? {
        let session = try read()
        let keep = session?.libraryID.uuidString
        let manager = FileManager.default
        if manager.fileExists(atPath: root.path) {
            for folder in try manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
                where folder.lastPathComponent != keep && folder.lastPathComponent != pending {
                try manager.removeItem(at: folder)
            }
        }
        return session
    }

    private let directory: URL
    let editFile: URL
    private let manager = FileManager.default
    private var closed = false
    private var allowed = Set<String>()
    private var previousArticles = [String: String]()
    private var pictures = Set<String>()
    private var threadExpiry = [String: Double]()
    private var threadTasks = [String: Task<Data, Error>]()
    private var generation = 0
    private var edits = [LibraryEdit]()
    private var editsUnreadable = false
    typealias AudioTransport = (URLRequest) async throws -> (URL, URLResponse)
    private let fetchAudio: AudioTransport

    // A fresh login gets a new download directory. Only pending edits follow the same
    // account across logins, and never across a server restore.
    static func pendingFile(for session: Session, root: URL) -> URL {
        let scope = [session.origin.absoluteString, session.instance.id, session.instance.epoch, session.user.id]
        let key = SHA256.hash(data: Data(scope.joined(separator: "\0").utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appending(path: pending).appending(path: key)
    }

    init(session: Session, root: URL = LibraryFiles.root, audio: AudioTransport? = nil) {
        self.init(id: session.libraryID, root: root, audio: audio,
                  editFile: Self.pendingFile(for: session, root: root))
    }

    init(id: UUID, root: URL = LibraryFiles.root, audio: AudioTransport? = nil, editFile: URL? = nil) {
        let folder = root.appending(path: id.uuidString, directoryHint: .isDirectory)
        directory = folder
        self.editFile = editFile ?? folder.appending(path: "edits")
        fetchAudio = audio ?? { try await KeepClient.session.download(for: $0) }
    }

    struct Local {
        let snapshot: LibrarySnapshot?
        let edits: [LibraryEdit]
        let editsUnreadable: Bool
        let requested: Set<String>
        let articles: Set<String>
        let threads: Set<String>
        let xPlaces: [String: String]
        let recordings: Set<String>
        let pendingAudio: Set<String>
        let places: [String: ReadingPlace]
        // Articles whose photos have all been fetched or tried.
        let photographed: Set<String>
    }

    // Optional acceleration for large libraries. A mismatched or missing page is ignored.
    // The digest ties the page to the exact atomic index, including local edits and sharing.
    private struct Recent: Codable {
        let digest: Data
        let entries: [Entry]
        let capabilities: Instance.Capabilities
        let previousArticles: [String: Entry.Article]?
    }

    static func prepareDirectory(_ url: URL) throws {
        var folder = url
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try folder.setResourceValues(options)
    }

    func open(showRecent: (@MainActor (Local) -> Void)? = nil) async throws -> Local {
        guard !closed else { throw CancellationError() }
        try Self.prepareDirectory(directory)
        let data = try? Data(contentsOf: directory.appending(path: "index"), options: .mappedIfSafe)
        // Move the previous per-login queue once, without decoding or replacing its contents.
        let legacy = directory.appending(path: "edits")
        if editFile != legacy && manager.fileExists(atPath: legacy.path) {
            try Self.prepareDirectory(editFile.deletingLastPathComponent())
            try manager.moveItem(at: legacy, to: editFile)
        }
        // A damaged queue must neither block access to downloaded articles nor get overwritten.
        let pending = (try? Data(contentsOf: editFile)).flatMap { try? JSONDecoder().decode([LibraryEdit].self, from: $0) }
        editsUnreadable = pending == nil && manager.fileExists(atPath: editFile.path)
        edits = pending ?? []
        let places = read([String: ReadingPlace].self, "places") ?? [:]
        let files = try contents()
        let xPlaces = read([String: String].self, "x-places") ?? [:]
        // New completion markers live beside the HTML. Only old photo directories need a stat.
        var photographed = files["pictured"] ?? []
        for id in (files["photos"] ?? []).subtracting(photographed) {
            if manager.fileExists(atPath: directory.appending(path: id + ".photos/complete").path) {
                photographed.insert(id)
            }
        }
        func local(_ snapshot: LibrarySnapshot?) -> Local {
            Local(snapshot: snapshot, edits: edits, editsUnreadable: editsUnreadable, requested: files["request"] ?? [],
                  articles: (files["html"] ?? []).intersection(allowed),
                  threads: (files["xread"] ?? []).intersection(threadExpiry.keys), xPlaces: xPlaces,
                  recordings: (files["mp3"] ?? []).intersection(allowed), pendingAudio: files["narrating"] ?? [],
                  places: places, photographed: photographed)
        }
        guard let data else { return local(nil) }
        // Keep the file actor available for a tap on a downloaded row during decoding.
        let loading = Task.detached(priority: .userInitiated) {
            try? JSONDecoder().decode(LibrarySnapshot.self, from: data)
        }
        var showedPage = false
        if let showRecent, let recent = read(Recent.self, "recent"),
           recent.digest == Data(SHA256.hash(data: data)) {
            let first = LibrarySnapshot(revision: nil, entries: recent.entries, capabilities: recent.capabilities,
                                        previousArticles: recent.previousArticles)
            allow(first)
            await showRecent(local(first))
            showedPage = true
        }
        var snapshot = await loading.value
        guard !closed else { throw CancellationError() }
        if let previous = snapshot?.previousArticles {
            let bodies = files["html"] ?? []
            snapshot?.previousArticles = previous.filter { !bodies.contains($0.key) && bodies.contains($0.value.id) }
        }
        if let snapshot {
            allow(snapshot)
            try pruneThreads(files)
            // Libraries from before the launch cache can still use it on their next opening.
            if showRecent != nil, !showedPage, snapshot.entries.count > 1000 { saveRecent(snapshot, data: data) }
        }
        return local(snapshot)
    }

    private func read<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        guard let data = try? Data(contentsOf: directory.appending(path: name)) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    private func contents() throws -> [String: Set<String>] {
        var files = [String: Set<String>]()
        for name in try manager.contentsOfDirectory(atPath: directory.path) {
            guard let dot = name.lastIndex(of: ".") else { continue }
            files[String(name[name.index(after: dot)...]), default: []].insert(String(name[..<dot]))
        }
        return files
    }

    private func allow(_ snapshot: LibrarySnapshot) {
        allowed = Set(snapshot.entries.compactMap { $0.readable?.id })
        previousArticles = snapshot.previousArticles?.mapValues(\.id) ?? [:]
        allowed.formUnion(previousArticles.values)
        allowed.formUnion(snapshot.entries.compactMap { $0.narration?.id })
        pictures = Set(snapshot.entries.compactMap { $0.picture.map(Self.pictureName) })
        threadExpiry = [:]
        if snapshot.capabilities.x_threads == true {
            for entry in snapshot.entries {
                guard let x = entry.x, let id = x.copyID, let expiry = x.expires_at, x.valid else { continue }
                threadExpiry[id] = expiry
            }
        }
        for (id, task) in threadTasks where threadExpiry[id] == nil { task.cancel() }
    }

    private func pruneThreads(_ files: [String: Set<String>]) throws {
        for id in (files["xread"] ?? []).subtracting(threadExpiry.keys) {
            try manager.removeItem(at: directory.appending(path: id + ".xread"))
        }
    }

    func saveIndex(_ snapshot: LibrarySnapshot) throws {
        let data = try JSONEncoder().encode(snapshot)
        try write(data, "index")
        saveRecent(snapshot, data: data)
    }

    private func saveRecent(_ snapshot: LibrarySnapshot, data: Data) {
        if snapshot.entries.count > 1000 {
            let entries = Array(snapshot.entries.prefix(100))
            let ids = Set(entries.compactMap { $0.readable?.id })
            let recent = Recent(digest: Data(SHA256.hash(data: data)), entries: entries, capabilities: snapshot.capabilities,
                                previousArticles: snapshot.previousArticles?.filter { ids.contains($0.key) })
            try? write(JSONEncoder().encode(recent), "recent")
        } else {
            try? manager.removeItem(at: directory.appending(path: "recent"))
        }
    }

    // Serialize an edit with any acknowledgments already on their way back from the server.
    func changeEdits(adding: [LibraryEdit] = [], removing: Set<UUID> = []) throws -> [LibraryEdit] {
        guard !closed else { throw CancellationError() }
        guard !editsUnreadable else { throw KeepError.storage }
        let next = edits.filter { !removing.contains($0.id) } + adding
        if next.isEmpty {
            if manager.fileExists(atPath: editFile.path) { try manager.removeItem(at: editFile) }
        } else {
            try Self.prepareDirectory(editFile.deletingLastPathComponent())
            try JSONEncoder().encode(next).write(to: editFile,
                                                 options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
        edits = next
        return next
    }

    // One small marker per chosen save. A request survives a change of article or thread version.
    func requestDownload(_ bookmark: String) throws {
        guard UUID(uuidString: bookmark) != nil else { throw KeepError.changed }
        try write(Data(), bookmark + ".request")
    }

    func downloaded(_ bookmark: String) {
        guard !closed, UUID(uuidString: bookmark) != nil else { return }
        try? manager.removeItem(at: directory.appending(path: bookmark + ".request"))
    }

    func install(_ snapshot: LibrarySnapshot) throws {
        try saveIndex(snapshot)
        allow(snapshot)
        // An incomplete first sync cannot tell us which older copies are obsolete.
        guard snapshot.firstPage == nil else { return }
        let files = try contents()
        try pruneThreads(files)
        if let requests = files["request"] {
            for id in requests.subtracting(snapshot.entries.map(\.id)) { downloaded(id) }
        }
        for (ext, names) in files where ["html", "mp3", "time", "photos", "pictured", "narrating"].contains(ext) {
            for name in names.subtracting(allowed) {
                try manager.removeItem(at: directory.appending(path: name + "." + ext))
            }
        }
        for name in (files["picture"] ?? []).subtracting(pictures) {
            try manager.removeItem(at: directory.appending(path: name + ".picture"))
        }
    }

    private func write(_ data: Data, _ name: String) throws {
        guard !closed else { throw CancellationError() }
        try data.write(to: directory.appending(path: name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func savePlaces(_ places: [String: ReadingPlace]) throws {
        try write(JSONEncoder().encode(places), "places")
    }

    func saveXPlaces(_ places: [String: String]) throws {
        try write(JSONEncoder().encode(places), "x-places")
    }

    private func validThread(_ version: String) -> Bool {
        !closed && (threadExpiry[version] ?? 0) > Date.now.timeIntervalSince1970 * 1000
    }

    // The posts and their inline images live in a single, atomic file. The
    // foreground reader and the download queue can share its network request.
    func thread(_ entry: Entry, api: LibraryAPI) async throws -> (XThread, stored: Bool) {
        guard let x = entry.x, let version = x.copyID, validThread(version) else { throw KeepError.changed }
        let name = version + ".xread"
        let file = directory.appending(path: name)
        if let data = try? Data(contentsOf: file), let copy = try? XThread.decode(data, for: x) {
            return (copy, true)
        }
        let started = generation
        let task: Task<Data, Error>
        if let existing = threadTasks[version] { task = existing }
        else {
            task = Task { try await api.xThread(entry, version: version) }
            threadTasks[version] = task
        }
        defer { if generation == started { threadTasks[version] = nil } }
        let data = try await task.value
        try Task.checkCancellation()
        guard generation == started, validThread(version) else { throw CancellationError() }
        let copy = try XThread.decode(data, for: x)
        do { try write(data, name) } catch { return (copy, false) }
        return (copy, true)
    }

    private func stopThreads() {
        generation += 1
        for task in threadTasks.values { task.cancel() }
        threadTasks.removeAll()
    }

    func article(_ id: String) -> Data? {
        guard !closed, allowed.contains(id) else { return nil }
        return try? Data(contentsOf: directory.appending(path: id + ".html"))
    }

    func saveArticle(_ data: Data, id: String) throws {
        guard allowed.contains(id), UUID(uuidString: id) != nil else { throw CancellationError() }
        try write(data, id + ".html")
        // A crash or failed write before this point must leave the last copy readable.
        if let old = previousArticles.removeValue(forKey: id), UUID(uuidString: old) != nil, old != id {
            allowed.remove(old)
            for ext in ["html", "photos", "pictured"] {
                try? manager.removeItem(at: directory.appending(path: old + "." + ext))
            }
        }
    }

    func photo(_ url: URL, article: String) -> Data? {
        guard !closed, allowed.contains(article) else { return nil }
        return try? Data(contentsOf: photoFile(url, article: article))
    }

    func savePhoto(_ data: Data, url: URL, article: String) throws {
        guard !closed, allowed.contains(article), UUID(uuidString: article) != nil else { throw CancellationError() }
        try manager.createDirectory(at: photoFile(url, article: article).deletingLastPathComponent(),
                                    withIntermediateDirectories: true)
        try data.write(to: photoFile(url, article: article),
                       options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func finishPhotos(_ article: String) throws {
        guard !closed, allowed.contains(article), UUID(uuidString: article) != nil else { throw CancellationError() }
        try write(Data(), article + ".pictured")
    }

    // Photos are named by their address, inside the folder of the article that shows them.
    private func photoFile(_ url: URL, article: String) -> URL {
        let name = Self.digest(url, bytes: 32)
        return directory.appending(path: article + ".photos/" + name)
    }

    // A list row's picture, already made small, named by the address it came from.
    // It stays for as long as a saved item shows it, so a list looks the same offline.
    func picture(_ url: URL) -> Data? {
        let name = Self.pictureName(url)
        guard !closed, pictures.contains(name) else { return nil }
        return try? Data(contentsOf: directory.appending(path: name + ".picture"))
    }

    func savePicture(_ data: Data, url: URL) throws {
        let name = Self.pictureName(url)
        guard pictures.contains(name) else { throw CancellationError() }
        try write(data, name + ".picture")
    }

    static func pictureName(_ url: URL) -> String {
        digest(url, bytes: 16)
    }

    private static let hex = Array("0123456789abcdef".utf8)
    private static func digest(_ url: URL, bytes: Int) -> String {
        var result = [UInt8]()
        result.reserveCapacity(bytes * 2)
        for byte in SHA256.hash(data: Data(url.absoluteString.utf8)).prefix(bytes) {
            result.append(hex[Int(byte >> 4)])
            result.append(hex[Int(byte & 15)])
        }
        return String(decoding: result, as: UTF8.self)
    }

    func time(_ id: String) -> Double { read(Double.self, id + ".time") ?? 0 }

    func saveTime(_ seconds: Double, id: String) throws {
        guard allowed.contains(id) else { return }
        try write(JSONEncoder().encode(seconds), id + ".time")
    }

    func markNarrating(_ article: String, pending: Bool) throws {
        guard !closed, allowed.contains(article), UUID(uuidString: article) != nil else { throw KeepError.changed }
        let name = article + ".narrating"
        if pending { try write(Data(), name) }
        else { try manager.removeItem(at: directory.appending(path: name)) }
    }

    func audio(_ recording: Entry.Recording, bookmark: String, api: LibraryAPI, prefetch: Bool) async throws -> URL {
        let id = recording.id
        guard !closed, allowed.contains(id), UUID(uuidString: id) != nil else { throw KeepError.changed }
        let file = directory.appending(path: id + ".mp3")
        if manager.fileExists(atPath: file.path) { return file }
        let started = generation
        let path = "api/bookmarks/\(bookmark)/narration/audio"
        var request = URLRequest(url: api.session.origin.appending(path: path), timeoutInterval: 60)
        request.allowsConstrainedNetworkAccess = !prefetch
        request.setValue("Bearer \(api.session.token)", forHTTPHeaderField: "Authorization")
        let (temp, response) = try await fetchAudio(request)
        defer { try? manager.removeItem(at: temp) }
        try KeepClient.validate(response, authenticated: true)
        try Task.checkCancellation()
        guard !closed, started == generation, allowed.contains(id) else { throw CancellationError() }
        try Self.verify(temp, recording)
        if !manager.fileExists(atPath: file.path) { try manager.moveItem(at: temp, to: file) }
        return file
    }

    static func verify(_ url: URL, _ expected: Entry.Recording) throws {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var hash = SHA256()
        var count = 0
        while let chunk = try file.read(upToCount: 128 * 1024), !chunk.isEmpty {
            try Task.checkCancellation()
            count += chunk.count
            hash.update(data: chunk)
        }
        let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
        guard count == expected.byte_size, digest == expected.sha256 else { throw URLError(.cannotDecodeContentData) }
    }

    func clearDownloads() throws {
        guard !closed else { return }
        stopThreads()
        allowed.subtract(previousArticles.values)
        previousArticles.removeAll()
        for file in try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            where ["html", "mp3", "photos", "pictured", "xread", "narrating", "picture", "request"].contains(file.pathExtension) {
            try manager.removeItem(at: file)
        }
    }

    func close(keepEdits: Bool = false) throws {
        closed = true
        stopThreads()
        if manager.fileExists(atPath: directory.path) { try manager.removeItem(at: directory) }
        if !keepEdits && manager.fileExists(atPath: editFile.path) { try manager.removeItem(at: editFile) }
    }
}
