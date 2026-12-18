import SwiftUI
import WebKit

// Only opened by an explicit request in the reader for this article in full. Browsing stays local:
// the one page ever sent is the article at its own address, by itself once it shows more than the
// saved copy, or when the reader says so.
struct PublisherView: View {
    let library: Library
    let entry: Entry
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @Environment(\.colorScheme) private var scheme
    @State private var capture: PageCapture?
    @State private var address: URL?
    // The site whose page is on screen, and a window that page opened over itself.
    @State private var host: String?
    @State private var window: PageWindow?
    @State private var loading = true
    @State private var saving = false
    @State private var failed = false
    @State private var message: String?
    @State private var signIns: SiteSignIns?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Close") { dismiss() }.disabled(saving)
                Spacer(minLength: 12)
                PageAddress(host: host ?? entry.domain, loading: loading)
                Spacer(minLength: 12)
                Button {
                    message = nil
                    capture?.open(entry.bookmark.url)
                } label: { Image(systemName: "arrow.clockwise").frame(width: 44, height: 44) }
                .disabled(saving).accessibilityLabel("Reload original article")
            }
            .padding(.leading, 18).padding(.trailing, 6)
            Hairline(strong: true)
            if let capture {
                PublisherPage(web: capture.web)
                    .onReceive(capture.web.publisher(for: \.url)) { next in
                        if address != next { address = next; message = nil }
                    }
                    .onReceive(capture.web.publisher(for: \.isLoading)) { loading = $0 }
                    .onReceive(capture.$unreadable) { failed = $0 }
                    .onReceive(capture.$shown) { host = $0?.host }
                    .onReceive(capture.$window) { window = $0 }
                    .onReceive(capture.$trail.debounce(for: .seconds(1), scheduler: RunLoop.main)) {
                        library.outbox?.keep(trail: $0, for: library.api.session)
                    }
                    .allowsHitTesting(!saving)
                    .overlay {
                        if failed {
                            ContentUnavailableView("Couldn’t load the article", systemImage: "globe",
                                description: Text("Check your connection and reload the original article."))
                                .background(colors.page)
                        } else if loading && address == nil { ProgressView() }
                    }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            Hairline(strong: true)
            VStack(spacing: 12) {
                // Nothing to read here while all is well: the article is saved by itself once it shows.
                if let message {
                    Text(message).font(.footnote).foregroundStyle(colors.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let capture, !loading, let address, !PageCapture.readerMatches(entry.bookmark.url, address) {
                    Button("Return to article") { capture.open(entry.bookmark.url) }
                        .frame(minHeight: 44)
                } else {
                    Button { Task { await save() } } label: {
                        Text(saving ? "Saving…" : "Save article").frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.borderedProminent).tint(colors.accent).foregroundStyle(colors.onAccent)
                    .disabled(loading || failed || saving || address == nil)
                }
            }.padding(16)
        }
        .foregroundStyle(colors.ink).background(colors.page.ignoresSafeArea())
        .interactiveDismissDisabled(saving)
        // The publisher's page stays as it is underneath and hears the window's answer.
        .sheet(isPresented: Binding(get: { window != nil }, set: { if !$0 { capture?.closeWindow() } })) {
            if let window {
                OpenedWindow(window: window) { capture?.closeWindow() }.preferredColorScheme(scheme)
                    .id(ObjectIdentifier(window))
            }
        }
        .task {
            guard capture == nil else { return }
            let sites = await WKWebsiteDataStore.librarySites(for: library.api.session.libraryID)
            // A sign-in made here serves the share sheet too. What the visit changes is told from this.
            let signIns = SiteSignIns(for: library.api.session.libraryID)
            await signIns.adopt(into: sites, watching: true)
            guard !Task.isCancelled else { return }
            self.signIns = signIns
            let browser = PageCapture(sites: sites, secureOnly: true, windows: true)
            browser.open(entry.bookmark.url)
            capture = browser
            await follow(browser)
        }
        .onDisappear {
            capture?.closeWindow()
            capture?.web.stopLoading()
            if let capture { library.outbox?.keep(trail: capture.trail, for: library.api.session) }
            // Signed in and closed without saving: the next share is still read as that reader.
            if let capture, let signIns { Task { await signIns.publish(from: capture) } }
            // And shares of this site that showed no more before are looked at again.
            library.visited(entry)
        }
    }

    // Saves the article without being asked, each time its page comes to show more than was saved
    // or last sent, until a copy is whole or the reader is needed.
    private func follow(_ capture: PageCapture) async {
        var shown = PageCapture.Showing(paid: true, words: entry.readable?.word_count ?? 0, part: nil)
        while !Task.isCancelled, let page = await capture.readerFuller(at: entry.bookmark.url, than: shown) {
            while saving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(200)) }
            if await save(page) { return }
            shown = capture.taken ?? shown
        }
    }

    // Sends the article on screen, or the `shown` page when it is sent unasked. True once there is
    // nothing left to wait for. Unasked, a page that is still only the opening is passed over in
    // silence and left to show more.
    @discardableResult
    private func save(_ shown: SharedPage? = nil) async -> Bool {
        guard !saving, let capture else { return false }
        saving = true
        defer { saving = false }
        let asked = shown == nil
        var page = shown
        if page == nil { page = await capture.readerPage(at: entry.bookmark.url) }
        guard let page else {
            message = "Couldn’t read this page. Reload the original article and check that the full text is visible."
            return false
        }
        do {
            await signIns?.publish(from: capture)
            let result = try await library.upgrade(entry, with: page)
            switch result {
            case .captured(_, false):
                dismiss()
            case .waiting:
                message = "Saved on this iPhone. URL Keep will send the page when it reconnects."
            case .stale, .review:
                message = "Your saved copy is unchanged. Open Waiting to send in the library to review this page."
            case .unchanged where !entry.preview:
                if asked { message = result.message }
            case .failedPending, .failedPreserved, .unchanged, .captured(_, true):
                if asked { message = "No full copy yet. Check that the article is visible, then try again." }
                return false
            default: message = result.message
            }
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch { message = error.localizedDescription }
        return true
    }
}

// The site whose page is on screen. An address still on its way is not shown as if it had arrived.
private struct PageAddress: View {
    let host: String
    let loading: Bool

    var body: some View {
        Text(host).font(.footnote.weight(.medium)).lineLimit(1).truncationMode(.head)
            .padding(.horizontal, 22)
            .overlay(alignment: .leading) {
                ProgressView().controlSize(.mini).opacity(loading ? 1 : 0)
                    .animation(.easeOut(duration: 0.18), value: loading)
            }
            .accessibilityLabel(loading ? "\(host), loading" : host)
    }
}

// Another service's page, which the publisher's page opened to sign the reader in. It closes
// itself once it has answered.
private struct OpenedWindow: View {
    let window: PageWindow
    let close: () -> Void
    @Environment(\.pageColors) private var colors
    @State private var host: String?
    @State private var loading = true

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Close", action: close)
                Spacer(minLength: 12)
                PageAddress(host: host ?? "", loading: loading)
                Spacer(minLength: 12)
                // As wide as the button opposite, so the address sits in the middle.
                Text("Close").hidden().accessibilityHidden(true)
            }
            .frame(minHeight: 44).padding(.horizontal, 18)
            Hairline(strong: true)
            PublisherPage(web: window.web)
                .onReceive(window.$shown) { host = $0?.host }
                .onReceive(window.web.publisher(for: \.isLoading)) { loading = $0 }
        }
        .foregroundStyle(colors.ink).background(colors.page.ignoresSafeArea())
    }
}

private struct PublisherPage: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
