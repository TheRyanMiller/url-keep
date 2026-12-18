import SwiftUI
import UIKit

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
    @Environment(\.accessibilityReduceMotion) private var still
    let share: ShareSave

    var body: some View {
        VStack(spacing: 0) {
            if share.needsPerson {
                card
                    .frame(maxWidth: 440)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                moment
            }
        }
        .background(colors.page.ignoresSafeArea())
        .font(.callout)
        .foregroundStyle(colors.ink, colors.muted)
        .accessibilityElement(children: .contain)
        .sensoryFeedback(.impact(weight: .light), trigger: share.placed) { _, placed in
            placed && KeepAppearance.hapticsEnabled
        }
        .onChange(of: share.placed) { _, placed in
            if placed { UIAccessibility.post(notification: .announcement, argument: "Saved") }
        }
    }

    // Every save: the mark, and one word once the bookmark is in.
    private var moment: some View {
        VStack(spacing: 10) {
            Mark(sliding: share.sliding, placed: share.placed)
                .animation(still ? nil : .easeOut(duration: ShareSave.slip), value: share.sliding)
            Text("Saved").font(.headline)
                .opacity(share.placed ? 1 : 0)
                .accessibilityHidden(!share.placed)
        }
        .animation(still ? nil : .easeOut(duration: 0.09), value: share.placed)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // The link could not be saved.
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
            if case .failed(let message) = share.stage {
                ViewThatFits(in: .vertical) {
                    Text(message).fixedSize(horizontal: false, vertical: true)
                    ScrollView { Text(message) }
                }
                .font(.callout).accessibilityAddTraits(.isStaticText)
            }
        }
        .padding(.horizontal, 22).padding(.bottom, 24).padding(.top, 10)
    }
}

// The globe of the logo, whose bookmark slips into place once a save is kept.
private struct Mark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @Environment(\.pageColors) private var colors
    let sliding: Bool
    let placed: Bool

    private var jade: Color {
        scheme == .dark
            ? Color(red: 89 / 255, green: 214 / 255, blue: 155 / 255)
            : Color(red: 25 / 255, green: 130 / 255, blue: 82 / 255)
    }

    var body: some View {
        ZStack {
            part("url-keep-globe")
            // From just above, the way a bookmark goes into a book. With Reduce Motion it only appears.
            part("url-keep-bookmark")
                .foregroundStyle(placed ? jade : colors.ink)
                .offset(y: sliding || reduceMotion ? 0 : -14)
                .opacity(sliding ? 1 : 0)
        }
        .frame(width: 50, height: 50)
        .accessibilityHidden(true)
    }

    private func part(_ name: String) -> some View {
        Image(uiImage: UIImage(named: name + ".png") ?? UIImage())
            .renderingMode(.template).resizable().scaledToFit()
    }
}
