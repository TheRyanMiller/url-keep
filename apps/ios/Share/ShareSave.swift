import SwiftUI
import WebKit

/// One share, from the moment the sheet opens until its page reaches the server.
///
/// The share is written to the outbox first and the sheet closes as soon as it is on screen. The
/// link, the page and its upload follow behind it, for as long as iOS lets the extension run. Each
/// step is kept in the outbox, so whatever iOS cuts short the app finishes when it next opens.
@MainActor @Observable
final class ShareSave {
    enum Stage: Equatable {
        case saving
        // Kept on this iPhone. The sheet closes now.
        case saved
        // The copy already saved is a possible preview, or none was made. The sheet stays open,
        // to open the page and sign in or pass the site's check.
        case attention(String)
        case browsing
        case sending
        case done(SaveResult)
        case failed(String)
    }

    private(set) var stage = Stage.saving
    private(set) var title: String?
    private(set) var domain = ""
    // Loads the page here when a share brings only its address.
    private(set) var capture: PageCapture?
    // The link is saved, so closing the sheet keeps it.
    private(set) var kept = false
    // Motion can begin while the server answers. Only a landing confirms the save.
    private(set) var sliding = false
    private(set) var placed = false
    private(set) var checking = false
    // How long a page may take to arrive here.
    var reading: TimeInterval = 12

    // The save's rhythm once it is kept and the sheet is on screen, the same however fast the server
    // answers: the bookmark slips into the globe, then a moment of stillness before the sheet closes.
    static let slip: TimeInterval = 0.15
    static let still: TimeInterval = 0.22

    // Something the person has to read or do. Otherwise the sheet shows only the mark and one word.
    var needsPerson: Bool {
        switch stage {
        case .saving, .saved, .sending, .browsing: false
        case .attention, .failed, .done(.captured(_, true)): true
        case .done(let result): result.needsAttention
        }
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
    private var linked: Result<KeepClient.Linked, Error>?

    func run(_ items: [NSExtensionItem]) async {
        do {
            guard let session = try SessionStore.read() else { throw KeepError.signIn }
            guard let outbox = Outbox.shared else { throw KeepError.storage }
            let page = try await ShareInput.read(items)
            let client = KeepClient(origin: session.origin, captureBytes: session.instance.limits.capture_bytes)
            let sites = page.html == nil ? await WKWebsiteDataStore.sites(for: session.libraryID) : nil
            await send(page, session: session, outbox: outbox, client: client, sites: sites)
        } catch {
            fail(error)
        }
    }

    func send(_ page: SharedPage, session: Session, outbox: Outbox, client: KeepClient,
              sites: WKWebsiteDataStore?) async {
        (self.session, self.outbox, self.client) = (session, outbox, client)
        (title, domain) = (page.title, page.url.host ?? "")
        guard let item = try? outbox.add(page, for: session, claimed: true) else { return fail(KeepError.storage) }
        (self.item, kept) = (item, true)
        if page.html == nil, let sites {
            // Only the address came. Open it here, as a browser would, to send the page too.
            let capture = PageCapture(sites: sites)
            capture.open(page.url)
            self.capture = capture
        }
        // The link goes at once, so other devices see it, and the page is kept on this iPhone as soon
        // as it has loaded. Neither waits for the other, so what one has done stands if iOS stops the
        // sheet before the other is done.
        let recovery = capture != nil && outbox.recovery(for: session).contains(page.url)
        async let link: Void = link()
        async let read: Void = read()
        await appeared()

        // A known preview or failed extraction is why the reader asked for another share. Let
        // them open the site immediately, even while we get the current bookmark and base.
        if recovery && linked == nil {
            checking = true
            offer("This page may need a sign-in.")
            await link
            checking = false
        }
        // Check before starting the animation and again before confirming the save. Ordinary
        // shares never wait for the network at either point.
        if presentReplyIfNeeded(recovery: recovery) { return }
        await slide()
        if presentReplyIfNeeded(recovery: recovery) { return }
        stage = .saved
        await land()
        if presentReplyIfNeeded(recovery: recovery) { return }
        close(true)
        _ = await (link, read)
        await finish()
    }

    // True when the sheet stays open for a decision. Once Saved has been shown a refusal
    // belongs to finish(), which keeps the local copy for review or retry.
    private func presentReplyIfNeeded(recovery: Bool) -> Bool {
        guard let linked, let item, let outbox else { return false }
        switch linked {
        case .failure(let error):
            guard !placed else { return false }
            if !Outbox.undecided(error) || (error as? KeepError) == .signIn {
                outbox.discard(item)
                kept = false
                signOut(error)
                fail(error)
            } else {
                guard recovery else { return false }
                leave(item)
                if stage == .saving { offer("This page may need a sign-in.") }
            }
        case .success(let answer):
            // Once the person has opened the site, a reply must never replace it mid-sign-in.
            guard capture != nil, answer.attention || needsPerson || stage == .browsing else { return false }
            outbox.discard(item)
            if stage != .browsing {
                let message = item.base == nil ? "Link saved · no readable copy" : "Saved · possible preview"
                offer(answer.attention ? message : "Link saved")
            }
        }
        return true
    }

    private func offer(_ message: String) {
        stage = .attention(message)
        resize(CGSize(width: 360, height: 360))
    }

    private func link() async {
        guard var item, let client, let session else { return }
        do {
            let answer = try await client.link(&item, token: session.token)
            // Kept with the copy the bookmark had now, the only one this page may replace.
            self.item?.bookmark = item.bookmark
            self.item?.base = item.base
            self.item.map { outbox?.update($0) }
            outbox?.recovery(for: session).set(answer.attention, for: item.url)
            linked = .success(answer)
        } catch {
            linked = .failure(error)
        }
    }

    private func read() async {
        guard let capture, let url = item?.url,
              let page = await capture.page(at: url, within: reading),
              stage == .saving || stage == .saved else { return }
        self.item?.html = page.html
        if let title = page.title { self.item?.title = title }
        self.item.map { outbox?.update($0) }
    }

    // Behind the closed sheet, once the link is answered and the page is read or given up on: the
    // upload, against the copy the bookmark had when the link arrived.
    private func finish() async {
        guard var item, let outbox, let client, let session, let linked else { return }
        switch linked {
        case let .success(answer):
            // A video or a file is all there is. A page that never loaded here, the server reads itself.
            if answer.ended != nil || item.html == nil { return outbox.discard(item) }
        case let .failure(error):
            signOut(error)
            // The sheet said Saved, so a refusal waits in the app for the person, with the page if it came.
            if Outbox.undecided(error) { leave(item) } else { outbox.hold(item, .rejected) }
            return
        }
        do {
            let result = try await client.retry(&item, token: session.token)
            remember(result, for: item.url)
            if let left = outbox.settle(item, result) { leave(left) }
        } catch {
            signOut(error)
            if Outbox.undecided(error) { leave(item) } else { outbox.hold(item, .rejected) }
        }
    }

    private func remember(_ result: SaveResult, for url: URL) {
        guard let session else { return }
        if case .captured(_, let preview) = result {
            outbox?.recovery(for: session).set(preview, for: url)
        }
    }

    // The sheet is done with what is left of the save. The app sends it from now on.
    @discardableResult
    private func leave(_ item: QueuedSave) -> QueuedSave {
        var item = item
        item.claimed = nil
        outbox?.update(item)
        return item
    }

    func browse() {
        guard capture != nil else { return }
        stage = .browsing
        resize(CGSize(width: 540, height: 720))
    }

    // Saves the page as it is shown now, in place of what the server has. It replaces any earlier
    // try from this sheet, and goes against the copy the bookmark had when the share arrived.
    func keep() async {
        guard !checking, let previous = item, let outbox, let client, let session, let capture else { return }
        (stage, sliding, placed) = (.sending, false, false)
        guard let shown = await capture.capture() else { return stage = .failed("Couldn’t read this page.") }
        outbox.discard(previous)
        var item = previous
        do {
            if let page = capture.page(shown, at: previous.url) {
                item = try outbox.add(page, for: session, bookmark: previous.bookmark, base: previous.base, claimed: true)
                title = page.title ?? title
            } else {
                // The person moved on to another page. That one is saved as itself, under its own address.
                item = try outbox.add(shown, for: session, claimed: true)
                (title, domain) = (shown.title, shown.url.host ?? "")
                if let ended = try await client.link(&item, token: session.token).ended {
                    outbox.discard(item)
                    return await finished(ended)
                }
                outbox.update(item)
            }
            self.item = item
            let result = try await client.retry(&item, token: session.token)
            self.item = outbox.settle(item, result).map(leave) ?? item
            await finished(result)
        } catch where Outbox.undecided(error) {
            leave(item)
            signOut(error)
            if (error as? KeepError) == .signIn { fail(error) } else { await finished(.waiting) }
        } catch {
            outbox.hold(item, .rejected)
            fail(error)
        }
    }

    // Replaces the saved copy with the page held for review, as the person approved it.
    func approve(_ review: CaptureReview) async {
        guard let item, let outbox, let client, let session else { return }
        (stage, sliding, placed) = (.sending, false, false)
        do {
            await finished(try await outbox.review(item, as: session, client: client, approving: review))
        } catch {
            fail(error)
        }
    }

    private func slide() async {
        sliding = true
        try? await Task.sleep(for: .seconds(Self.slip))
    }

    private func land() async {
        placed = true
        try? await Task.sleep(for: .seconds(Self.still))
    }

    // A page saved in the sheet lands like any other share. Only a result that needs the person keeps it open.
    private func finished(_ result: SaveResult) async {
        if let item { remember(result, for: item.url) }
        stage = .done(result)
        guard !needsPerson else { return }
        await slide()
        await land()
        close(true)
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
