import Foundation
import CryptoKit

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

    // A sign-in that has ended must not leave its library on disk. A Keychain that can't be read,
    // as when the app starts behind the lock screen, says nothing about the sign-in: keep everything.
    static func restoreSession(root: URL = LibraryFiles.root, read: () throws -> Session?) async throws -> Session? {
        let session = try read()
        let keep = session?.libraryID.uuidString
        let manager = FileManager.default
        if manager.fileExists(atPath: root.path) {
            for folder in try manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
                where folder.lastPathComponent != keep {
                try manager.removeItem(at: folder)
            }
        }
        return session
    }

    private let directory: URL
    private let manager = FileManager.default
    private var closed = false
    private var allowed = Set<String>()
    private var pictures = Set<String>()
    private var threadExpiry = [String: Double]()
    private var threadTasks = [String: Task<Data, Error>]()
    private var generation = 0
    typealias AudioTransport = (URLRequest) async throws -> (URL, URLResponse)
    private let fetchAudio: AudioTransport

    init(id: UUID, root: URL = LibraryFiles.root, audio: AudioTransport? = nil) {
        directory = root.appending(path: id.uuidString, directoryHint: .isDirectory)
        fetchAudio = audio ?? { try await KeepClient.session.download(for: $0) }
    }

    struct Local {
        let snapshot: LibrarySnapshot?
        let articles: Set<String>
        let threads: Set<String>
        let xPlaces: [String: String]
        let recordings: Set<String>
        let pendingAudio: Set<String>
        let places: [String: ReadingPlace]
        // Articles whose photos have all been fetched or tried.
        let photographed: Set<String>
    }

    func open() throws -> Local {
        guard !closed else { throw CancellationError() }
        var folder = directory
        try manager.createDirectory(at: folder, withIntermediateDirectories: true,
                                    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try folder.setResourceValues(options)
        let snapshot = read(LibrarySnapshot.self, "index")
        let places = read([String: ReadingPlace].self, "places") ?? [:]
        let files = try contents()
        if let snapshot { allow(snapshot) }
        try pruneThreads(files)
        let xPlaces = read([String: String].self, "x-places") ?? [:]
        let photographed = (files["photos"] ?? []).filter {
            manager.fileExists(atPath: directory.appending(path: $0 + ".photos/complete").path)
        }
        return Local(snapshot: snapshot, articles: files["html"] ?? [],
                     threads: (files["xread"] ?? []).intersection(threadExpiry.keys), xPlaces: xPlaces,
                     recordings: files["mp3"] ?? [],
                     pendingAudio: files["narrating"] ?? [],
                     places: places, photographed: photographed)
    }

    private func read<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        guard let data = try? Data(contentsOf: directory.appending(path: name)) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    private func contents() throws -> [String: Set<String>] {
        var files = [String: Set<String>]()
        for file in try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
            files[file.pathExtension, default: []].insert(file.deletingPathExtension().lastPathComponent)
        }
        return files
    }

    private func allow(_ snapshot: LibrarySnapshot) {
        allowed = Set(snapshot.entries.compactMap { $0.readable?.id })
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
        try write(JSONEncoder().encode(snapshot), "index")
    }

    func install(_ snapshot: LibrarySnapshot) throws {
        try saveIndex(snapshot)
        allow(snapshot)
        let files = try contents()
        try pruneThreads(files)
        for (ext, names) in files where ["html", "mp3", "time", "photos", "narrating"].contains(ext) {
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
        let folder = directory.appending(path: article + ".photos", directoryHint: .isDirectory)
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data().write(to: folder.appending(path: "complete"))
    }

    // Photos are named by their address, inside the folder of the article that shows them.
    private func photoFile(_ url: URL, article: String) -> URL {
        let name = SHA256.hash(data: Data(url.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined()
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
        SHA256.hash(data: Data(url.absoluteString.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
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
        for file in try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            where ["html", "mp3", "photos", "xread", "narrating", "picture"].contains(file.pathExtension) {
            try manager.removeItem(at: file)
        }
    }

    func close() throws {
        closed = true
        stopThreads()
        if manager.fileExists(atPath: directory.path) { try manager.removeItem(at: directory) }
    }
}
