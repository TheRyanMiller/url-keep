import SwiftUI
import WebKit

/// One share, from the moment the sheet opens until its page reaches the server.
///
/// The share is written to the outbox first and the sheet closes as soon as it is on screen, the
/// same way every time: a link saved before, a preview, a subscriber's article. The link, the page
/// and its upload follow behind it, for as long as iOS lets the extension run. Each step is kept in
/// the outbox, so whatever iOS cuts short the app finishes when it next opens. That goes for an
/// article its page keeps back for a reader the site knows, too. Only a link that could not be
/// saved keeps the sheet open, to say so.
@MainActor @Observable
final class ShareSave {
    enum Stage: Equatable {
        case saving
        // Kept on this iPhone. The sheet closes now.
        case saved
        case failed(String)
    }

    private(set) var stage = Stage.saving
    // Loads the page here when a share brings only its address.
    var browser: (WKWebsiteDataStore) -> any BackgroundPage = { PageCapture(sites: $0) }
    private(set) var capture: (any BackgroundPage)?
    // The link is saved, so closing the sheet keeps it.
    private(set) var kept = false
    // Motion can begin while the server answers. Only a landing confirms the save.
    private(set) var sliding = false
    private(set) var placed = false
    // How long a page may take to arrive here.
    var reading: TimeInterval = 12
    // How long after that a subscriber page may take to show the rest of its article.
    var filling: TimeInterval = 10

    // The save's rhythm once it is kept and the sheet is on screen, the same however fast the server
    // answers: the bookmark slips into the globe, then a moment of stillness before the sheet closes.
    static let slip: TimeInterval = 0.15
    static let still: TimeInterval = 0.22

    // The link could not be saved, and the sheet says why. Otherwise it shows only the mark and one word.
    var needsPerson: Bool {
        if case .failed = stage { true } else { false }
    }

    // Set by the sheet: waits until it is on screen, closes it, and changes its size.
    var appeared: () async -> Void = {}
    var close: (Bool) -> Void = { _ in }
    var resize: (CGSize) -> Void = { _ in }

    private var item: QueuedSave?
    private var session: Session?
    private var outbox: Outbox?
    private var client: KeepClient?
    // The server's answer to the link, once it has come.
    private var linked: Result<SaveResult?, Error>?
    // Asked of the app as the share begins: to finish the article, should its page keep the rest
    // back or iOS stop the sheet first. Withdrawn once the page is known to need nothing more.
    private var later: PageUpgrade?
    // The pages this sheet is sending. Its claim on each is renewed while it runs.
    private var claims = [UUID]()
    private var began = Date.now

    func run(_ items: [NSExtensionItem]) async {
        do {
            guard let session = try SessionStore.read() else { throw KeepError.signIn }
            guard let outbox = Outbox.shared else { throw KeepError.storage }
            let page = try await ShareInput.read(items)
            let client = KeepClient(origin: session.origin, captureBytes: session.instance.limits.capture_bytes)
            let sites = page.html == nil && page.url.xAddress == nil ? await WKWebsiteDataStore.sites(for: session.libraryID) : nil
            await send(page, session: session, outbox: outbox, client: client, sites: sites,
                       signIns: SiteSignIns(for: session.libraryID))
        } catch {
            fail(error)
        }
    }

    func send(_ page: SharedPage, session: Session, outbox: Outbox, client: KeepClient,
              sites: WKWebsiteDataStore?, signIns: SiteSignIns? = nil) async {
        (self.session, self.outbox, self.client) = (session, outbox, client)
        guard let item = try? outbox.add(page, for: session, claimed: true, lasting: Outbox.sheetClaim) else {
            return fail(KeepError.storage)
        }
        (self.item, kept) = (item, true)
        claims.append(item.id)
        outbox.timings(for: session).set(ShareTiming(asked: began, host: page.url.host ?? "", page: page.html != nil),
                                         for: page.url)
        // While the sheet runs it says so, every couple of seconds. Once iOS stops it the claims
        // run out, and the app sends what is left without waiting longer.
        let pulse = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Outbox.beat))
                if !Task.isCancelled { beat() }
            }
        }
        defer {
            pulse.cancel()
            mark { $0.ended = !Task.isCancelled }
        }
        if page.html == nil, page.url.xAddress == nil, let sites {
            // Only the address came. Open it here, as a browser would, to send the page too: as
            // the reader the site knows, when they have signed in to it in the app.
            await signIns?.adopt(into: sites)
            let capture = browser(sites)
            capture.open(page.url)
            self.capture = capture
            let later = PageUpgrade(url: page.url, asked: .now, claimed: .now + Outbox.sheetClaim)
            outbox.upgrades(for: session).set(later)
            self.later = later
        }
        // The link goes at once, so other devices see it, and the page is kept on this iPhone as soon
        // as it has loaded. Neither waits for the other, so what one has done stands if iOS stops the
        // sheet before the other is done.
        async let link: Void = link()
        async let read: Void = read()
        await appeared()

        // Checked before the animation and again before the save is confirmed. Ordinary shares
        // never wait for the network at either point.
        if refused() { return }
        await slide()
        if refused() { return }
        stage = .saved
        await land()
        close(true)
        mark { $0.closed = $0.alive }
        _ = await (link, read)
        await finish()
    }

    // True when the server would not take the link, and Saved has not been shown: nothing is kept
    // and the sheet says why. Once Saved has been shown a refusal belongs to finish(), which keeps
    // the page in the app for the person.
    private func refused() -> Bool {
        guard !placed, let item, case let .failure(error) = linked,
              !Outbox.undecided(error) || (error as? KeepError) == .signIn else { return false }
        outbox?.discard(item)
        kept = false
        settle()
        signOut(error)
        fail(error)
        return true
    }

    private func link() async {
        guard var item, let client, let session else { return }
        do {
            let ended = try await client.link(&item, token: session.token)
            // Kept with the copy the bookmark had now, the only one this page may replace.
            self.item?.bookmark = item.bookmark
            self.item?.base = item.base
            self.item.map { outbox?.update($0) }
            // A video or a file has no article to finish.
            if ended != nil { settle() } else { amend { $0.bookmark = item.bookmark } }
            linked = .success(ended)
            mark { $0.linked = $0.alive }
        } catch {
            linked = .failure(error)
        }
    }

    private func read() async {
        guard let capture, let url = item?.url, let page = await capture.page(at: url, within: reading) else { return }
        self.item?.html = page.html
        // Nobody has seen this page. What the server will not take of it is not asked about.
        self.item?.unseen = true
        if let title = page.title { self.item?.title = title }
        self.item.map { outbox?.update($0) }
        mark { $0.read = $0.alive }
    }

    // Behind the closed sheet, once the link is answered and the page is read or given up on: the
    // upload, against the copy the bookmark had when the link arrived.
    private func finish() async {
        guard var item, let outbox, let client, let session, let linked else { return }
        switch linked {
        case let .success(ended):
            // A video or a file is all there is. A page that never loaded here, the server reads
            // itself, and the app opens later as the reader its site knows.
            if ended != nil || item.html == nil {
                release()
                return outbox.discard(item)
            }
        case let .failure(error):
            signOut(error)
            release()
            // The sheet said Saved, so a refusal waits in the app for the person, with the page if it came.
            if Outbox.undecided(error) { leave(item) } else { outbox.hold(item, .rejected) }
            return
        }
        do {
            let result = try await client.retry(&item, token: session.token)
            mark {
                ($0.sent, $0.answer) = ($0.alive, result.word)
                if result.whole { $0.whole = $0.alive }
            }
            if let left = outbox.settle(item, result) { leave(left) }
            await fill(item, after: result)
        } catch {
            signOut(error)
            release()
            if Outbox.undecided(error) { leave(item) } else { outbox.hold(item, .rejected) }
        }
    }

    // A subscriber page can show its opening first and the rest once the site knows its reader.
    // The opening is with the server by now, whatever the server made of it. If the rest arrives
    // while iOS still lets the sheet run, it takes the place of the copy the opening became or
    // matched, and of no other. It is never traded for another preview. What the sheet does not
    // see arrive, the app looks for.
    private func fill(_ sent: QueuedSave, after result: SaveResult) async {
        guard let bookmark = sent.bookmark, let first = capture?.first else { return release() }
        var saved = false, preview = false
        switch result {
        case .captured(_, let cut): (saved, preview) = (true, cut)
        case .unchanged: saved = true
        // The copy this page could replace is gone. The app works from the one there now.
        case .stale: return release()
        // Not taken: the server could make nothing of it, or holds a longer copy. The rest may still come.
        default: break
        }
        // A page that calls none of itself paid, and is not taken for a preview, has no more to give.
        // One that does may be whole already: some name the whole article as the paid part, opening
        // included, so only more text arriving tells. Failing that the app looks once more.
        guard preview || first.paid else { return settle() }
        // What is saved is what this page showed, so that is what a fuller page is told from.
        if saved { amend { ($0.words, $0.part) = (first.words, first.part) } }
        guard let result = await rest(of: sent.url, beyond: first, bookmark: bookmark, base: sent.base,
                                      within: filling) else { return release() }
        if result.whole {
            mark { $0.whole = $0.alive }
            settle()
        } else {
            release()
        }
    }

    // Sends the page each time it comes to show more of the article than was last sent or saved,
    // until a copy is saved whole or the time is up. Each goes in place of `base`, or of the copy
    // the one before it became, and never as a preview in place of a copy. Returns the last answer
    // that left a copy of the page, or nil when none did.
    private func rest(of url: URL, beyond shown: PageCapture.Showing, bookmark: String, base: String?,
                      within seconds: TimeInterval) async -> SaveResult? {
        guard let capture, let outbox, let client, let session else { return nil }
        let limit = Date.now.addingTimeInterval(seconds)
        var (shown, base, saved) = (shown, base, SaveResult?.none)
        while let page = await capture.fuller(at: url, within: limit.timeIntervalSinceNow, than: shown),
              var item = try? outbox.add(page, for: session, bookmark: bookmark, base: base, claimed: true,
                                         lasting: Outbox.sheetClaim, fullOnly: base != nil, unseen: true) {
            claims.append(item.id)
            do {
                let result = try await client.retry(&item, token: session.token)
                outbox.discard(item)
                if result == .unchanged || result.captured {
                    // Whatever comes next goes against the copy this became.
                    (saved, base) = (result, item.base)
                    self.item?.base = item.base
                }
                // Saved whole, or the copy it could replace is gone: the app works from the one there now.
                if result.whole || result == .stale { break }
                // Not taken for the article. More of it may still come.
                shown = capture.taken ?? shown
            } catch where Outbox.undecided(error) {
                leave(item)
                break
            } catch {
                outbox.discard(item)
                break
            }
        }
        return saved
    }

    // Still running: the claims on what this sheet is sending last a little longer.
    private func beat() {
        guard let outbox, let session else { return }
        let until = Date.now + Outbox.sheetClaim
        if item?.claimed != nil { item?.claimed = until }
        for id in claims { outbox.renew(id, until: until) }
        if later?.claimed != nil {
            later?.claimed = until
            later.map { outbox.upgrades(for: session).renew($0.url, until: until) }
        }
        mark { _ in }
    }

    // Each step of the share is noted with the time since it began, and that the sheet was running then.
    private func mark(_ change: (inout ShareTiming) -> Void) {
        guard let session, let url = item?.url else { return }
        outbox?.timings(for: session).note(url) {
            $0.alive = (Date.now.timeIntervalSince(began) * 10).rounded() / 10
            change(&$0)
        }
    }

    private func amend(_ change: (inout PageUpgrade) -> Void) {
        guard var later, let session else { return }
        change(&later)
        self.later = later
        outbox?.upgrades(for: session).update(later)
    }

    // The sheet has done what it can for the article. The app takes it from here.
    private func release() { amend { $0.claimed = nil } }

    // Nothing more is wanted of this page.
    private func settle() {
        guard let later, let session else { return }
        outbox?.upgrades(for: session).remove(later.url)
        self.later = nil
    }

    // The sheet is done with what is left of the save. The app sends it from now on.
    private func leave(_ item: QueuedSave) {
        var item = item
        item.claimed = nil
        outbox?.update(item)
    }

    private func slide() async {
        sliding = true
        try? await Task.sleep(for: .seconds(Self.slip))
    }

    private func land() async {
        placed = true
        try? await Task.sleep(for: .seconds(Self.still))
    }

    private func fail(_ error: Error) {
        stage = .failed((error as? KeepError)?.localizedDescription ?? "Couldn’t save. Check your connection.")
        resize(CGSize(width: 360, height: 280))
    }

    // A session the server no longer accepts is removed, so the next share asks for a sign-in.
    private func signOut(_ error: Error) {
        guard (error as? KeepError) == .signIn, let session,
              (try? SessionStore.read())?.token == session.token else { return }
        try? SessionStore.clear()
    }
}
