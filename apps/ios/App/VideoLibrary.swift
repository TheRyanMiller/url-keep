import Foundation
import Observation

// Use the same clock for video, narrated articles and both player sizes.
extension TimeInterval {
    private var wholeSeconds: Int {
        guard self > 0, self < Double(Int.max) else { return 0 }
        return Int(self)
    }

    var playbackTime: String {
        let seconds = wholeSeconds
        if seconds >= 3600 {
            return String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
        }
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    var spokenTime: String {
        Duration.seconds(wholeSeconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
    }
}

struct WatchPoint: Codable, Equatable {
    let bookmark_id: String
    var sequence = 0
    var position = 0
    var duration = 0
    var watched = false

    var remaining: String? {
        guard duration > 0 else { return nil }
        let time = TimeInterval(duration - position).playbackTime
        return position == 0 ? time : time + " left"
    }
}

private struct VideoIndex: Codable {
    var cursor = 0
    var points = [String: WatchPoint]()
    var pending = Set<String>()
}

@MainActor @Observable
final class VideoLibrary {
    private let api: LibraryAPI
    private let folder: URL
    private let unsent: URL
    private var index = VideoIndex()
    private var closed = false
    @ObservationIgnored private var syncing: Task<Void, Never>?
    @ObservationIgnored private var writing = [String: Task<Void, Never>]()
    var error: String?

    init(api: LibraryAPI, root: URL) {
        self.api = api
        folder = root.appending(path: api.session.libraryID.uuidString + "/videos", directoryHint: .isDirectory)
        unsent = LibraryFiles.pendingFile(for: api.session, root: root).appendingPathExtension("watch")
    }

    func open() {
        guard !closed else { return }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appending(path: "index")
            if !FileManager.default.fileExists(atPath: file.path), FileManager.default.fileExists(atPath: unsent.path) {
                try FileManager.default.moveItem(at: unsent, to: file)
            }
            if FileManager.default.fileExists(atPath: file.path) {
                index = try JSONDecoder().decode(VideoIndex.self, from: Data(contentsOf: file))
            }
        } catch { self.error = "Couldn’t open watch progress." }
    }

    private func persist() {
        guard !closed else { return }
        do {
            try JSONEncoder().encode(index).write(to: folder.appending(path: "index"),
                                                  options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch { self.error = "Couldn’t save watch progress." }
    }

    func reconcile(_ entries: [Entry]) {
        let keep = Set(entries.filter(\.video).map(\.id))
        index.points = index.points.filter { keep.contains($0.key) }
        index.pending.formIntersection(keep)
        persist()
    }

    func close(keepEdits: Bool = false) throws {
        closed = true
        syncing?.cancel()
        for task in writing.values { task.cancel() }
        if keepEdits && !index.pending.isEmpty {
            // Start the next login at cursor zero so it fetches the rest of the history.
            let points = index.points.filter { index.pending.contains($0.key) }
            let waiting = VideoIndex(points: points, pending: index.pending)
            try LibraryFiles.prepareDirectory(unsent.deletingLastPathComponent())
            try JSONEncoder().encode(waiting).write(to: unsent,
                                                   options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } else if !keepEdits && FileManager.default.fileExists(atPath: unsent.path) {
            try FileManager.default.removeItem(at: unsent)
        }
    }

    func point(_ id: String) -> WatchPoint { index.points[id] ?? WatchPoint(bookmark_id: id) }

    func record(_ id: String, position: Int, duration: Int, watched: Bool) {
        guard !closed, UUID(uuidString: id) != nil, (0...604800).contains(position),
              (0...604800).contains(duration) else { return }
        let value = WatchPoint(bookmark_id: id, sequence: point(id).sequence, position: watched ? 0 : position,
                               duration: duration, watched: watched)
        guard value != point(id) else { return }
        index.points[id] = value
        index.pending.insert(id)
        persist()
        flush(id)
    }

    func toggle(_ id: String) {
        record(id, position: 0, duration: point(id).duration, watched: !point(id).watched)
    }

    // Serialize writes per save. Older offline edits lose to a newer version on the server.
    @discardableResult private func flush(_ id: String) -> Task<Void, Never> {
        if let task = writing[id] { return task }
        struct Result: Decodable { let applied: Bool; let state: WatchPoint }
        let task = Task {
            defer { writing[id] = nil }
            while !closed && index.pending.contains(id) {
                let sent = point(id)
                do {
                    let data = try await api.client.request("bookmarks/\(id)/progress", method: "PUT", token: api.session.token,
                                                            jsonData: JSONEncoder().encode(sent))
                    let result = try JSONDecoder().decode(Result.self, from: data)
                    guard !closed, index.pending.contains(id), result.state.bookmark_id == id else { return }
                    if !result.applied || sent == point(id) {
                        index.pending.remove(id)
                        index.points[id] = result.state
                    } else { index.points[id]?.sequence = result.state.sequence }
                    persist()
                } catch { return }
            }
        }
        writing[id] = task
        return task
    }

    @discardableResult func sync() -> Task<Void, Never> {
        if let syncing { return syncing }
        struct Page: Decodable { let items: [WatchPoint] }
        let task = Task {
            defer { syncing = nil }
            for id in index.pending { await flush(id).value }
            while !closed {
                do {
                    let data = try await api.client.request("videos/progress", token: api.session.token,
                                                            query: [.init(name: "after", value: String(index.cursor))])
                    let items = try JSONDecoder().decode(Page.self, from: data).items
                    guard !closed, items.count <= 100, let after = items.last?.sequence, after > index.cursor else { return }
                    for row in items where !index.pending.contains(row.bookmark_id) && row.sequence > point(row.bookmark_id).sequence {
                        index.points[row.bookmark_id] = row
                    }
                    index.cursor = after
                    persist()
                    if items.count < 100 { return }
                } catch { return }
            }
        }
        syncing = task
        return task
    }
}
