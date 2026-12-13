import SwiftUI

// Pages shared from this iPhone that haven't reached the server. One the app won't send on its
// own says why and waits for a decision.
struct WaitingView: View {
    let library: Library
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @State private var reviewing: QueuedSave?
    @State private var discarding: QueuedSave?
    @State private var problem: String?
    @State private var replacing = false

    var body: some View {
        Form {
            if library.unsent.isEmpty { Text("Nothing waiting").foregroundStyle(.secondary) }
            ForEach(library.unsent) { item in
                VStack(alignment: .leading, spacing: 8) {
                    Text(name(item)).lineLimit(2)
                    Text("\(item.url.host ?? "") · \(status(item))").font(.caption.monospaced())
                        .foregroundStyle(.secondary).lineLimit(1)
                    if item.held != nil {
                        HStack(spacing: 20) {
                            if item.held == .conflict { Button("Review new copy") { reviewing = item } }
                            Button("Retry") { Task { await retry(item) } }
                            Button("Discard", role: .destructive) { discarding = item }
                        }.buttonStyle(.borderless).font(.footnote).padding(.top, 2)
                    }
                }
            }.listRowBackground(colors.panel)
            if let problem { Text(problem).foregroundStyle(.red).listRowBackground(colors.panel) }
        }
        .disabled(replacing)
        .readingForm()
        .navigationTitle("Waiting to send").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
        .presentationDetents([.medium, .large])
        .alert("Review new copy", isPresented: .init(get: { reviewing != nil }, set: { if !$0 { reviewing = nil } }),
               presenting: reviewing) { item in
            Button("Keep original") { Task { await discard(item) } }.keyboardShortcut(.defaultAction)
            Button("Use new copy", role: .destructive) { Task { await replace(item) } }
            Button("Cancel", role: .cancel) {}
        } message: { item in
            Text("Another copy of “\(name(item))” is saved. Using the new copy replaces it and removes any public link and audio.")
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
        case nil: "waiting"
        case .conflict: "another copy is saved"
        case .rejected: "couldn’t be saved"
        case .restored: "server was restored"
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

    // An explicit replacement, as when sharing the page again and approving it.
    private func replace(_ item: QueuedSave) async {
        guard let outbox = library.outbox else { return }
        problem = nil
        replacing = true
        defer { replacing = false }
        do {
            let result = try await outbox.replace(item, as: library.api.session, client: library.api.client)
            if result.needsAttention { problem = result.message } else { library.notice = result.message }
            await library.refresh()
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch { problem = error.localizedDescription }
    }
}
