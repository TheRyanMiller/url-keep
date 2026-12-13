import SwiftUI

struct ReaderView<Actions: View>: View {
    let library: Library
    let entry: Entry
    @ViewBuilder let actions: () -> Actions
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface = "Serif"
    @ScaledMetric private var scale = 1.0
    @Environment(\.scenePhase) private var phase
    @State private var blocks = [ArticleBlock]()
    @State private var position: Int?
    @State private var atEnd = false
    @State private var loaded = false
    @State private var problem: String?
    @State private var attempt = 0
    @State private var preferences = false

    private var font: Font {
        let design: Font.Design = typeface == "Serif" ? .serif : typeface == "Mono" ? .monospaced : .default
        return .system(size: CGFloat(size) * scale, design: design)
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 19) {
                header.id(-1)
                if let problem {
                    Text(problem).foregroundStyle(.secondary).font(.callout)
                    Button("Try again") { attempt += 1 }.buttonStyle(.bordered)
                } else if entry.readable == nil {
                    unavailable
                } else if !loaded {
                    ProgressView().frame(maxWidth: .infinity)
                } else {
                    ForEach(blocks) { block in
                        render(block).id(block.id)
                    }
                    if entry.preview {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Only a preview was saved.").foregroundStyle(.secondary)
                            Link(destination: entry.bookmark.url) {
                                Label("Continue on \(entry.domain)", systemImage: "arrow.up.right.square")
                            }
                        }.font(.callout)
                    }
                    HStack {
                        Rectangle().frame(height: 1).foregroundStyle(.quaternary)
                        Image(systemName: "bookmark").foregroundStyle(.secondary)
                        Rectangle().frame(height: 1).foregroundStyle(.quaternary)
                    }.frame(maxWidth: .infinity)
                        .id(blocks.count)
                }
            }
            .scrollTargetLayout()
            .onGeometryChange(for: Bool.self) { proxy in
                guard let viewport = proxy.bounds(of: .scrollView) else { return false }
                return viewport.maxY >= proxy.size.height
            } action: { atEnd = $0 }
            .textSelection(.enabled)
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, 22).padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .scrollPosition(id: $position, anchor: .top)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(entry.domain).font(.footnote.monospaced()).lineLimit(1)
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Reading style", systemImage: "textformat.size") { preferences = true }
                Menu { actions() } label: { Image(systemName: "ellipsis") }.accessibilityLabel("Article actions")
            }
        }
        .sheet(isPresented: $preferences) {
            NavigationStack {
                Form { ReaderPreferences() }
                    .navigationTitle("Reading style").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("Done") { preferences = false } }
            }.presentationDetents([.medium])
        }
        .safeAreaInset(edge: .bottom) {
            if library.player.entry?.id == entry.id { PlaybackView(player: library.player) }
        }
        .task(id: attempt) { await read() }
        .onDisappear { savePlace() }
        .onChange(of: phase) { if phase != .active { savePlace() } }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(entry.title).font(.title.bold()).fixedSize(horizontal: false, vertical: true)
            if let article = entry.readable {
                if let author = article.author, !author.isEmpty {
                    Text(author).font(.subheadline.weight(.medium))
                }
                HStack {
                    Text("\(entry.minutes) min read")
                    if entry.preview { Text("· preview") }
                    if let raw = article.published_date, let date = raw.prefix(10).isoDay {
                        Text("·")
                        Text(date, format: .dateTime.month(.abbreviated).day().year())
                    }
                    Spacer()
                    if library.articles.contains(article.id) {
                        Label("Offline", systemImage: "arrow.down.circle")
                    }
                }.font(.caption.monospaced()).foregroundStyle(.secondary)
                if library.capabilities.narration && library.player.entry?.id != entry.id {
                    ListenButton(library: library, entry: entry)
                }
            }
            Rectangle().frame(height: 1).padding(.top, 6)
        }
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 16) {
            if entry.pending {
                HStack { ProgressView(); Text("Preparing the reader…") }
            } else if entry.failed {
                Text("The link is saved, but the server couldn’t prepare a readable copy. Try sharing the loaded page from Safari.")
                Button("Retry reader", systemImage: "arrow.clockwise") {
                    Task { _ = await library.mutate { try await library.api.retry(entry) } }
                }
            } else { Text("This save is a link to the original page.") }
            Link(destination: entry.bookmark.url) { Label("Open original", systemImage: "arrow.up.right.square") }
        }.font(.callout)
    }

    @ViewBuilder private func render(_ block: ArticleBlock) -> some View {
        let text = Text(block.text).lineSpacing(CGFloat(size) * 0.31).fixedSize(horizontal: false, vertical: true)
        switch block.kind {
        case .paragraph: text.font(font)
        case .heading(let level): text.font(level <= 2 ? .title2.bold() : .headline).padding(.top, 8)
        case .caption: text.font(.footnote).foregroundStyle(.secondary)
        case .quote:
            text.font(font.italic()).padding(.leading, 16)
                .overlay(alignment: .leading) { Rectangle().frame(width: 2) }
        case .rule: Divider()
        case .code:
            ScrollView(.horizontal) {
                text.font(.callout.monospaced()).fixedSize().padding(14)
            }.background(Color(uiColor: .secondarySystemBackground))
        case .image(let url, let alt):
            AsyncImage(url: url) { phase in
                if let image = phase.image {
                    image.resizable().scaledToFit().accessibilityLabel(alt)
                } else if !alt.isEmpty {
                    Label(alt, systemImage: "photo").font(.footnote).foregroundStyle(.secondary)
                } else { Color.clear.frame(height: 1) }
            }
        }
    }

    private func read() async {
        guard let article = entry.readable else { return }
        problem = nil
        do {
            let data = try await library.body(article.id)
            let base = entry.bookmark.url
            let parsed = try await Task.detached(priority: .userInitiated) {
                try ArticleText.parse(data, base: base)
            }.value
            try Task.checkCancellation()
            blocks = parsed
            if let place = library.places[article.id], place.block >= 0, place.block < parsed.count {
                position = place.block
            }
            loaded = true
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch {
            if !Task.isCancelled {
                problem = error is URLError ? "This copy isn’t downloaded. Reconnect to load it." : error.localizedDescription
            }
        }
    }

    private func savePlace() {
        guard loaded, let id = entry.readable?.id, !blocks.isEmpty else { return }
        let place = ReadingPlace(block: position ?? -1, count: blocks.count, atEnd: atEnd)
        library.remember(place, articleID: id)
    }
}

private extension Substring {
    var isoDay: Date? {
        try? Date(String(self) + "T12:00:00Z", strategy: .iso8601)
    }
}

private struct ListenButton: View {
    let library: Library
    let entry: Entry
    @State private var confirm = false
    @State private var retry = false
    @State private var message: String?
    @State private var playing = false

    var body: some View {
        VStack(alignment: .leading) {
            if playing {
                HStack {
                    ProgressView()
                    Text(entry.narration == nil ? "Preparing audio…" : "Loading audio…")
                    Spacer()
                    Button("Cancel") { playing = false }
                }
            } else {
                Button(retry ? "Retry narration" : "Listen", systemImage: "headphones") {
                    if entry.narration == nil { confirm = true } else { playing = true }
                }.buttonStyle(.bordered)
            }
            if let message { Text(message).foregroundStyle(.secondary) }
        }
        .font(.footnote.monospaced())
        .confirmationDialog("Generate audio?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Generate and play") { playing = true }
        } message: { Text("Your server will send this article to its narration provider. The recording will be saved on this iPhone.") }
        .task(id: playing) {
            guard playing else { return }
            defer { if !Task.isCancelled { playing = false } }
            message = nil
            do {
                if entry.narration == nil {
                    let result = try await library.api.prepare(entry, retry: retry)
                    retry = result.retryable
                    if result.status == "failed" { message = "Couldn’t generate this recording."; return }
                    if result.status == "pending" { message = "Still preparing. Check back in a few minutes."; return }
                    await library.refresh()
                }
                guard let latest = library.entries.first(where: { $0.id == entry.id }),
                      latest.readable?.id == entry.readable?.id else { throw KeepError.changed }
                try await library.listen(latest)
            } catch KeepError.signIn { library.report(KeepError.signIn) }
            catch { if !Task.isCancelled { message = error.localizedDescription } }
        }
    }
}

private struct PlaybackView: View {
    let player: Narration
    @State private var dragging: Double?

    var body: some View {
        VStack(spacing: 2) {
            HStack {
                Text(time(dragging ?? player.elapsed))
                Slider(value: Binding(get: { dragging ?? player.elapsed }, set: { dragging = $0 }),
                       in: 0...max(1, player.duration)) { editing in
                    if !editing, let dragging { player.seek(dragging); self.dragging = nil }
                }.accessibilityLabel("Playback position")
                Text(time(player.duration))
            }.font(.caption.monospaced())
            HStack {
                Menu {
                    ForEach([Float(0.75), 1, 1.25, 1.5, 1.75, 2], id: \.self) { rate in
                        Button("\(rate.formatted())×") { player.rate = rate }
                    }
                } label: { Text("\(player.rate.formatted())×").font(.footnote.monospaced()) }
                Spacer()
                Button("Back 15 seconds", systemImage: "gobackward.15") { player.seek(player.elapsed - 15) }
                Button(player.playing ? "Pause" : "Play", systemImage: player.playing ? "pause.fill" : "play.fill") { player.toggle() }
                    .frame(width: 56)
                Button("Forward 15 seconds", systemImage: "goforward.15") { player.seek(player.elapsed + 15) }
                Spacer()
                Button("Close player", systemImage: "xmark") { player.stop() }.font(.body)
            }.frame(minHeight: 44).font(.title2).labelStyle(.iconOnly)
        }.padding(.horizontal, 20).padding(.vertical, 6)
            .background(.regularMaterial).overlay(alignment: .top) { Divider() }
    }

    private func time(_ seconds: Double) -> String {
        String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
    }
}
