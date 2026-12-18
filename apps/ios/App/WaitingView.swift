import SwiftUI

// Pages shared from this iPhone that haven't reached the server. One the app won't send on its
// own says why and waits for a decision.
struct WaitingView: View {
    let library: Library
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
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
                VStack(alignment: .leading, spacing: 8) {
                    Text(name(item)).lineLimit(2)
                    Text("\(item.url.host ?? "") · \(status(item))").font(.footnote.weight(.medium))
                        .foregroundStyle(colors.muted).lineLimit(1)
                    if item.html != nil, item.unseen != true {
                        NavigationLink("Read saved page") { WaitingPage(item: item) }
                    }
                    ShareLink(item: item.url) { Label("Share original", systemImage: "link") }
                        .buttonStyle(.borderless).font(.footnote)
                    if item.held != nil {
                        HStack(spacing: 20) {
                            if item.held == .conflict {
                                Button("Review new copy") { Task { await review(item) } }
                            } else {
                                Button("Retry") { Task { await retry(item) } }
                            }
                            Button("Discard", role: .destructive) { discarding = item }
                        }.buttonStyle(.borderless).font(.footnote).padding(.top, 2)
                    }
                }
            }.card(colors)
            if let problem { Text(problem).foregroundStyle(.red).card(colors) }
        }
        .disabled(busy)
        .readingForm()
        .navigationTitle("Waiting to send").navigationBarTitleDisplayMode(.inline)
        .toolbar { DoneButton { dismiss() } }
        .presentationDetents([.medium, .large])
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
    @State private var paragraphs: [String]?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                Text(item.title ?? item.url.absoluteString).font(.title2.bold())
                if let paragraphs {
                    if paragraphs.isEmpty { Text("No readable text in this page.").foregroundStyle(.secondary) }
                    ForEach(paragraphs.indices, id: \.self) { i in Text(paragraphs[i]) }
                } else { ProgressView() }
            }.textSelection(.enabled).padding(24)
        }
        .navigationTitle("Saved page").navigationBarTitleDisplayMode(.inline)
        .task {
            paragraphs = await Task.detached(priority: .userInitiated) {
                guard let html = item.html, let blocks = try? ArticleText.parse(Data(html.utf8), base: item.url)
                else { return [String]() }
                return blocks.compactMap { $0.text.characters.isEmpty ? nil : String($0.text.characters) }
            }.value
        }
    }
}
