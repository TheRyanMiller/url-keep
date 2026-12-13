import SwiftUI

private enum Shelf: String, CaseIterable {
    case all, reading, videos
}

enum LibrarySheet: Identifiable {
    case add, settings, rename(Entry), publish(Entry)
    var id: String {
        switch self {
        case .add: "add"
        case .settings: "settings"
        case .rename(let entry): "edit-" + entry.id
        case .publish(let entry): "share-" + entry.id
        }
    }
}

struct LibraryView: View {
    @Bindable var library: Library
    let signOut: () -> Void
    @State private var path = [String]()
    @State private var shelf = Shelf.all
    @State private var query = ""
    @State private var searching = false
    @State private var sheet: LibrarySheet?
    @State private var deleting: Entry?
    @FocusState private var focused: Bool
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack(path: $path) {
            content
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: String.self) { id in
                    if let entry = library.entries.first(where: { $0.id == id }) {
                        ReaderView(library: library, entry: entry) { menu(entry) }
                            .id(entry.readable?.id)
                    } else {
                        ContentUnavailableView("No longer saved", systemImage: "bookmark.slash")
                    }
                }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let current = library.player.entry, path.last != current.id {
                miniPlayer(current)
            }
        }
        .sheet(item: $sheet) { sheet in
            NavigationStack {
                switch sheet {
                case .settings: SettingsView(library: library, signOut: signOut)
                case .add: EditView(library: library, entry: nil)
                case .rename(let entry): EditView(library: library, entry: entry)
                case .publish(let entry): PublishView(library: library, entry: entry)
                }
            }.presentationDragIndicator(.visible)
        }
        .alert("Delete this save?", isPresented: .init(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
               presenting: deleting) { entry in
            Button("Delete", role: .destructive) {
                Task {
                    if await library.mutate({ try await library.api.remove(entry) }), path.last == entry.id {
                        path.removeLast()
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { entry in
            Text("“\(entry.title)” and its saved copy, audio, and public link will be removed.")
        }
        .alert("URL Keep", isPresented: .init(get: { library.issue != nil && sheet == nil },
                                               set: { if !$0 { library.issue = nil } })) {
            Button("OK") { library.issue = nil }
        } message: { Text(library.issue ?? "") }
        .task(id: library.notice) {
            guard library.notice != nil else { return }
            do { try await Task.sleep(for: .seconds(3)); library.notice = nil } catch {}
        }
    }

    private var content: some View {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = search.isEmpty ? library.entries : library.entries.filter { $0.matches(search) }
        let videos = matches.lazy.filter(\.video).count
        let shown = shelf == .all ? matches : matches.filter { $0.video == (shelf == .videos) }
        return VStack(spacing: 0) {
            HStack(spacing: 0) {
                Brand(width: 128)
                Spacer()
                Button { sheet = .add } label: { icon("plus") }
                    .accessibilityLabel("Add link")
                Button {
                    searching.toggle()
                    if !searching { query = "" }
                    focused = searching
                } label: { icon(searching ? "xmark" : "magnifyingglass") }
                    .accessibilityLabel(searching ? "Close search" : "Search")
                Button { sheet = .settings } label: { icon("gearshape") }
                    .accessibilityLabel("Settings")
            }
            .padding(.leading, 20).padding(.trailing, 10).padding(.vertical, 8)
            if searching {
                HStack {
                    TextField("Title, author, or URL", text: $query)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .font(.callout.monospaced()).focused($focused)
                        .submitLabel(.search)
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }
                            .accessibilityLabel("Clear search")
                    }
                }.padding(12).border(.secondary).padding(.horizontal, 20).padding(.vertical, 6)
            }
            HStack(spacing: 20) {
                tab(.all, matches.count)
                tab(.reading, matches.count - videos)
                tab(.videos, videos)
                Spacer(minLength: 0)
                if library.refreshing { ProgressView().controlSize(.small) }
            }
            .padding(.horizontal, 20)
            .background(alignment: .bottom) { Divider() }
            if let problem = library.syncProblem, library.snapshot != nil {
                HStack {
                    Label("\(problem) · \(library.articles.count) downloaded", systemImage: "exclamationmark.circle")
                    Spacer()
                    Button("Retry") { Task { await library.refresh(retryDownloads: true) } }.underline()
                }.font(.caption.monospaced()).padding(.horizontal, 20).frame(minHeight: 44)
                    .background(Color(uiColor: .secondarySystemBackground))
            } else if let notice = library.notice {
                Text(notice).font(.footnote.monospaced()).frame(maxWidth: .infinity).padding(12)
                    .background(Color(uiColor: .secondarySystemBackground))
            }
            if library.snapshot == nil && library.syncProblem == nil {
                Spacer()
                ProgressView("Loading library…")
                Spacer()
            } else if shown.isEmpty {
                empty(search)
            } else {
                List(shown) { entry in
                    HStack(spacing: 4) {
                        Button {
                            if entry.video { openURL(entry.bookmark.url) }
                            else { path.append(entry.id) }
                        } label: {
                            LibraryRow(entry: entry, library: library)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .contextMenu { menu(entry) }
                        Menu { menu(entry) } label: {
                            icon("ellipsis").foregroundStyle(.secondary)
                        }.accessibilityLabel("Actions for \(entry.title)")
                    }
                    .listRowInsets(EdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 10))
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button { deleting = entry } label: { Label("Delete", systemImage: "trash") }.tint(.red)
                        Button { sheet = .rename(entry) } label: { Label("Rename", systemImage: "pencil") }.tint(.gray)
                    }
                }
                .listStyle(.plain).scrollDismissesKeyboard(.immediately)
                .refreshable { await library.refresh(retryDownloads: true) }
                .id(shelf)
            }
        }
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.system(size: 19, weight: .regular)).frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private func tab(_ tab: Shelf, _ count: Int) -> some View {
        Button { shelf = tab } label: {
            HStack(spacing: 6) {
                Text(tab.rawValue).fontWeight(tab == shelf ? .semibold : .regular)
                Text("\(count)").foregroundStyle(.secondary)
            }
            .font(.footnote.monospaced()).lineLimit(1).minimumScaleFactor(0.7)
            .frame(minHeight: 46).foregroundStyle(tab == shelf ? .primary : .secondary)
            .overlay(alignment: .bottom) { if tab == shelf { Rectangle().frame(height: 2) } }
        }.accessibilityAddTraits(tab == shelf ? .isSelected : [])
    }

    @ViewBuilder private func empty(_ search: String) -> some View {
        if library.snapshot == nil {
            ContentUnavailableView {
                Label("Library unavailable", systemImage: "wifi.exclamationmark")
            } description: { Text(library.syncProblem ?? "Connect to your server to download your library.") }
            actions: { Button("Try again") { Task { await library.refresh(retryDownloads: true) } } }
        } else if !search.isEmpty {
            ContentUnavailableView.search(text: search)
        } else {
            ContentUnavailableView {
                Label(shelf == .videos ? "No videos yet" : "Nothing saved yet",
                      systemImage: shelf == .videos ? "play.rectangle" : "bookmark")
                    .font(.headline.monospaced())
            } description: {
                Text("In Safari, tap Share and choose URL Keep. Or add a link here.")
            } actions: {
                Button("Add a link", systemImage: "plus") { sheet = .add }.buttonStyle(.bordered)
            }
        }
    }

    @ViewBuilder private func menu(_ entry: Entry) -> some View {
        Link(destination: entry.bookmark.url) { Label("Open original", systemImage: "arrow.up.right.square") }
        ShareLink(item: entry.bookmark.url) { Label("Share original", systemImage: "square.and.arrow.up") }
        if library.capabilities.public_sharing && entry.readable != nil {
            Button("Public link…", systemImage: "link") { sheet = .publish(entry) }
        }
        Divider()
        Button("Rename", systemImage: "pencil") { sheet = .rename(entry) }
        if entry.failed {
            Button("Retry reader", systemImage: "arrow.clockwise") {
                Task { _ = await library.mutate { try await library.api.retry(entry) } }
            }
        }
        if let id = entry.readable?.id, !library.articles.contains(id) {
            Button("Download", systemImage: "arrow.down.circle") {
                Task {
                    do { _ = try await library.body(id) } catch { library.report(error) }
                }
            }
        }
        Button("Delete", systemImage: "trash", role: .destructive) { deleting = entry }
    }

    private func miniPlayer(_ current: Entry) -> some View {
        HStack {
            Button { path = [current.id] } label: {
                Label(current.title, systemImage: "waveform").font(.subheadline.weight(.medium))
                    .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            }
            Button { library.player.toggle() } label: { icon(library.player.playing ? "pause.fill" : "play.fill") }
                .accessibilityLabel(library.player.playing ? "Pause" : "Play")
            Button { library.player.stop() } label: { icon("xmark") }.accessibilityLabel("Close player")
        }.padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 6)
            .background(.regularMaterial).overlay(alignment: .top) { Divider() }
    }
}

private struct LibraryRow: View {
    let entry: Entry
    let library: Library

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(entry.title).font(.body.weight(.medium)).lineLimit(3).multilineTextAlignment(.leading)
            HStack(spacing: 7) {
                if entry.video { Image(systemName: "play.rectangle") }
                Text(entry.domain).lineLimit(1).truncationMode(.middle)
                if let article = entry.readable {
                    let fraction = library.places[article.id]?.fraction ?? 0
                    let minutes = max(1, Int(ceil(Double(entry.minutes) * (1 - fraction))))
                    Text("·")
                    Text(fraction == 1 ? "read" : fraction > 0 ? "\(minutes) min left" : "\(minutes) min")
                        .layoutPriority(1)
                    if library.articles.contains(article.id) {
                        Image(systemName: "arrow.down.circle").accessibilityLabel("Downloaded")
                    }
                    if let audio = entry.narration, library.recordings.contains(audio.id) {
                        Image(systemName: "headphones").accessibilityLabel("Audio downloaded")
                    }
                } else if entry.pending { Text("· preparing") }
                else if entry.failed { Text("· link only") }
                Spacer(minLength: 0)
                if let date = entry.savedDate {
                    Text(date, format: .dateTime.month(.abbreviated).day())
                }
            }.font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
        }.accessibilityElement(children: .combine)
    }
}
