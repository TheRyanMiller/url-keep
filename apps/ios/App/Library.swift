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
    private(set) var loaded = false
    var refreshing: Bool { syncTask != nil }
    private var syncTask: Task<Void, Never>?
    private(set) var offline = false
    private(set) var expired = false
    private(set) var articles = Set<String>()
    private(set) var recordings = Set<String>()
    private(set) var places = [String: ReadingPlace]()
    private(set) var downloading = false
    private(set) var downloadError: String?
    var notice: String?
    var issue: String?
    var policy: DownloadPolicy {
        didSet {
            UserDefaults.standard.set(policy.rawValue, forKey: "downloads")
            download()
        }
    }
    private var closed = false
    private var again = false
    private var downloads: Task<Void, Never>?

    var entries: [Entry] { snapshot?.entries ?? [] }
    var capabilities: Instance.Capabilities { snapshot?.capabilities ?? api.session.instance.capabilities }

    init(_ session: Session, client: KeepClient? = nil, root: URL = LibraryFiles.root) {
        api = LibraryAPI(session, client: client)
        files = LibraryFiles(id: session.libraryID, root: root)
        policy = DownloadPolicy(rawValue: UserDefaults.standard.string(forKey: "downloads") ?? "") ?? .recent
    }

    func activate() async {
        if !loaded {
            do {
                let local = try await files.open()
                guard !closed else { return }
                snapshot = local.snapshot
                articles = local.articles
                recordings = local.recordings
                places = local.places
            } catch { report(error) }
            loaded = true
        }
        await refresh()
        while !Task.isCancelled && !closed && !expired {
            let pending = entries.contains(where: \.pending)
            do { try await Task.sleep(for: .seconds(pending && !offline ? 5 : 45)) }
            catch { break }
            await refresh()
        }
    }

    func refresh() async {
        guard loaded, !closed, !expired else { return }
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
        repeat {
            again = false
            do {
                let next = try await api.sync(after: snapshot)
                guard !closed else { return }
                if let next {
                    try await files.install(next)
                    guard !closed else { return }
                    let readable = Set(next.entries.compactMap { $0.readable?.id })
                    let audio = Set(next.entries.compactMap { $0.narration?.id })
                    articles.formIntersection(readable)
                    recordings.formIntersection(audio)
                    let previousCount = places.count
                    places = places.filter { readable.contains($0.key) }
                    if places.count != previousCount { try? await files.savePlaces(places) }
                    if let id = player.recordingID, !audio.contains(id) { player.stop() }
                    snapshot = next
                }
                offline = false
                if next != nil || !downloading { download() }
            } catch is CancellationError {
                return
            } catch is URLError where Task.isCancelled {
                return
            } catch let error as URLError where error.code != .cancelled {
                offline = true
            } catch { report(error) }
        } while again && !closed && !expired && !Task.isCancelled
    }

    func report(_ error: Error) {
        if closed || error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if case KeepError.signIn = error { expired = true; return }
        if error is URLError { offline = true }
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
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            downloadError = "Couldn’t store this article. Check the available space on your iPhone."
        }
        return data
    }

    func download() {
        downloads?.cancel()
        downloading = false
        downloadError = nil
        guard policy != .opened, !offline, !closed else { return }
        let targets = entries.lazy.compactMap { $0.readable?.id }.prefix(policy == .recent ? 20 : Int.max)
        let missing = targets.filter { !self.articles.contains($0) }
        guard !missing.isEmpty else { return }
        downloading = true
        downloads = Task {
            defer { if !Task.isCancelled { downloading = false } }
            for id in missing {
                do {
                    try Task.checkCancellation()
                    _ = try await body(id)
                    if downloadError != nil { break }
                } catch KeepError.signIn { expired = true; break }
                catch {
                    if !Task.isCancelled { downloadError = "Some articles didn’t download." }
                    break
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
