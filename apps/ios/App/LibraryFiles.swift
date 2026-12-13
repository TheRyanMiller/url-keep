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

    // A missing or unreadable Keychain must not leave a detached library on disk.
    static func restoreSession(root: URL = LibraryFiles.root, read: () throws -> Session?) async throws -> Session? {
        let session = Result { try read() }
        let keep = (try? session.get())?.libraryID.uuidString
        let manager = FileManager.default
        if manager.fileExists(atPath: root.path) {
            for folder in try manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
                where folder.lastPathComponent != keep {
                try manager.removeItem(at: folder)
            }
        }
        return try session.get()
    }

    private let directory: URL
    private let manager = FileManager.default
    private var closed = false
    private var allowed = Set<String>()

    init(id: UUID, root: URL = LibraryFiles.root) {
        directory = root.appending(path: id.uuidString, directoryHint: .isDirectory)
    }

    struct Local {
        let snapshot: LibrarySnapshot?
        let articles: Set<String>
        let recordings: Set<String>
        let places: [String: ReadingPlace]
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
        return Local(snapshot: snapshot, articles: files["html"] ?? [], recordings: files["mp3"] ?? [],
                     places: places)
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
    }

    func install(_ snapshot: LibrarySnapshot) throws {
        guard !closed else { throw CancellationError() }
        try write(JSONEncoder().encode(snapshot), "index")
        allow(snapshot)
        for (ext, names) in try contents() where ["html", "mp3", "time"].contains(ext) {
            for name in names.subtracting(allowed) {
                try manager.removeItem(at: directory.appending(path: name + "." + ext))
            }
        }
    }

    private func write(_ data: Data, _ name: String) throws {
        guard !closed else { throw CancellationError() }
        try data.write(to: directory.appending(path: name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func savePlaces(_ places: [String: ReadingPlace]) throws {
        try write(JSONEncoder().encode(places), "places")
    }

    func article(_ id: String) -> Data? {
        guard !closed, allowed.contains(id) else { return nil }
        return try? Data(contentsOf: directory.appending(path: id + ".html"))
    }

    func saveArticle(_ data: Data, id: String) throws {
        guard allowed.contains(id), UUID(uuidString: id) != nil else { throw CancellationError() }
        try write(data, id + ".html")
    }

    func time(_ id: String) -> Double { read(Double.self, id + ".time") ?? 0 }

    func saveTime(_ seconds: Double, id: String) throws {
        guard allowed.contains(id) else { return }
        try write(JSONEncoder().encode(seconds), id + ".time")
    }

    func audio(_ recording: Entry.Recording, bookmark: String, api: LibraryAPI) async throws -> URL {
        let id = recording.id
        guard !closed, allowed.contains(id), UUID(uuidString: id) != nil else { throw KeepError.changed }
        let file = directory.appending(path: id + ".mp3")
        if manager.fileExists(atPath: file.path) { return file }
        let path = "api/bookmarks/\(bookmark)/narration/audio"
        var request = URLRequest(url: api.session.origin.appending(path: path), timeoutInterval: 60)
        request.setValue("Bearer \(api.session.token)", forHTTPHeaderField: "Authorization")
        let (temp, response) = try await KeepClient.session.download(for: request)
        defer { try? manager.removeItem(at: temp) }
        try KeepClient.validate(response, authenticated: true)
        try Task.checkCancellation()
        guard !closed, allowed.contains(id) else { throw CancellationError() }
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
        guard count == expected.byte_size, digest == expected.sha256 else { throw KeepError.incompatible }
    }

    func clearDownloads() throws {
        guard !closed else { return }
        for file in try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            where ["html", "mp3"].contains(file.pathExtension) {
            try manager.removeItem(at: file)
        }
    }

    func close() throws {
        closed = true
        if manager.fileExists(atPath: directory.path) { try manager.removeItem(at: directory) }
    }
}
