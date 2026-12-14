import SwiftUI
import WebKit

// Only opened by an explicit request in the reader. Browsing stays local.
// The user decides when the article is visible and ready to send.
struct PublisherView: View {
    let library: Library
    let entry: Entry
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @State private var capture: PageCapture?
    @State private var address: URL?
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
                Text(address?.host ?? entry.domain).font(.footnote.monospaced())
                    .lineLimit(1).truncationMode(.head)
                Spacer(minLength: 12)
                Button {
                    message = nil
                    capture?.open(entry.bookmark.url)
                } label: { Image(systemName: "arrow.clockwise").frame(width: 44, height: 44) }
                .disabled(saving).accessibilityLabel("Reload original article")
            }
            .padding(.leading, 18).padding(.trailing, 6)
            Divider()
            if let capture {
                PublisherPage(web: capture.web)
                    .onReceive(capture.web.publisher(for: \.url)) { next in
                        if address != next { address = next; message = nil }
                    }
                    .onReceive(capture.web.publisher(for: \.isLoading)) { loading = $0 }
                    .onReceive(capture.$unreadable) { failed = $0 }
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
            Divider()
            VStack(spacing: 12) {
                Text(message ?? "Sign in on the publisher’s page if needed. When the full article appears, save it to your URL Keep server.")
                    .font(.footnote).foregroundStyle(colors.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if let capture, !loading, let address, !PageCapture.readerMatches(entry.bookmark.url, address) {
                    Button("Return to article") { capture.open(entry.bookmark.url) }
                        .frame(minHeight: 44)
                } else {
                    Button { Task { await save() } } label: {
                        Text(saving ? "Saving…" : "Save article").frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.borderedProminent).tint(colors.accent).foregroundStyle(colors.page)
                    .disabled(loading || failed || saving || address == nil)
                }
            }.padding(16)
        }
        .foregroundStyle(colors.ink).background(colors.page.ignoresSafeArea())
        .interactiveDismissDisabled(saving)
        .task {
            guard capture == nil else { return }
            let sites = await WKWebsiteDataStore.librarySites(for: library.api.session.libraryID)
            // A sign-in made here serves the share sheet too. What the visit changes is told from this.
            let signIns = SiteSignIns(for: library.api.session.libraryID)
            await signIns.adopt(into: sites, watching: true)
            guard !Task.isCancelled else { return }
            self.signIns = signIns
            let browser = PageCapture(sites: sites, secureOnly: true)
            browser.open(entry.bookmark.url)
            capture = browser
        }
        .onDisappear {
            capture?.web.stopLoading()
            // Signed in and closed without saving: the next share is still read as that reader.
            if let capture, let signIns { Task { await signIns.publish(from: capture) } }
            // And shares of this site that showed no more before are looked at again.
            library.visited(entry)
        }
    }

    private func save() async {
        guard !saving, let capture else { return }
        saving = true
        defer { saving = false }
        guard let page = await capture.readerPage(at: entry.bookmark.url) else {
            message = "Couldn’t read this page. Reload the original article and check that the full text is visible."
            return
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
                message = result.message
            case .failedPending, .failedPreserved, .unchanged, .captured(_, true):
                message = "No full copy yet. Check that the article is visible, then try again."
            default: message = result.message
            }
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch { message = error.localizedDescription }
    }
}

private struct PublisherPage: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
