import Foundation
import Observation

struct WatchPoint: Codable, Equatable {
    let bookmark_id: String
    var sequence = 0
    var position = 0
    var duration = 0
    var watched = false

    var remaining: String? {
        guard duration > 0 else { return nil }
        let seconds = max(0, duration - position)
        let time = seconds < 3600
            ? String(format: "%d:%02d", seconds / 60, seconds % 60)
            : String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
        return position == 0 ? time : time + " left"
    }
}

struct VideoCopy: Codable, Identifiable {
    let id: String
    let bytes: Int
    let date: Date
}

private struct VideoIndex: Codable {
    var cursor = 0
    var points = [String: WatchPoint]()
    var pending = Set<String>()
    var copies = [String: VideoCopy]()
    var limitGB = 5.0
    var wifiOnly = true
    var confirmed = false
}

@MainActor @Observable
final class VideoLibrary {
    private let api: LibraryAPI
    private let folder: URL
    private var index = VideoIndex()
    private var closed = false
    @ObservationIgnored private var syncing: Task<Void, Never>?
    @ObservationIgnored private var writing = [String: Task<Void, Never>]()
    @ObservationIgnored private var transfer: Task<Void, Never>?
    private(set) var downloading: String?
    private(set) var progress: Double?
    var error: String?
    var limitGB: Double {
        get { index.limitGB }
        set {
            guard downloading == nil, (0.1...1000).contains(newValue) else { return }
            index.limitGB = newValue
            persist()
        }
    }
    var wifiOnly: Bool {
        get { index.wifiOnly }
        set { index.wifiOnly = newValue; persist() }
    }
    var confirmed: Bool { index.confirmed }
    var copies: [String: VideoCopy] { index.copies }
    var used: Int { index.copies.values.reduce(0) { $0 + $1.bytes } }
    var available: Int { max(0, Int(limitGB * 1_000_000_000) - used) }

    init(api: LibraryAPI, root: URL) {
        self.api = api
        folder = root.appending(path: api.session.libraryID.uuidString + "/videos", directoryHint: .isDirectory)
    }

    func open() {
        guard !closed else { return }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appending(path: "index")
            if FileManager.default.fileExists(atPath: file.path) {
                index = try JSONDecoder().decode(VideoIndex.self, from: Data(contentsOf: file))
            }
        } catch { self.error = "Couldn’t open video storage." }
    }

    private func persist() {
        guard !closed else { return }
        do {
            try JSONEncoder().encode(index).write(to: folder.appending(path: "index"),
                                                  options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch { self.error = "Couldn’t save video settings or progress." }
    }

    func reconcile(_ entries: [Entry]) {
        let keep = Set(entries.filter(\.video).map(\.id))
        if let downloading, !keep.contains(downloading) { cancel() }
        index.points = index.points.filter { keep.contains($0.key) }
        index.pending.formIntersection(keep)
        index.copies = index.copies.filter { keep.contains($0.key) && local($0.key) != nil }
        if let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) {
            for file in files where file.pathExtension == "mp4" && index.copies[file.deletingPathExtension().lastPathComponent] == nil {
                try? FileManager.default.removeItem(at: file)
            }
        }
        persist()
    }

    func close() {
        closed = true
        cancel()
        syncing?.cancel()
        for task in writing.values { task.cancel() }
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

    func local(_ id: String) -> URL? {
        guard !closed, UUID(uuidString: id) != nil, let copy = index.copies[id] else { return nil }
        let file = folder.appending(path: id + ".mp4")
        guard (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) == copy.bytes else { return nil }
        return file
    }

    func remove(_ ids: [String]) {
        for id in ids where UUID(uuidString: id) != nil && index.copies[id] != nil {
            do {
                let url = folder.appending(path: id + ".mp4")
                if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                index.copies[id] = nil
            } catch { self.error = "Couldn’t remove download." }
        }
        persist()
    }

    func cancel() { transfer?.cancel() }

    func download(_ entry: Entry) {
        guard !closed, downloading == nil, entry.video, entry.bookmark.downloadable == true,
              UUID(uuidString: entry.id) != nil, local(entry.id) == nil else { return }
        guard available > 0 else { error = "Video storage is full. Remove downloads or raise the limit."; return }
        downloading = entry.id
        index.confirmed = true
        persist()
        error = nil
        transfer = Task {
            defer { downloading = nil; progress = nil; transfer = nil }
            do { try await receive(entry.id) }
            catch where Task.isCancelled { }
            catch KeepError.changed { self.error = "Server busy or out of video storage. Try again later." }
            catch let reason as VideoProblem { self.error = reason.rawValue }
            catch let failure as URLError where wifiOnly && failure.code == .notConnectedToInternet {
                self.error = "Connect to Wi-Fi or turn off Wi-Fi only in Video settings."
            }
            catch { self.error = "Couldn’t download this video. Try again." }
        }
    }

    private func checkSpace(for size: Int) throws {
        let free = try folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        if let bytes = free.volumeAvailableCapacityForImportantUsage, bytes < size + 256_000_000 {
            throw VideoProblem.space
        }
    }

    private func receive(_ id: String) async throws {
        try checkSpace(for: 1)
        // Send only the user-selected allowance. Device free space stays local.
        let body = try JSONEncoder().encode(["available": available])
        let token = api.session.token
        let first = try await api.client.request("bookmarks/\(id)/download", method: "POST", token: token,
                                                 jsonData: body, allowsCellularAccess: !wifiOnly)
        var job = try JSONDecoder().decode(VideoJob.self, from: first)
        guard UUID(uuidString: job.id) != nil else { throw KeepError.incompatible }
        let path = "downloads/" + job.id
        defer {
            Task { [api] in _ = try? await api.client.request(path, method: "DELETE", token: token) }
        }
        let deadline = Date.now.addingTimeInterval(21 * 60)
        while job.state == "preparing" && Date.now < deadline {
            try await Task.sleep(for: .seconds(1))
            let data = try await api.client.request(path, token: token, allowsCellularAccess: !wifiOnly)
            job = try JSONDecoder().decode(VideoJob.self, from: data)
        }
        if job.error == "device_full" { throw VideoProblem.full }
        if job.error == "server_full" { throw VideoProblem.server }
        guard job.state == "ready", job.bytes > 0, let sha = job.sha256 else { throw KeepError.unavailable }
        guard job.mime == "video/mp4" || job.mime == "video/x-m4v" else { throw VideoProblem.format }
        guard job.bytes <= available else { throw VideoProblem.full }
        try checkSpace(for: job.bytes)
        var request = URLRequest(url: api.session.origin.appending(path: "api/" + path + "/file"), timeoutInterval: 60)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.allowsCellularAccess = !wifiOnly
        progress = 0
        let delegate = VideoTransfer(limit: job.bytes) { [weak self] fraction in
            Task { @MainActor in
                if self?.downloading == id { self?.progress = fraction }
            }
        }
        let (temporary, response) = try await KeepClient.session.download(for: request, delegate: delegate)
        defer { try? FileManager.default.removeItem(at: temporary) }
        try KeepClient.validate(response, authenticated: true)
        guard (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "ETag") == "\"\(sha)\"" else {
            throw KeepError.incompatible
        }
        try await Self.verify(temporary, bytes: job.bytes, sha: sha)
        try Task.checkCancellation()
        guard !closed, job.bytes <= available else { throw VideoProblem.full }
        let file = folder.appending(path: id + ".mp4")
        try FileManager.default.moveItem(at: temporary, to: file)
        index.copies[id] = VideoCopy(id: id, bytes: job.bytes, date: Date())
        persist()
    }

    private nonisolated static func verify(_ file: URL, bytes: Int, sha: String) async throws {
        try LibraryFiles.verify(file, bytes: bytes, sha256: sha)
    }
}

private struct VideoJob: Decodable {
    let id: String
    let state: String
    let bytes: Int
    let mime: String?
    let sha256: String?
    let error: String?
}

private enum VideoProblem: String, Error {
    case full = "Video storage limit reached. Remove downloads or increase the limit."
    case space = "Not enough space on this iPhone."
    case server = "This video exceeds the server’s storage allowance."
    case format = "This video format can’t be saved on iPhone."
}

private final class VideoTransfer: NSObject, URLSessionDownloadDelegate {
    let limit: Int
    let update: @Sendable (Double) -> Void

    init(limit: Int, update: @escaping @Sendable (Double) -> Void) {
        self.limit = limit
        self.update = update
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten bytes: Int64, totalBytesExpectedToWrite expected: Int64) {
        guard bytes <= limit, expected <= limit else { downloadTask.cancel(); return }
        if bytes * 100 / Int64(limit) != (bytes - bytesWritten) * 100 / Int64(limit) {
            update(Double(bytes) / Double(limit))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
