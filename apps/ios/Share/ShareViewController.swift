import SwiftUI
import UIKit
import WebKit

final class ShareViewController: UIViewController {
    private var onScreen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var closed = false

    override func viewDidLoad() {
        super.viewDidLoad()
        preferredContentSize = CGSize(width: 360, height: 168)
        let share = ShareSave()
        share.appeared = { [weak self] in await self?.appeared() }
        share.close = { [weak self] saved in self?.close(saved) }
        share.resize = { [weak self] size in self?.preferredContentSize = size }
        let host = UIHostingController(rootView: SaveView(share: share).modifier(KeepAppearance()))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)

        // The save goes on once the sheet has closed, for as long as iOS allows. What is left when
        // the time runs out waits in the outbox for the app.
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let finished = DispatchSemaphore(value: 0)
        let work = Task { await share.run(items); finished.signal() }
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Saving the shared page") { expired in
            if expired {
                work.cancel()
                finished.signal()
            } else {
                finished.wait()
            }
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        onScreen = true
        waiting.forEach { $0.resume() }
        waiting = []
    }

    // A sheet asked to close while it is still sliding in stays on screen, empty.
    private func appeared() async {
        if !onScreen { await withCheckedContinuation { waiting.append($0) } }
    }

    private func close(_ saved: Bool) {
        guard !closed else { return }
        closed = true
        Task {
            await appeared()
            if saved {
                extensionContext?.completeRequest(returningItems: nil)
            } else {
                extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
            }
        }
    }
}

private struct SaveView: View {
    @Environment(\.pageColors) private var colors
    let share: ShareSave
    // Whose page is open, so a sign-in is never typed into a site that goes unnamed.
    @State private var host = ""
    @State private var explaining = false
    @ScaledMetric(relativeTo: .headline) private var messageHeight: CGFloat = 44

    var body: some View {
        VStack(spacing: 0) {
            if share.stage == .browsing, let capture = share.capture {
                bar
                PageView(web: capture.web).onReceive(capture.web.publisher(for: \.url)) { host = $0?.host ?? "" }
            } else if share.needsPerson {
                card
                    .frame(maxWidth: 440)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                moment
            }
        }
        .background(colors.page.ignoresSafeArea())
        .font(.callout.monospaced())
        .foregroundStyle(colors.ink, colors.muted)
        .accessibilityElement(children: .contain)
        .sensoryFeedback(.impact(weight: .light), trigger: share.placed) { _, placed in placed }
        .onChange(of: share.placed) { _, placed in
            if placed { UIAccessibility.post(notification: .announcement, argument: "Saved") }
        }
        .task(id: share.stage) { settled() }
    }

    // A save that needs nothing more: the mark, and one word once the bookmark is in.
    private var moment: some View {
        VStack(spacing: 10) {
            Mark(placed: share.sliding)
                .animation(.easeOut(duration: ShareSave.slip), value: share.sliding)
            // Only a page saved from the sheet waits on the server, so only it says so.
            let sending = share.stage == .sending
            Text(sending ? "Saving…" : "Saved").font(.headline.monospaced())
                .opacity(share.placed || sending ? 1 : 0)
                .accessibilityHidden(!share.placed && !sending)
                .animation(.easeOut(duration: 0.09), value: share.placed)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Brand()
                Spacer()
                Button { share.close(share.kept) } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }.accessibilityLabel("Close")
            }
            Divider()
            switch share.stage {
            case .failed(let message):
                Text(message).font(.callout.monospaced())
            case .done(.review(let review)):
                CaptureReviewView(review: review, keep: { share.close(true) }) {
                    Task { await share.approve(review) }
                }
            default:
                HStack(spacing: 12) {
                    Image(systemName: "exclamationmark.circle").font(.title3)
                    Text(message).font(.headline.monospaced())
                }
                // A reply can replace the two-line prompt while a finger is reaching for Open page.
                .frame(minHeight: messageHeight)
                VStack(alignment: .leading, spacing: 6) {
                    if let title = share.title { Text(title).lineLimit(2) }
                    Text(share.domain).font(.footnote.monospaced()).foregroundStyle(colors.muted).lineLimit(1)
                }
                if fixable { open }
            }
        }
        .padding(.horizontal, 22).padding(.bottom, 24).padding(.top, 10)
    }

    // Offers the page itself. Why stays behind the info button.
    private var open: some View {
        HStack(spacing: 4) {
            Button("Open page") { share.browse() }.underline().frame(minHeight: 44)
            Button { explaining = true } label: {
                Image(systemName: "info.circle").frame(width: 44, height: 44)
            }
            .foregroundStyle(.secondary).accessibilityLabel("About opening the page")
            .popover(isPresented: $explaining) {
                Text("Sign in or finish the site’s check here, then save the page. The sign-in stays on this iPhone for later shares. The page you save goes to your URL Keep server.")
                    .font(.footnote).foregroundStyle(colors.ink).fixedSize(horizontal: false, vertical: true)
                    .frame(width: 260).padding()
                    .presentationBackground(colors.page)
                    .presentationCompactAdaptation(.popover)
            }
        }
    }

    private var bar: some View {
        HStack(spacing: 4) {
            // The end of a site's name says whose it is, so that is the part kept when it is long.
            Text(host).font(.footnote.monospaced()).lineLimit(1).truncationMode(.head)
            Spacer()
            if share.checking {
                ProgressView().accessibilityLabel("Checking saved copy")
            } else {
                Button("Save page") { Task { await share.keep() } }.underline().frame(minHeight: 44)
            }
            Button { share.close(share.kept) } label: {
                Image(systemName: "xmark").frame(width: 44, height: 44)
            }.accessibilityLabel("Close")
        }
        .padding(.leading, 20).padding(.trailing, 8)
        .background(colors.page)
        .overlay(alignment: .bottom) { Rectangle().fill(colors.ink).frame(height: 1) }
    }

    private var message: String {
        switch share.stage {
        case .attention(let message): message
        case .done(let result): result.message
        default: ""
        }
    }

    // The page can be opened here, to sign in or pass the site's check, and saved again.
    private var fixable: Bool {
        switch share.stage {
        case .attention, .done(.failedPending), .done(.failedPreserved), .done(.captured(_, true)): true
        default: false
        }
    }

    // A result that needs the person is read out, with room for what it offers.
    private func settled() {
        guard case let .done(result) = share.stage, share.needsPerson else { return }
        UIAccessibility.post(notification: .announcement, argument: result.message)
        share.resize(CGSize(width: 360, height: 540))
    }
}

// The globe of the logo, whose bookmark slips into place once a save is kept.
private struct Mark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let placed: Bool

    var body: some View {
        ZStack {
            part("url-keep-globe")
            // From just above, the way a bookmark goes into a book. With Reduce Motion it only appears.
            part("url-keep-bookmark")
                .offset(y: placed || reduceMotion ? 0 : -14)
                .opacity(placed ? 1 : 0)
        }
        .frame(width: 50, height: 50)
        .accessibilityHidden(true)
    }

    private func part(_ name: String) -> some View {
        Image(uiImage: UIImage(named: name + ".png") ?? UIImage())
            .renderingMode(.template).resizable().scaledToFit()
    }
}

private struct PageView: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
