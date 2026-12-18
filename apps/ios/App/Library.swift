import Foundation
import ImageIO
import Observation
import UIKit
import WebKit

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
    private(set) var threads = Set<String>()
    private(set) var xPlaces = [String: String]()
    private var updatedThreads = Set<String>()
    private(set) var recordings = Set<String>()
    private(set) var pendingAudio = Set<String>()
    private var preparingAudio = Set<String>()
    private var audioTasks = [String: Task<URL, Error>]()
    private(set) var photographed = Set<String>()
    private(set) var places = [String: ReadingPlace]()
    var downloading: Bool { downloads != nil }
    private var failedDownloads = Set<String>()
    private var downloadProblem: String?
    var downloadError: String? {
        downloadProblem ?? (failedDownloads.isEmpty ? nil : "Some items didn’t download.")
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
    // Opens a page on no screen, as the reader signed in to its site in the publisher view.
    var browser: (Library) async -> PageCapture = { library in
        PageCapture(sites: await WKWebsiteDataStore.librarySites(for: library.api.session.libraryID),
                    secureOnly: true, unseen: true)
    }
    // How long such a page may take to arrive, and then to show the rest of its article. A pause
    // between one page and the next keeps the app from reading a site faster than a person would.
    var reading: TimeInterval = 20
    var filling: TimeInterval = 12
    var pause: TimeInterval = 3
    // The article on screen in the reader. Its share is finished before any other, on a page of
    // its own when another is already open.
    var opened: String? {
        didSet { if opened != nil, opened != oldValue { finishShares() } }
    }
    // The shares being finished, one after another, and the one the reader is waiting for.
    private(set) var finishing: Task<Void, Never>?
    private(set) var urgent: Task<Void, Never>?
    // The articles whose pages are open right now, so the reader says so of those and no others.
    private(set) var fetching = Set<String>()
    // Those that failed to load wait for the app's next opening.
    private var unloaded = Set<URL>()
    private var waking: Task<Void, Never>?
    private var closed = false
    private var again = false
    private var shareChanges = 0
    private(set) var downloads: Task<Void, Never>?

    var entries: [Entry] { snapshot?.entries ?? [] }
    var capabilities: Instance.Capabilities { snapshot?.capabilities ?? api.session.instance.capabilities }

    init(_ session: Session, client: KeepClient? = nil, root: URL = LibraryFiles.root, outbox: Outbox? = .shared,
         photos: PhotoTransport? = nil, audio: LibraryFiles.AudioTransport? = nil) {
        api = LibraryAPI(session, client: client)
        files = LibraryFiles(id: session.libraryID, root: root, audio: audio)
        videos = VideoLibrary(api: api, root: root)
        self.outbox = outbox
        fetch = photos ?? { try await Library.photoSession.bytes(for: $0) }
        policy = DownloadPolicy(rawValue: UserDefaults.standard.string(forKey: "downloads") ?? "") ?? .recent
    }

    func activate() async {
        unloaded.removeAll()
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
                threads = local.threads
                xPlaces = local.xPlaces
                recordings = local.recordings
                pendingAudio = local.pendingAudio
                places = local.places
                photographed = local.photographed
            } catch {
                syncProblem = "Couldn’t open downloads"
                return
            }
            loaded = true
            Task { await resumeListening() }
        }
        repeat {
            again = false
            await checkOutbox()
            do {
                let before = shareChanges
                // A library kept before recordings carried their length is fetched whole once more.
                let dated = snapshot?.format == nil && snapshot?.entries.contains {
                    $0.narration != nil && $0.narration?.duration_ms == nil
                } == true
                let next = try await api.sync(after: dated ? nil : snapshot)
                guard !closed else { return }
                if let next {
                    guard before == shareChanges else { continue }
                    try await files.install(next)
                    guard !closed else { return }
                    guard before == shareChanges else { continue }
                    // Refresh copies already kept, including ones outside the latest 20.
                    let saved = Set(entries.compactMap { entry in
                        entry.x?.copyID.map { threads.contains($0) || updatedThreads.contains($0) } == true ? entry.id : nil
                    })
                    let versions = Set(next.entries.compactMap { $0.x?.copyID })
                    threads.formIntersection(versions)
                    updatedThreads = Set(next.entries.filter { saved.contains($0.id) }.compactMap { $0.x?.copyID })
                        .subtracting(threads)
                    let xIDs = Set(next.entries.filter { $0.x != nil }.map(\.id))
                    if !xPlaces.keys.allSatisfy(xIDs.contains) {
                        xPlaces = xPlaces.filter { xIDs.contains($0.key) }
                        try? await files.saveXPlaces(xPlaces)
                    }
                    snapshot = next
                    let readable = Set(next.entries.compactMap { $0.readable?.id })
                    let audio = Set(next.entries.compactMap { $0.narration?.id })
                    articles.formIntersection(readable)
                    photographed.formIntersection(readable)
                    failedDownloads.formIntersection(readable.union(versions).union(audio))
                    for (id, task) in audioTasks where !audio.contains(id) {
                        task.cancel()
                        audioTasks[id] = nil
                    }
                    recordings.formIntersection(audio)
                    pendingAudio.formIntersection(readable)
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
                // Once every share has reached the server, and the library shows what it made of them.
                if !again {
                    finishShares()
                    try await checkPendingAudio()
                }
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

    // Shares the sheet could not finish: a page that keeps the rest of its article for a reader
    // its site knows, or one iOS stopped the sheet from reading. Each is opened here on no screen,
    // as the reader signed in to its site in the publisher view, and what it shows beyond the saved
    // copy is sent in that copy's place. The article the reader has open goes first, then the
    // latest saved, one at a time and each once: a page that shows no more waits for a sign-in to
    // its site.
    private func finishShares() {
        guard !closed, !expired, let outbox else { return }
        let upgrades = outbox.upgrades(for: api.session)
        // One the sheet is still reading is looked at as soon as the sheet lets go of it or iOS
        // stops the sheet, not at the next sync.
        waking?.cancel()
        waking = nil
        let claimed = upgrades.all().filter { $0.tried == nil }.compactMap(\.claimed).filter { $0 > .now }
        if let next = claimed.min() {
            waking = Task {
                try? await Task.sleep(for: .seconds(next.timeIntervalSinceNow + 0.5))
                guard !Task.isCancelled else { return }
                waking = nil
                // Let go of: what the sheet left is sent first, and the library shows what came of it.
                let free = upgrades.all().contains { $0.tried == nil && ($0.claimed ?? .distantPast) <= .now }
                if free { await refresh() } else { finishShares() }
            }
        }
        // The reader is waiting for this one, and another page is open or about to be.
        if let wanted = opened, urgent == nil, finishing != nil, !fetching.contains(wanted),
           let upgrade = due(in: upgrades).first(where: { entry(for: $0)?.id == wanted }) {
            // Taken now, so the others' turn does not open it as well.
            fetching.insert(wanted)
            urgent = Task {
                await run(upgrade, in: upgrades)
                urgent = nil
            }
        }
        guard finishing == nil, next(in: upgrades, after: []) != nil else { return }
        finishing = Task {
            var done = Set<URL>()
            var whole = 0
            while !Task.isCancelled, !closed, !expired, var upgrade = next(in: upgrades, after: done) {
                // Never faster than a person would read a site. The reader's own article does not wait.
                if !done.isEmpty, entry(for: upgrade)?.id != opened {
                    try? await Task.sleep(for: .seconds(pause))
                    guard !Task.isCancelled, let now = next(in: upgrades, after: done) else { break }
                    upgrade = now
                }
                done.insert(upgrade.url)
                if await run(upgrade, in: upgrades) { whole += 1 }
            }
            finishing = nil
            // Several at once is the reader's sign-in reaching the articles saved before it.
            if whole > 1, !Task.isCancelled { notice = "\(whole) articles ready to read" }
        }
    }

    // Shares the app may open now: not one the sheet is still reading, nor one whose link the
    // server is still reading, whose copy is the one to compare with. Latest first.
    private func due(in upgrades: PageUpgrades) -> [PageUpgrade] {
        upgrades.all().reversed().filter { upgrade in
            guard upgrade.url.xAddress == nil, upgrade.tried == nil, !unloaded.contains(upgrade.url), (upgrade.claimed ?? .distantPast) <= .now,
                  let entry = entry(for: upgrade) else { return false }
            return !entry.pending && !fetching.contains(entry.id)
        }
    }

    private func next(in upgrades: PageUpgrades, after done: Set<URL>) -> PageUpgrade? {
        let due = due(in: upgrades).filter { !done.contains($0.url) }
        return due.first { entry(for: $0)?.id == opened } ?? due.first
    }

    // True when the article was saved whole. The library shows it at once, not after the others.
    @discardableResult
    private func run(_ upgrade: PageUpgrade, in upgrades: PageUpgrades) async -> Bool {
        guard upgrade.url.xAddress == nil, let entry = entry(for: upgrade), entry.x == nil else { return false }
        fetching.insert(entry.id)
        defer { fetching.remove(entry.id) }
        guard let (copy, whole) = await finish(upgrade, in: upgrades), !Task.isCancelled, !closed else { return false }
        if whole {
            finished.insert(entry.id)
            outbox?.timings(for: api.session).note(upgrade.url) { $0.app = Date.now.timeIntervalSince($0.asked).rounded() }
        }
        // The article on screen arrives complete: its text is laid out before the library shows it.
        if opened == entry.id, layouts[copy] == nil, let data = try? await api.body(copy) {
            let base = entry.bookmark.url
            if let blocks = try? await Task.detached(priority: .userInitiated, operation: {
                try ArticleText.parse(data, base: base)
            }).value { keepLayout(blocks, for: copy) }
        }
        await refresh()
        // This site knows its reader here. Its other articles saved as previews are looked at too.
        if whole { finishOthers(like: entry) }
        return whole
    }

    // The bookmark a share made, or the one for its address when iOS stopped the sheet before it knew.
    private func entry(for upgrade: PageUpgrade) -> Entry? {
        entries.first { $0.id == upgrade.bookmark } ?? entries.first { $0.bookmark.url == upgrade.url }
    }

    private func site(_ url: URL) -> String {
        (url.host?.lowercased() ?? "").split(separator: ".").suffix(2).joined(separator: ".")
    }

    // An article of this site has just been saved whole as its signed-in reader. The latest of
    // its other articles that are previews, or have no copy, are asked for as a share would ask,
    // each once, and a site once each time the app runs.
    private func finishOthers(like entry: Entry) {
        guard let outbox, !closed, swept.insert(site(entry.bookmark.url)).inserted else { return }
        let upgrades = outbox.upgrades(for: api.session)
        let others = entries.lazy.filter { other in
            other.id != entry.id && !other.video && (other.preview || other.failed) && !self.finished.contains(other.id)
                && self.site(other.bookmark.url) == self.site(entry.bookmark.url)
                && upgrades.get(other.bookmark.url) == nil
        }.prefix(Self.others)
        for other in others { upgrades.set(PageUpgrade(url: other.bookmark.url, asked: .now, bookmark: other.id)) }
        if !others.isEmpty { finishShares() }
    }
    static let others = 20
    private var swept = Set<String>()
    // Saved whole here since the app started, whatever a library not yet refreshed still says.
    private var finished = Set<String>()

    // The copy that now holds more of the article than the share left, and whether that is the
    // whole article, or nil when no copy was made. The request is gone once the article is saved
    // whole or has no more to give.
    private func finish(_ upgrade: PageUpgrade, in upgrades: PageUpgrades) async -> (copy: String, whole: Bool)? {
        guard let outbox, let entry = entry(for: upgrade) else { return nil }
        guard !entry.video, entry.readable != nil || entry.failed else {
            upgrades.remove(upgrade.url)
            return nil
        }
        let address = entry.bookmark.url
        let capture = await browser(self)
        defer { capture.web.stopLoading() }
        capture.open(address)
        func shownNoMore() {
            var upgrade = upgrade
            upgrade.tried = .now
            upgrades.update(upgrade)
        }
        guard await capture.page(at: address, within: reading) != nil, let first = capture.first else {
            // Not loaded: tried again when the app is next opened. Refused, or sent elsewhere to
            // sign in: the site wants its reader first.
            if capture.unreadable || Task.isCancelled { unloaded.insert(upgrade.url) } else { shownNoMore() }
            return nil
        }
        // Nothing is kept back from this page, and the saved copy is not taken for a preview.
        guard first.paid || entry.preview || entry.readable == nil else {
            upgrades.remove(upgrade.url)
            return nil
        }
        // What the saved copy holds: as the sheet measured the page it sent, or else its length as
        // the server counts it.
        var shown = upgrade.words.map { PageCapture.Showing(paid: true, words: $0, part: upgrade.part) }
            ?? PageCapture.Showing(paid: true, words: entry.readable?.word_count ?? 0, part: nil)
        var base = entry.readable?.id
        var made: (copy: String, whole: Bool)?
        let limit = Date.now.addingTimeInterval(filling)
        // The page is sent each time it comes to show more than was last sent or saved, until a
        // copy is saved whole or the time is up. Never as a preview in place of a copy.
        while let page = await capture.fuller(at: address, within: limit.timeIntervalSinceNow, than: shown),
              !closed, !Task.isCancelled,
              var item = try? outbox.add(page, for: api.session, bookmark: entry.id, base: base,
                                         claimed: true, fullOnly: base != nil, unseen: true) {
            do {
                let result = try await api.client.retry(&item, token: api.session.token)
                outbox.discard(item)
                if result == .unchanged || result.captured {
                    (made, base) = (item.base.map { ($0, result.whole) }, item.base)
                    // A page of this share that could not be saved before no longer waits for the person.
                    for old in unsent where old.bookmark == entry.id && old.held == .rejected { outbox.discard(old) }
                    await checkOutbox()
                }
                if result.whole {
                    upgrades.remove(upgrade.url)
                    return made
                }
                // The copy changed under this one. The next opening works from the new one.
                if result == .stale {
                    unloaded.insert(upgrade.url)
                    return made
                }
                shown = capture.taken ?? shown
            } catch where Outbox.undecided(error) {
                // The page is read. It goes with the other saves once the server answers again.
                item.claimed = nil
                outbox.update(item)
                upgrades.remove(upgrade.url)
                await checkOutbox()
                if (error as? KeepError) == .signIn { expired = true }
                return made
            } catch {
                outbox.discard(item)
                break
            }
        }
        if !Task.isCancelled, !closed { shownNoMore() }
        return made
    }

    // The reader has been to this article's site in the publisher view, and may have signed in.
    // Shares of that site whose pages showed no more are opened once again.
    func visited(_ entry: Entry) {
        guard let outbox, !closed else { return }
        let upgrades = outbox.upgrades(for: api.session)
        // The article they went there for is opened too, if it is still not whole, whether or not
        // a share left a request for it. So signing in and closing the page is enough.
        if let now = entries.first(where: { $0.id == entry.id }), !now.video, now.preview || now.failed,
           !finished.contains(now.id), upgrades.get(now.bookmark.url) == nil {
            upgrades.set(PageUpgrade(url: now.bookmark.url, asked: .now, bookmark: now.id))
        }
        for var upgrade in upgrades.all() where upgrade.tried != nil && site(upgrade.url) == site(entry.bookmark.url) {
            upgrade.tried = nil
            upgrades.update(upgrade)
            unloaded.remove(upgrade.url)
        }
        finishShares()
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

    // Use the exact bookmark and copy the reader opened. Never create a new link
    // or silently replace a newer version from another device.
    func upgrade(_ entry: Entry, with page: SharedPage) async throws -> SaveResult {
        // Any saved article, not only one taken for a preview: a copy can be cut short without
        // anything here knowing. The server still refuses to trade it for a preview.
        guard !closed, !expired, entry.readable != nil || entry.failed, page.url.scheme == "https",
              entry.bookmark.url == page.url, page.html != nil, let outbox else { throw KeepError.changed }
        var item = try outbox.add(page, for: api.session, bookmark: entry.id, base: entry.readable?.id,
                                  claimed: true, fullOnly: true)
        do {
            let result = try await api.client.retry(&item, token: api.session.token)
            switch result {
            case .failedPreserved, .failedPending: outbox.discard(item)
            default: outbox.settle(item, result)
            }
            // The reader saw the article and saved it, so no share of it is left to finish.
            if result.whole {
                finished.insert(entry.id)
                let upgrades = outbox.upgrades(for: api.session)
                for old in upgrades.all() where old.bookmark == entry.id || old.url == entry.bookmark.url {
                    upgrades.remove(old.url)
                }
            }
            await refresh()
            // And the site knows them here: its other previews are looked at without being asked.
            if case .captured(_, false) = result { finishOthers(like: entry) }
            return result
        } catch where Outbox.undecided(error) {
            item.claimed = nil
            outbox.update(item)
            await checkOutbox()
            if (error as? KeepError) == .signIn { throw error }
            return .waiting
        } catch {
            outbox.discard(item)
            throw error
        }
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
            if downloads == nil, entries.contains(where: { $0.narration?.article_id == id }) {
                download(retry: false)
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            downloadProblem = "Couldn’t store this article. Check the available space on your iPhone."
        }
        return data
    }

    func thread(_ entry: Entry) async throws -> XThread {
        let (copy, stored) = try await files.thread(entry, api: api)
        guard !closed, entries.contains(where: { $0.id == entry.id && $0.x?.copyID == copy.version }) else {
            throw CancellationError()
        }
        if stored {
            threads.insert(copy.version)
            updatedThreads.remove(copy.version)
            failedDownloads.remove(copy.version)
        } else {
            threads.remove(copy.version)
            downloadProblem = "Couldn’t store this X copy. Check the available space on this device."
        }
        return copy
    }

    func rememberX(_ position: String?, in entry: Entry) {
        guard !closed, let key = entry.x?.key else { return }
        var changed = false
        for save in entries where save.x?.key == key && xPlaces[save.id] != position {
            xPlaces[save.id] = position
            changed = true
        }
        if changed { Task { try? await files.saveXPlaces(xPlaces) } }
    }

    private func download(retry: Bool) {
        downloads?.cancel()
        downloads = nil
        if retry {
            failedDownloads.removeAll()
            downloadProblem = nil
        }
        guard syncProblem == nil, downloadProblem == nil, !closed else { return }
        let limit = policy == .opened ? 0 : policy == .recent ? 20 : Int.max
        var unique = Set<String>()
        let missing = entries.filter { entry in
            guard let id = entry.downloadID, unique.insert(id).inserted,
                  unique.count <= limit || updatedThreads.contains(id), !failedDownloads.contains(id) else { return false }
            if entry.x != nil { return !threads.contains(id) }
            return !(articles.contains(id) && photographed.contains(id))
        }
        guard !missing.isEmpty || entries.contains(where: needsRecording) else { return }
        downloads = Task {
            defer { if !Task.isCancelled { downloads = nil } }
            var photos = true
            for entry in missing {
                guard let id = entry.downloadID else { continue }
                do {
                    try Task.checkCancellation()
                    if entry.x != nil {
                        _ = try await thread(entry)
                        if downloadProblem != nil { break }
                        continue
                    }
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
            // Ready audio follows the article, including copies already on the
            // device when a new recording appears. Never generate it here.
            guard downloadProblem == nil else { return }
            for entry in entries where needsRecording(entry) {
                guard !Task.isCancelled, !closed, let audio = entry.narration else { return }
                do { _ = try await recording(entry, prefetch: true) }
                catch KeepError.signIn { expired = true; return }
                catch KeepError.limited { downloadProblem = KeepError.limited.localizedDescription; return }
                catch let error as URLError where error.networkUnavailableReason != nil { return }
                catch {
                    guard !Task.isCancelled, !(error is CancellationError) else { return }
                    failedDownloads.insert(audio.id)
                }
            }
        }
    }

    private func needsRecording(_ entry: Entry) -> Bool {
        guard let audio = entry.narration else { return false }
        return articles.contains(audio.article_id) && !recordings.contains(audio.id) && !failedDownloads.contains(audio.id)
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

    // Row pictures that are decoded, so a row scrolled back into view shows its picture at once,
    // and the addresses that turned out to hold no picture.
    @ObservationIgnored private let pictures = NSCache<NSURL, UIImage>()
    @ObservationIgnored private var picturesMissing = Set<URL>()

    enum Picture { case ready(UIImage), waiting, none }

    func cachedPicture(_ url: URL) -> Picture {
        if let image = pictures.object(forKey: url as NSURL) { return .ready(image) }
        return picturesMissing.contains(url) ? .none : .waiting
    }

    // A list row's picture: from memory, then the phone, then its publisher. It is made small once
    // and kept beside the downloads. Low Data Mode waits; an address without a picture is not asked twice.
    func picture(_ url: URL) async -> Picture {
        if case .waiting = cachedPicture(url) {} else { return cachedPicture(url) }
        var small = await files.picture(url)
        if small == nil {
            var request = URLRequest(url: url, timeoutInterval: 30)
            request.allowsConstrainedNetworkAccess = false
            request.setValue("image/*", forHTTPHeaderField: "Accept")
            do {
                let (bytes, response) = try await fetch(request)
                let data = try await Self.read(bytes, response, limit: Self.photoLimit)
                small = await Task.detached(priority: .utility) { Self.thumbnail(data) }.value
                guard !Task.isCancelled, !closed else { return .waiting }
                guard let small else {
                    picturesMissing.insert(url)
                    return .none
                }
                try? await files.savePicture(small, url: url)
            } catch is URLError {
                // Offline, or asked to wait: the slot stays, and the next showing tries again.
                return .waiting
            } catch {
                guard !Task.isCancelled, !(error is CancellationError) else { return .waiting }
                picturesMissing.insert(url)
                return .none
            }
        }
        guard let small, let image = UIImage(data: small) else {
            picturesMissing.insert(url)
            return .none
        }
        pictures.setObject(image, forKey: url as NSURL)
        return .ready(image)
    }

    // Large enough to fill a row's square on any screen, small enough to keep hundreds.
    nonisolated static func thumbnail(_ data: Data) -> Data? {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                       kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: 400] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        return UIImage(cgImage: image).jpegData(compressionQuality: 0.8)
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

    // Only a confirmed tap can submit text. Remember an accepted job by
    // article version so it can finish after the reader closes or the app quits.
    func prepare(_ entry: Entry, retry: Bool) async throws -> NarrationJob.Item {
        guard !closed, let id = entry.readable?.id else { throw KeepError.changed }
        preparingAudio.insert(id)
        defer { preparingAudio.remove(id) }
        let action: LibraryAPI.NarrationRequest = pendingAudio.contains(id) ? .status : retry ? .retry : .generate
        var job = try await api.narration(entry, action)
        if job.status == "pending", !pendingAudio.contains(id) {
            try await files.markNarrating(id, pending: true)
            pendingAudio.insert(id)
        }
        for _ in 0..<60 {
            if job.status != "pending" { break }
            try await Task.sleep(for: .seconds(3))
            job = try await api.narration(entry, .status)
        }
        if job.status != "pending" { await finishRequest(id) }
        return job
    }

    private func finishRequest(_ id: String) async {
        if pendingAudio.remove(id) != nil { try? await files.markNarrating(id, pending: false) }
    }

    // Sync lists only ready recordings. Checking an outstanding job lets the
    // server publish it to the next manifest without submitting it again.
    private func checkPendingAudio() async throws {
        guard !pendingAudio.isEmpty, capabilities.narration else { return }
        for entry in entries {
            guard let id = entry.readable?.id, pendingAudio.contains(id), !preparingAudio.contains(id) else { continue }
            if entry.narration == nil {
                do {
                    let job = try await api.narration(entry, .status)
                    if job.status == "pending" { continue }
                    if job.status == "ready" { again = true }
                } catch KeepError.signIn { throw KeepError.signIn }
                catch KeepError.changed, KeepError.unavailable { /* No matching job remains. */ }
                catch { return }
            }
            await finishRequest(id)
        }
    }

    // The download queue and Listen share one transfer. Leaving the reader
    // cancels playback intent without discarding a requested offline copy.
    func recording(_ entry: Entry, prefetch: Bool = false) async throws -> URL {
        guard !closed, let audio = entry.narration else { throw KeepError.changed }
        try Task.checkCancellation()
        if let task = audioTasks[audio.id] {
            do { return try await task.value }
            catch let error as URLError where !prefetch && error.networkUnavailableReason != nil {
                // A tap can proceed when Low Data Mode paused automatic downloads.
            }
        }
        let task = Task {
            let file = try await files.audio(audio, bookmark: entry.id, api: api, prefetch: prefetch)
            try Task.checkCancellation()
            guard !closed, entries.contains(where: { $0.narration?.id == audio.id }) else { throw CancellationError() }
            recordings.insert(audio.id)
            failedDownloads.remove(audio.id)
            return file
        }
        audioTasks[audio.id] = task
        defer { if audioTasks[audio.id] == task { audioTasks[audio.id] = nil } }
        return try await task.value
    }

    func listen(_ entry: Entry) async throws {
        guard let audio = entry.narration else { throw KeepError.changed }
        let file = try await recording(entry)
        let time = await files.time(audio.id)
        try Task.checkCancellation()
        guard !closed, recordings.contains(audio.id) else { return }
        try player.start(file, entry: entry, from: time, files: files)
    }

    // The recording in the player when the app last closed waits there again, paused at its place.
    private func resumeListening() async {
        guard !closed, player.entry == nil, let id = Narration.remembered, recordings.contains(id),
              let entry = entries.first(where: { $0.narration?.id == id }) else { return }
        let time = await files.time(id)
        guard time > 0, let file = try? await recording(entry, prefetch: true),
              !closed, player.entry == nil, recordings.contains(id) else { return }
        try? player.start(file, entry: entry, from: time, files: files, paused: true)
    }

    private func stopDownloads() {
        downloads?.cancel()
        downloads = nil
        audioTasks.values.forEach { $0.cancel() }
        audioTasks.removeAll()
        player.stop()
    }

    func clearDownloads() async {
        stopDownloads()
        do {
            try await files.clearDownloads()
            articles.removeAll()
            threads.removeAll()
            updatedThreads.removeAll()
            recordings.removeAll()
            pendingAudio.removeAll()
            photographed.removeAll()
            policy = .opened
        } catch { report(error) }
    }

    func close() async throws {
        closed = true
        videos.close()
        syncTask?.cancel()
        finishing?.cancel()
        urgent?.cancel()
        waking?.cancel()
        outbox?.upgrades(for: api.session).clear()
        outbox?.timings(for: api.session).clear()
        outbox?.keep(trail: nil, for: api.session)
        stopDownloads()
        try await files.close()
    }
}
