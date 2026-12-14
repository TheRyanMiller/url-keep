import SwiftUI
import UIKit
import WebKit

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        preferredContentSize = CGSize(width: 360, height: 240)
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let host = UIHostingController(rootView: SaveView(items: items, expand: { [weak self] size in
            self?.preferredContentSize = size
        }) { [weak self] saved in
            guard let context = self?.extensionContext else { return }
            if saved {
                context.completeRequest(returningItems: nil)
            } else {
                context.cancelRequest(withError: CocoaError(.userCancelled))
            }
        }.modifier(KeepAppearance()))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

private struct SaveView: View {
    @Environment(\.pageColors) private var colors
    let items: [NSExtensionItem]
    let expand: (CGSize) -> Void
    let finish: (Bool) -> Void
    @State private var original: (page: SharedPage, token: String)?
    @State private var replacement: CaptureReview?
    @State private var attempt = 0
    @State private var domain = ""
    @State private var title: String?
    @State private var outcome: SaveResult?
    @State private var failure: String?
    @State private var retryable = false
    @State private var closed = false
    // Loads the page here when a share brings only its address.
    @State private var capture: PageCapture?
    @State private var reading = false
    // The site answered this iPhone with an error instead of the page.
    @State private var refused = false
    // The page is on screen, to sign in or pass the site's check before saving it.
    @State private var browsing = false
    @State private var explaining = false

    var body: some View {
        VStack(spacing: 0) {
            if browsing { bar }
            ZStack {
                // The page loads underneath at full size, so it renders as it would in a browser.
                if let capture {
                    PageView(web: capture.web).allowsHitTesting(browsing).accessibilityHidden(!browsing)
                }
                if !browsing { card }
            }
        }
        .font(.callout.monospaced())
        .foregroundStyle(colors.ink, colors.muted)
        .accessibilityElement(children: .contain)
        .task(id: attempt) { await save() }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Brand()
                Spacer()
                Button { close() } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }.accessibilityLabel("Close")
            }
            Divider()
            if let failure {
                Text(failure).font(.callout.monospaced())
                if retryable {
                    Button("Try again") {
                        self.failure = nil
                        attempt += 1
                    }.underline().frame(minHeight: 44)
                }
            } else if case let .review(review) = outcome {
                CaptureReviewView(review: review, keep: close) {
                    replacement = review
                    outcome = nil
                    attempt += 1
                }
            } else {
                HStack(spacing: 12) {
                    if let outcome {
                        Image(systemName: outcome.needsAttention || refused ? "exclamationmark.circle" : "checkmark.circle.fill")
                            .font(.title3)
                    } else { ProgressView() }
                    Text(message).font(.headline.monospaced())
                }
                VStack(alignment: .leading, spacing: 6) {
                    if let title { Text(title).lineLimit(2) }
                    Text(domain).font(.footnote.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                }
                if fixable { open }
            }
        }
        .frame(maxWidth: 440)
        .padding(.horizontal, 22).padding(.bottom, 24).padding(.top, 10)
        .background(colors.page)
        .overlay(Rectangle().stroke(colors.ink, lineWidth: 1))
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { ZStack { colors.page; colors.panel }.ignoresSafeArea() }
    }

    // Offers the page itself. Why stays behind the info button.
    private var open: some View {
        HStack(spacing: 4) {
            Button("Open page") { browse() }.underline().frame(minHeight: 44)
            Button { explaining = true } label: {
                Image(systemName: "info.circle").frame(width: 44, height: 44)
            }
            .foregroundStyle(.secondary).accessibilityLabel("About opening the page")
            .popover(isPresented: $explaining) {
                Text("Sign in or finish the site’s check here, then save the page. The sign-in stays on this iPhone for later shares.")
                    .font(.footnote).foregroundStyle(colors.ink).fixedSize(horizontal: false, vertical: true)
                    .frame(width: 260).padding()
                    .presentationBackground(colors.page)
                    .presentationCompactAdaptation(.popover)
            }
        }
    }

    private var bar: some View {
        HStack(spacing: 4) {
            Brand(width: 120)
            Spacer()
            Button("Save page") { keep() }.underline().frame(minHeight: 44)
            Button { close() } label: {
                Image(systemName: "xmark").frame(width: 44, height: 44)
            }.accessibilityLabel("Close")
        }
        .padding(.leading, 20).padding(.trailing, 8)
        .background(colors.page)
        .overlay(alignment: .bottom) { Rectangle().fill(colors.ink).frame(height: 1) }
    }

    private var message: String {
        if refused { return "Link saved. The site didn’t show the page." }
        return outcome?.message ?? (reading ? "Reading page…" : "Saving…")
    }

    // The page can be opened here, to sign in or pass the site's check, and saved again.
    private var fixable: Bool {
        switch outcome {
        case .failedPending, .failedPreserved, .captured(_, true): true
        default: refused
        }
    }

    private func close() {
        guard !closed else { return }
        closed = true
        finish(outcome != nil)
    }

    private func browse() {
        guard let url = original?.page.url else { return }
        if capture == nil {
            // Safari brought this page itself, so it has not been opened here yet.
            let capture = PageCapture()
            self.capture = capture
            capture.open(url)
        }
        browsing = true
        expand(CGSize(width: 540, height: 720))
    }

    // Saves the page as it is shown now, in place of what was sent before.
    private func keep() {
        Task {
            guard let shared = original, let shown = await capture?.capture() else {
                (browsing, failure, retryable) = (false, "Couldn’t read this page.", false)
                return
            }
            // Wherever the person went from there, what they see is saved as the page it is.
            original = (shown.at(shared.page.url) ?? shown, shared.token)
            (browsing, replacement, outcome, failure) = (false, nil, nil, nil)
            attempt += 1
        }
    }

    private func save() async {
        (reading, refused) = (false, false)
        do {
            guard let session = try SessionStore.read() else { throw KeepError.signIn }
            let client = KeepClient(origin: session.origin, captureBytes: session.instance.limits.capture_bytes)
            var page: SharedPage
            if let original {
                guard original.token == session.token else { throw KeepError.signIn }
                page = original.page
            } else {
                page = try await ShareInput.read(items)
                if page.html == nil {
                    // Only the address came. Open it here, as a browser would, to send the page too.
                    let capture = PageCapture()
                    self.capture = capture
                    capture.open(page.url)
                }
                original = (page, session.token)
            }
            domain = page.url.host ?? ""
            title = page.title
            do {
                var result = try await client.save(page, token: session.token, replacing: replacement)
                if page.html == nil, result == .queued || result == .preserved, let capture {
                    // The link is saved. Its page follows once it has finished loading here.
                    reading = true
                    if let loaded = await capture.page()?.at(page.url) {
                        page = loaded
                        original = (page, session.token)
                        title = page.title ?? title
                        result = try await client.save(page, token: session.token)
                    } else {
                        refused = result == .queued && capture.refused
                    }
                }
                outcome = result
            } catch KeepError.signIn {
                if try SessionStore.read()?.token == session.token { try SessionStore.clear() }
                throw KeepError.signIn
            } catch where Outbox.later(error) {
                // Keep the page on the phone. The app sends it once the server can be reached.
                guard let outbox = Outbox.shared else { throw error }
                if page.html == nil, let loaded = await capture?.page()?.at(page.url) { page = loaded }
                try outbox.add(page, for: session)
                outcome = .waiting
            }
            // The bookmark arrived but the page didn't. The app finishes the save against the
            // copy the bookmark had just now, so a copy that arrives in between is never replaced.
            if case let .unconfirmed(bookmark, base) = outcome, let outbox = Outbox.shared,
               (try? outbox.add(page, for: session, bookmark: bookmark, base: base)) != nil {
                outcome = .waiting
            }
            UIAccessibility.post(notification: .announcement, argument: message)
            if outcome?.needsAttention == true || fixable {
                expand(CGSize(width: 360, height: 540))
                return
            }
            try await Task.sleep(for: .milliseconds(1050))
            close()
        } catch {
            guard !Task.isCancelled else { return }
            retryable = error is URLError || (error as? KeepError) == .server
            failure = (error as? KeepError)?.localizedDescription ?? "Couldn’t save. Check your connection."
        }
    }
}

private struct PageView: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
