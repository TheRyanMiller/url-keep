import SwiftUI
import UIKit

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        preferredContentSize = CGSize(width: 360, height: 240)
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let host = UIHostingController(rootView: SaveView(items: items, expand: { [weak self] in
            self?.preferredContentSize.height = 540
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
    let expand: () -> Void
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

    var body: some View {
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
                Text("Review new copy").font(.headline.monospaced())
                Text("\(review.candidate.text.utf16.count) characters · saved \(review.candidate.saved_chars)")
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                ScrollView {
                    Text(verbatim: review.candidate.text).font(.callout)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text("Replacing removes any public link and audio.").font(.footnote)
                HStack {
                    Button("Keep original") { close() }.buttonStyle(.borderedProminent).tint(colors.accent)
                        .foregroundStyle(colors.page)
                    Spacer()
                    Button("Use new copy", role: .destructive) {
                        replacement = review
                        outcome = nil
                        attempt += 1
                    }.foregroundStyle(.red).frame(minHeight: 44)
                }
            } else {
                HStack(spacing: 12) {
                    if let outcome { Image(systemName: outcome.needsAttention ? "exclamationmark.circle" : "checkmark.circle.fill").font(.title3) }
                    else { ProgressView() }
                    Text(outcome?.message ?? "Saving…").font(.headline.monospaced())
                }
                VStack(alignment: .leading, spacing: 6) {
                    if let title { Text(title).lineLimit(2) }
                    Text(domain).font(.footnote.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .frame(maxWidth: 440)
        .padding(.horizontal, 22).padding(.bottom, 24).padding(.top, 10)
        .font(.callout.monospaced())
        .foregroundStyle(colors.ink, colors.muted)
        .background(colors.page)
        .overlay(Rectangle().stroke(colors.ink, lineWidth: 1))
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(colors.panel.ignoresSafeArea())
        .accessibilityElement(children: .contain)
        .task(id: attempt) { await save() }
    }

    private func close() {
        guard !closed else { return }
        closed = true
        finish(outcome != nil)
    }

    private func save() async {
        do {
            guard let session = try SessionStore.read() else { throw KeepError.signIn }
            let page: SharedPage
            if let original {
                guard original.token == session.token else { throw KeepError.signIn }
                page = original.page
            } else {
                page = try await ShareInput.read(items)
                original = (page, session.token)
            }
            domain = page.url.host ?? ""
            title = page.title
            do {
                outcome = try await KeepClient(origin: session.origin, captureBytes: session.instance.limits.capture_bytes).save(page, token: session.token, replacing: replacement)
            } catch KeepError.signIn {
                if try SessionStore.read()?.token == session.token { try SessionStore.clear() }
                throw KeepError.signIn
            } catch where Outbox.later(error) {
                // Keep the page on the phone. The app sends it once the server can be reached.
                guard let outbox = Outbox.shared else { throw error }
                try outbox.add(page, for: session)
                outcome = .waiting
            }
            // The bookmark arrived but the page didn't. The app finishes the save against the
            // copy the bookmark had just now, so a copy that arrives in between is never replaced.
            if case let .unconfirmed(bookmark, base) = outcome, let outbox = Outbox.shared,
               (try? outbox.add(page, for: session, bookmark: bookmark, base: base)) != nil {
                outcome = .waiting
            }
            UIAccessibility.post(notification: .announcement, argument: outcome?.message)
            if outcome?.needsAttention == true { expand(); return }
            try await Task.sleep(for: .milliseconds(1050))
            close()
        } catch {
            guard !Task.isCancelled else { return }
            retryable = error is URLError || (error as? KeepError) == .server
            failure = (error as? KeepError)?.localizedDescription ?? "Couldn’t save. Check your connection."
        }
    }
}
