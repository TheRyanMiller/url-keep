import SwiftUI

// Pages shared from this iPhone that haven't reached the server. One the app won't send on its
// own says why and waits for a decision.
struct WaitingView: View {
    let library: Library
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("typeface") private var typeface: Typeface?
    private struct Review: Identifiable {
        let item: QueuedSave
        let capture: CaptureReview
        var id: UUID { item.id }
    }

    @State private var reviewing: Review?
    @State private var discarding: QueuedSave?
    @State private var problem: String?
    @State private var busy = false

    var body: some View {
        Form {
            if library.waiting == 0 { Text("Nothing waiting").foregroundStyle(colors.muted) }
            ForEach(library.edits) { edit in
                Label(edit.title.map { "Rename to “\($0)”" } ?? "Delete “\(edit.original)”",
                      systemImage: edit.title == nil ? "trash" : "pencil")
                    .lineLimit(3)
            }.card(colors)
            ForEach(library.unsent) { item in
                Section {
                    HStack(alignment: .top, spacing: 8) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(name(item)).font(Keep.title(style, typeface)).foregroundStyle(colors.ink)
                                .lineLimit(typeSize.isAccessibilitySize ? nil : 3)
                            Text([item.url.host, status(item)].compactMap { $0 }.joined(separator: " · "))
                                .font(Keep.meta).foregroundStyle(colors.muted)
                        }
                        Spacer(minLength: 0)
                        ShareLink(item: item.url) { BarIcon("square.and.arrow.up") }
                            .buttonStyle(.borderless).tint(colors.ink).accessibilityLabel("Share original")
                            .padding(.trailing, -10)
                    }
                    if item.html != nil, item.unseen != true {
                        NavigationLink { WaitingPage(item: item) } label: {
                            Label("Read saved page", systemImage: "book")
                        }
                    }
                    if item.held != nil {
                        HStack(spacing: 12) {
                            if item.held == .conflict {
                                Button("Review new copy", systemImage: "doc.text.magnifyingglass") { Task { await review(item) } }
                            } else {
                                Button("Retry", systemImage: "arrow.clockwise") { Task { await retry(item) } }
                            }
                            Spacer(minLength: 0)
                            Button(role: .destructive) { discarding = item } label: { BarIcon("trash") }
                                .accessibilityLabel("Discard").padding(.trailing, -10)
                        }.buttonStyle(.borderless).tint(colors.accent)
                    }
                }.card(colors)
            }
            if let problem { Text(problem).foregroundStyle(.red).card(colors) }
        }
        .disabled(busy)
        .readingForm()
        .navigationTitle("Waiting to send").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if busy {
                ToolbarItem(placement: .topBarLeading) { ProgressView().accessibilityLabel("Checking copy") }.flat()
            }
            DoneButton { dismiss() }
        }
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .sheet(item: $reviewing) { pending in
            CaptureReviewView(review: pending.capture) {
                reviewing = nil
                Task { await discard(pending.item) }
            } replace: {
                reviewing = nil
                Task { await review(pending.item, approving: pending.capture) }
            }
            .padding(24).background(colors.page).foregroundStyle(colors.ink, colors.muted)
            .presentationDragIndicator(.visible)
        }
        .confirmationDialog("Discard this page?", isPresented: .init(
            get: { discarding != nil }, set: { if !$0 { discarding = nil } }
        ), titleVisibility: .visible, presenting: discarding) { item in
            Button("Discard", role: .destructive) { Task { await discard(item) } }
        }
    }

    private func name(_ item: QueuedSave) -> String { item.title ?? item.url.absoluteString }

    private func status(_ item: QueuedSave) -> String {
        switch item.held {
        case nil: item.sent == true ? "sent · waiting for library" : "waiting"
        case .conflict: "another copy is saved"
        case .rejected: "couldn’t be saved"
        case .restored: "confirm before sending"
        }
    }

    private func retry(_ item: QueuedSave) async {
        problem = nil
        await library.outbox?.release(item, for: library.api.session)
        await library.refresh()
    }

    private func discard(_ item: QueuedSave) async {
        problem = nil
        library.outbox?.discard(item)
        await library.checkOutbox()
    }

    private func review(_ item: QueuedSave, approving approval: CaptureReview? = nil) async {
        guard !busy, let outbox = library.outbox else { return }
        problem = nil
        busy = true
        defer { busy = false }
        do {
            let result = try await outbox.review(item, as: library.api.session, client: library.api.client,
                                                 approving: approval)
            switch result {
            case .review(let capture):
                reviewing = Review(item: item, capture: capture)
                return
            case .stale: problem = "The saved copy changed. Review it again."
            case .unconfirmed: problem = "Couldn’t confirm replacement. Review it again."
            default:
                if result.needsAttention { problem = result.message } else { library.notice = result.message }
            }
            await library.refresh()
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch { problem = error.localizedDescription }
    }
}

// A captured page can be read before the server has extracted the article. Render text only.
private struct WaitingPage: View {
    let item: QueuedSave
    var typography = ReaderTypography()
    @Environment(\.pageColors) private var colors
    @State private var paragraphs: [ArticleBlock]?
    @State private var sections = [ArticleSection]()
    @State private var position: Int?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: typography.paragraphSpacing) {
                VStack(alignment: .leading, spacing: 10) {
                    if let host = item.url.host { Text(host).font(Keep.meta).foregroundStyle(colors.muted) }
                    ReaderHeadline(title: item.title ?? item.url.absoluteString)
                }.id(-1)
                if let paragraphs {
                    if paragraphs.isEmpty { Text("No readable text on this page.").foregroundStyle(colors.muted) }
                    ForEach(paragraphs) { block in
                        let text = Text(verbatim: String(block.text.characters))
                        if case let .heading(level) = block.kind {
                            text.font(typography.heading(level)).foregroundStyle(colors.ink).accessibilityAddTraits(.isHeader)
                        } else {
                            text.font(typography.font).lineSpacing(typography.lineSpacing).foregroundStyle(colors.readerInk)
                        }
                    }
                } else { ProgressView() }
            }
            .scrollTargetLayout()
            .textSelection(.enabled)
            .frame(maxWidth: 640, alignment: .leading).padding(24)
        }
        .scrollPosition(id: $position, anchor: .top)
        .background(colors.page.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
            ReaderBar {
                ArticleContentsButton(sections: sections, position: $position)
                ReadingStyleButton()
            }
        }
        .task {
            let parsed = await Task.detached(priority: .userInitiated) {
                guard let html = item.html, let blocks = try? ArticleText.parse(Data(html.utf8), base: item.url)
                else { return [ArticleBlock]() }
                return blocks.filter { !$0.text.characters.isEmpty }
            }.value
            paragraphs = parsed
            sections = ArticleSection.contents(parsed)
        }
    }
}
