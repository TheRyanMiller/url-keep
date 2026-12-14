import Foundation
import ImageIO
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
    let videos: VideoLibrary
    private(set) var snapshot: LibrarySnapshot?
    private var loaded = false
    var refreshing: Bool { syncTask != nil }
    private var syncTask: Task<Void, Never>?
    private(set) var syncProblem: String?
    private(set) var expired = false
    private(set) var articles = Set<String>()
    private(set) var recordings = Set<String>()
    private(set) var photographed = Set<String>()
    private(set) var places = [String: ReadingPlace]()
    var downloading: Bool { downloads != nil }
    private var failedDownloads = Set<String>()
    private var downloadProblem: String?
    var downloadError: String? {
        downloadProblem ?? (failedDownloads.isEmpty ? nil : "Some articles didn’t download.")
    }
    var notice: String?
    var issue: String?
    // This account's saves that haven't reached the server, including any held for a decision.
    private(set) var unsent = [QueuedSave]()
    var waiting: Int { unsent.count }
    let outbox: Outbox?
    // A photo's response, then its bytes as they arrive.
    typealias PhotoTransport = (URLRequest) async throws -> (URLSession.AsyncBytes, URLResponse)
    static let photoLimit = 12_000_000
    private let fetch: PhotoTransport
    // Parsed copies of recently read or listed articles, so they open complete.
    @ObservationIgnored private var layouts = [String: [ArticleBlock]]()
    @ObservationIgnored private var layoutOrder = [String]()
    var policy: DownloadPolicy {
        didSet {
            UserDefaults.standard.set(policy.rawValue, forKey: "downloads")
            download(retry: true)
        }
    }
    private var closed = false
    private var again = false
    private var shareChanges = 0
    private(set) var downloads: Task<Void, Never>?

    var entries: [Entry] { snapshot?.entries ?? [] }
    var capabilities: Instance.Capabilities { snapshot?.capabilities ?? api.session.instance.capabilities }

    init(_ session: Session, client: KeepClient? = nil, root: URL = LibraryFiles.root, outbox: Outbox? = .shared,
         photos: PhotoTransport? = nil) {
        api = LibraryAPI(session, client: client)
        files = LibraryFiles(id: session.libraryID, root: root, recovery: outbox?.recovery(for: session))
        videos = VideoLibrary(api: api, root: root)
        self.outbox = outbox
        fetch = photos ?? { try await Library.photoSession.bytes(for: $0) }
        policy = DownloadPolicy(rawValue: UserDefaults.standard.string(forKey: "downloads") ?? "") ?? .recent
    }

    func activate() async {
        await refresh(retryDownloads: true)
        while !Task.isCancelled && !closed && !expired {
            let pending = entries.contains { entry in
                entry.pending || (entry.video && entry.bookmark.site_name == nil &&
                    entry.bookmark.video?.provider != "file" && (entry.savedDate?.timeIntervalSinceNow ?? -60) > -60)
            }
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
                videos.open()
                articles = local.articles
                recordings = local.recordings
                places = local.places
                photographed = local.photographed
            } catch {
                syncProblem = "Couldn’t open downloads"
                return
            }
            loaded = true
        }
        repeat {
            again = false
            await checkOutbox()
            do {
                let before = shareChanges
                let next = try await api.sync(after: snapshot)
                guard !closed else { return }
                if let next {
                    guard before == shareChanges else { continue }
                    try await files.install(next)
                    guard !closed else { return }
                    guard before == shareChanges else { continue }
                    snapshot = next
                    let readable = Set(next.entries.compactMap { $0.readable?.id })
                    let audio = Set(next.entries.compactMap { $0.narration?.id })
                    articles.formIntersection(readable)
                    photographed.formIntersection(readable)
                    failedDownloads.formIntersection(readable)
                    recordings.formIntersection(audio)
                    let previousCount = places.count
                    places = places.filter { readable.contains($0.key) }
                    if places.count != previousCount { try? await files.savePlaces(places) }
                    if let id = player.recordingID, !audio.contains(id) { player.stop() }
                    videos.reconcile(next.entries)
                }
                if entries.contains(where: \.video) { videos.sync() }
                let reconnected = syncProblem != nil
                syncProblem = nil
                if next != nil || !downloading { download(retry: reconnected) }
                // The server has just answered as the one this session signed in to, so unsent
                // saves can go. Another pass shows what arrived.
                if await sendWaiting() { again = true }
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

    func checkOutbox() async {
        guard let outbox else { return }
        let items = await outbox.items(for: api.session)
        if !closed, items != unsent { unsent = items }
    }

    private func sendWaiting() async -> Bool {
        guard let outbox, !closed, unsent.contains(where: { $0.held == nil }) else { return false }
        let sent = await outbox.deliver(as: api.session, client: api.client)
        await checkOutbox()
        return sent > 0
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

    func publish(_ entry: Entry) async throws -> URL {
        guard let link = try await api.share(entry, publish: true) else { throw KeepError.invalidShare }
        try await recordSharing(entry, link: link)
        return link
    }

    func revoke(_ entry: Entry) async throws {
        try await api.revoke(entry)
        try await recordSharing(entry, link: nil)
    }

    // A successful publish or revoke stands even if the next sync fails.
    // Invalidate both the cached revision and any older manifest in flight.
    private func recordSharing(_ entry: Entry, link: URL?) async throws {
        guard !closed else { throw CancellationError() }
        guard var local = snapshot, let index = local.entries.firstIndex(where: { $0.id == entry.id }),
              local.entries[index].article?.id == entry.article?.id else { throw KeepError.changed }
        local.entries[index].bookmark.share_url = link
        local.revision = nil
        snapshot = local
        shareChanges += 1
        if refreshing { again = true }
        do { try await files.saveIndex(local) } catch { syncProblem = "Couldn’t store sharing status" }
        guard !closed else { throw CancellationError() }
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
        let targets = entries.lazy.filter { $0.readable != nil }.prefix(policy == .recent ? 20 : Int.max)
        let missing = Array(targets.filter {
            let id = $0.readable!.id
            return !(self.articles.contains(id) && self.photographed.contains(id)) && !self.failedDownloads.contains(id)
        })
        guard !missing.isEmpty else { return }
        downloads = Task {
            defer { if !Task.isCancelled { downloads = nil } }
            var photos = true
            for entry in missing {
                guard let id = entry.readable?.id else { continue }
                do {
                    try Task.checkCancellation()
                    let data = try await body(id)
                    if downloadProblem != nil { break }
                    guard photos, !photographed.contains(id) else { continue }
                    switch await keepPhotos(id, html: data, base: entry.bookmark.url) {
                    case .done: break
                    case .paused: photos = false
                    case .offline: syncProblem = "Offline"; return
                    }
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

    nonisolated static let photoSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        return URLSession(configuration: config)
    }()

    // A photo in the saved copy, from the phone when it's there. Photos fetched for a downloaded
    // article stay with it. Prefetching waits out Low Data Mode.
    func photo(_ url: URL, article: String, prefetch: Bool = false) async throws -> Data {
        if let data = await files.photo(url, article: article) { return data }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.allowsConstrainedNetworkAccess = !prefetch
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        let (bytes, response) = try await fetch(request)
        let data = try await Self.read(bytes, response, limit: Self.photoLimit)
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else {
            throw KeepError.unavailable
        }
        if articles.contains(article) { try? await files.savePhoto(data, url: url, article: article) }
        return data
    }

    // Takes a photo as it arrives and stops the transfer once it is larger than the phone keeps,
    // so an oversized file is never held in memory whole.
    nonisolated static func read(_ bytes: URLSession.AsyncBytes, _ response: URLResponse, limit: Int) async throws -> Data {
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.expectedContentLength <= Int64(limit) else {
            bytes.task.cancel()
            throw KeepError.unavailable
        }
        var photo = [UInt8]()
        photo.reserveCapacity(max(0, Int(response.expectedContentLength)))
        for try await byte in bytes {
            guard photo.count < limit else {
                bytes.task.cancel()
                throw KeepError.unavailable
            }
            photo.append(byte)
        }
        return Data(photo)
    }

    private enum PhotoPass { case done, paused, offline }

    private func keepPhotos(_ id: String, html: Data, base: URL) async -> PhotoPass {
        guard let blocks = try? await Task.detached(priority: .utility, operation: {
            try ArticleText.parse(html, base: base)
        }).value else { return .done }
        var seen = Set<URL>()
        let urls = blocks.compactMap { block -> URL? in
            guard case .image(let url, _, _) = block.kind, seen.insert(url).inserted else { return nil }
            return url
        }
        // Enough for a photo essay, not for a gallery of originals.
        var bytes = 0
        for url in urls.prefix(40) where bytes < 30_000_000 {
            do { bytes += try await photo(url, article: id, prefetch: true).count }
            catch let error as URLError where error.networkUnavailableReason != nil { return .paused }
            catch let error as URLError where error.code == .notConnectedToInternet { return .offline }
            catch {
                // A photo that's gone or isn't a picture is skipped. The rest still count.
                if Task.isCancelled { return .paused }
            }
        }
        do {
            try await files.finishPhotos(id)
            photographed.insert(id)
        } catch { return .paused }
        return .done
    }

    func layout(_ id: String) -> [ArticleBlock]? { layouts[id] }

    func keepLayout(_ blocks: [ArticleBlock], for id: String) {
        layouts[id] = blocks
        layoutOrder.removeAll { $0 == id }
        layoutOrder.append(id)
        while layoutOrder.count > 12 { layouts[layoutOrder.removeFirst()] = nil }
    }

    // Prepares a downloaded article while its row is on screen.
    func warm(_ entry: Entry) async {
        guard let id = entry.readable?.id, layouts[id] == nil, articles.contains(id),
              let data = await files.article(id) else { return }
        let base = entry.bookmark.url
        guard let blocks = try? await Task.detached(priority: .utility, operation: {
            try ArticleText.parse(data, base: base)
        }).value, !Task.isCancelled, !closed else { return }
        keepLayout(blocks, for: id)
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
            photographed.removeAll()
        } catch { report(error) }
    }

    func close() async throws {
        closed = true
        videos.close()
        syncTask?.cancel()
        downloads?.cancel()
        player.stop()
        try await files.close()
    }
}
