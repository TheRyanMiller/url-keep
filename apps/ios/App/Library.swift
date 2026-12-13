import Foundation
import Observation

enum DownloadPolicy: String, CaseIterable {
    case opened = "When opened"
    case recent = "Latest 20"
    case all = "All articles"
}

@MainActor @Observable
final class Library {
    let api: LibraryAPI
    let files: LibraryFiles
    let player = Narration()
    private(set) var snapshot: LibrarySnapshot?
    private var loaded = false
    var refreshing: Bool { syncTask != nil }
    private var syncTask: Task<Void, Never>?
    private(set) var syncProblem: String?
    private(set) var expired = false
    private(set) var articles = Set<String>()
    private(set) var recordings = Set<String>()
    private(set) var places = [String: ReadingPlace]()
    var downloading: Bool { downloads != nil }
    private var failedDownloads = Set<String>()
    private var downloadProblem: String?
    var downloadError: String? {
        downloadProblem ?? (failedDownloads.isEmpty ? nil : "Some articles didn’t download.")
    }
    var notice: String?
    var issue: String?
    // Saves shared while offline that haven't reached the server yet.
    private(set) var waiting = 0
    private let outbox: Outbox?
    var policy: DownloadPolicy {
        didSet {
            UserDefaults.standard.set(policy.rawValue, forKey: "downloads")
            download(retry: true)
        }
    }
    private var closed = false
    private var again = false
    private(set) var downloads: Task<Void, Never>?

    var entries: [Entry] { snapshot?.entries ?? [] }
    var capabilities: Instance.Capabilities { snapshot?.capabilities ?? api.session.instance.capabilities }

    init(_ session: Session, client: KeepClient? = nil, root: URL = LibraryFiles.root, outbox: Outbox? = .shared) {
        api = LibraryAPI(session, client: client)
        files = LibraryFiles(id: session.libraryID, root: root)
        self.outbox = outbox
        policy = DownloadPolicy(rawValue: UserDefaults.standard.string(forKey: "downloads") ?? "") ?? .recent
    }

    func activate() async {
        await refresh(retryDownloads: true)
        while !Task.isCancelled && !closed && !expired {
            let pending = entries.contains(where: \.pending)
            do { try await Task.sleep(for: .seconds(pending && syncProblem == nil ? 5 : 45)) }
            catch { break }
            await refresh()
        }
    }

    func refresh(retryDownloads: Bool = false) async {
        guard !closed, !expired else { return }
        if retryDownloads {
            failedDownloads.removeAll()
            downloadProblem = nil
        }
        if let syncTask {
            again = true
            await syncTask.value
            return
        }
        let task = Task {
            defer { syncTask = nil }
            await synchronize()
        }
        syncTask = task
        await task.value
    }

    private func synchronize() async {
        if !loaded {
            do {
                let local = try await files.open()
                guard !closed else { return }
                snapshot = local.snapshot
                articles = local.articles
                recordings = local.recordings
                places = local.places
            } catch {
                syncProblem = "Couldn’t open downloads"
                return
            }
            loaded = true
        }
        repeat {
            again = false
            await sendWaiting()
            do {
                let next = try await api.sync(after: snapshot)
                guard !closed else { return }
                if let next {
                    try await files.install(next)
                    guard !closed else { return }
                    let readable = Set(next.entries.compactMap { $0.readable?.id })
                    let audio = Set(next.entries.compactMap { $0.narration?.id })
                    articles.formIntersection(readable)
                    failedDownloads.formIntersection(readable)
                    recordings.formIntersection(audio)
                    let previousCount = places.count
                    places = places.filter { readable.contains($0.key) }
                    if places.count != previousCount { try? await files.savePlaces(places) }
                    if let id = player.recordingID, !audio.contains(id) { player.stop() }
                    snapshot = next
                }
                let reconnected = syncProblem != nil
                syncProblem = nil
                if next != nil || !downloading { download(retry: reconnected) }
            } catch KeepError.signIn {
                expired = true
            } catch KeepError.limited {
                syncProblem = "Rate limited"
            } catch KeepError.wrongServer {
                syncProblem = "Check server address"
            } catch {
                guard !Task.isCancelled else { return }
                syncProblem = error is URLError ? "Offline" : "Sync unavailable"
            }
        } while again && !closed && !expired && !Task.isCancelled
    }

    private func sendWaiting() async {
        guard let outbox else { return }
        let result = await outbox.deliver(as: api.session, client: api.client)
        guard !closed else { return }
        waiting = result.waiting
        if let title = result.refused.first {
            notice = result.refused.count == 1 ? "Couldn’t save “\(title)”" : "Couldn’t save \(result.refused.count) links"
        }
    }

    func report(_ error: Error) {
        if closed || error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if case KeepError.signIn = error { expired = true; return }
        if error is URLError { syncProblem = "Offline" }
        issue = error.localizedDescription
    }

    func mutate(_ operation: () async throws -> Void) async -> Bool {
        do {
            try await operation()
            await refresh()
            return true
        } catch { report(error); return false }
    }

    func body(_ id: String) async throws -> Data {
        if let data = await files.article(id) { return data }
        let data = try await api.body(id)
        try Task.checkCancellation()
        do {
            try await files.saveArticle(data, id: id)
            articles.insert(id)
            failedDownloads.remove(id)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            downloadProblem = "Couldn’t store this article. Check the available space on your iPhone."
        }
        return data
    }

    private func download(retry: Bool) {
        downloads?.cancel()
        downloads = nil
        if retry {
            failedDownloads.removeAll()
            downloadProblem = nil
        }
        guard policy != .opened, syncProblem == nil, downloadProblem == nil, !closed else { return }
        let targets = entries.lazy.compactMap { $0.readable?.id }.prefix(policy == .recent ? 20 : Int.max)
        let missing = Array(targets.filter { !self.articles.contains($0) && !self.failedDownloads.contains($0) })
        guard !missing.isEmpty else { return }
        downloads = Task {
            defer { if !Task.isCancelled { downloads = nil } }
            for id in missing {
                do {
                    try Task.checkCancellation()
                    _ = try await body(id)
                    if downloadProblem != nil { break }
                } catch KeepError.signIn {
                    expired = true
                    return
                } catch KeepError.limited {
                    downloadProblem = KeepError.limited.localizedDescription
                    return
                } catch {
                    guard !Task.isCancelled, !(error is CancellationError) else { return }
                    if let network = error as? URLError,
                       [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .networkConnectionLost].contains(network.code) {
                        syncProblem = "Offline"
                        return
                    }
                    // An immutable copy can fail independently. Leave it for explicit retry.
                    failedDownloads.insert(id)
                }
            }
        }
    }

    func remember(_ place: ReadingPlace, articleID: String) {
        guard !closed, entries.contains(where: { $0.readable?.id == articleID }) else { return }
        places[articleID] = place
        Task { try? await files.savePlaces(places) }
    }

    func listen(_ entry: Entry) async throws {
        guard let audio = entry.narration else { throw KeepError.changed }
        let file = try await files.audio(audio, bookmark: entry.id, api: api)
        let time = await files.time(audio.id)
        try Task.checkCancellation()
        guard !closed, entries.contains(where: { $0.narration?.id == audio.id }) else { return }
        recordings.insert(audio.id)
        try player.start(file, entry: entry, from: time, files: files)
    }

    func clearDownloads() async {
        policy = .opened
        player.stop()
        do {
            try await files.clearDownloads()
            articles.removeAll()
            recordings.removeAll()
        } catch { report(error) }
    }

    func close() async throws {
        closed = true
        syncTask?.cancel()
        downloads?.cancel()
        player.stop()
        try await files.close()
    }
}
