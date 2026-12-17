import SwiftUI
import UIKit

private enum Shelf: String, CaseIterable {
    case all, reading, videos, x

    // The marks the web library uses for the same tabs.
    var symbol: String? {
        switch self {
        case .all, .x: nil
        case .reading: "book"
        case .videos: "play.square"
        }
    }
}

enum LibrarySheet: Identifiable {
    case add, settings, waiting, rename(Entry)
    var id: String {
        switch self {
        case .add: "add"
        case .settings: "settings"
        case .waiting: "waiting"
        case .rename(let entry): "edit-" + entry.id
        }
    }
}

struct LibraryView: View {
    @Bindable var library: Library
    let signOut: () -> Void
    @State private var path = [String]()
    @State private var shelf = Shelf.all
    @State private var videoFilter = "All videos"
    @State private var query = ""
    @State private var searching = false
    @State private var sheet: LibrarySheet?
    @State private var deleting: Entry?
    // A reader link makes the saved copy public, so every new one asks.
    @State private var confirmingShare: Entry?
    @State private var publishing: String?
    @FocusState private var focused: Bool
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var scheme
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("typeface") private var typeface: Typeface?

    var body: some View {
        NavigationStack(path: $path) {
            content
                .background(colors.page.ignoresSafeArea())
                .foregroundStyle(colors.ink, colors.muted)
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: String.self) { id in
                    if let entry = library.entries.first(where: { $0.id == id }) {
                        if entry.video, let video = entry.bookmark.video {
                            VideoView(library: library, entry: entry, video: video)
                        } else if entry.x != nil {
                            XReaderView(library: library, entry: entry) { menu(entry) }
                        } else {
                            ReaderView(library: library, entry: entry) { menu(entry) }
                                .id(entry.readable?.id)
                        }
                    } else {
                        ContentUnavailableView("No longer saved", systemImage: "bookmark.slash")
                    }
                }
        }
        // The article on screen is the one to finish first, should it still be on its way.
        .onChange(of: path, initial: true) { library.opened = path.last }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let current = library.player.entry, path.last != current.id {
                miniPlayer(current).tint(colors.audio)
            }
        }
        .sheet(item: $sheet) { sheet in
            NavigationStack {
                switch sheet {
                case .settings: SettingsView(library: library, signOut: signOut)
                case .waiting: WaitingView(library: library)
                case .add: EditView(library: library, entry: nil)
                case .rename(let entry): EditView(library: library, entry: entry)
                }
            }
            .preferredColorScheme(scheme)
            .presentationDragIndicator(.visible)
        }
        .alert("Delete this save?", isPresented: .init(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
               presenting: deleting) { entry in
            let saves = entry.saves(in: library.entries)
            if saves.count > 1 {
                ForEach(Array(saves.enumerated()), id: \.element.id) { index, save in
                    let label = save.x?.post_number.map { "Remove save at post \($0) of \(save.x?.count ?? 0)" }
                        ?? "Remove save \(index + 1)"
                    Button(label + (index == 0 ? " (latest)" : ""), role: .destructive) { remove([save]) }
                }
                Button("Delete all \(saves.count) saves", role: .destructive) { remove(saves) }
            } else {
                Button("Delete", role: .destructive) { remove([entry]) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { entry in
            if entry.x != nil {
                Text(entry.saves(in: library.entries).count > 1 ?
                     "This thread has several saved posts. You can keep the others or remove the entire thread." :
                     "“\(entry.title)” and its downloaded copy will be removed.")
            }
            else if entry.video { Text("“\(entry.title)” and its downloads will be removed.") }
            else { Text("“\(entry.title)” and its saved copy, audio, and public link will be removed.") }
        }
        .confirmationDialog("Publish reader copy?", isPresented: .init(
            get: { confirmingShare != nil }, set: { if !$0 { confirmingShare = nil } }
        ), titleVisibility: .visible, presenting: confirmingShare) { entry in
            Button("Publish reader copy") { publish(entry) }
        } message: { _ in
            Text("Anyone with the link can read your saved copy, including subscriber-only text.")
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

    private func remove(_ entries: [Entry]) {
        Task {
            do {
                for entry in entries { try await library.api.remove(entry) }
            } catch { library.report(error) }
            await library.refresh()
            if let last = path.last, !library.entries.contains(where: { $0.id == last }) { path.removeLast() }
        }
    }

    private var content: some View {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = Entry.grouped(library.entries, search: search)
        let xCount = matches.lazy.filter { $0.x != nil }.count
        let videos = matches.lazy.filter(\.video).count
        let shown = shelf == .all ? matches : matches.filter { entry in
            if shelf == .reading { return !entry.video && entry.x == nil }
            if shelf == .x { return entry.x != nil }
            guard entry.video else { return false }
            let point = library.videos.point(entry.id)
            switch videoFilter {
            case "Unwatched": return !point.watched
            case "In progress": return point.position > 0
            case "Watched": return point.watched
            default: return true
            }
        }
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
                }.padding(12)
                    .overlay(RoundedRectangle(cornerRadius: style.radius).stroke(colors.muted))
                    .padding(.horizontal, 20).padding(.vertical, 6)
            }
            HStack(spacing: 13) {
                tab(.all, matches.count)
                tab(.reading, matches.count - videos - xCount)
                tab(.videos, videos)
                tab(.x, xCount)
                Spacer(minLength: 0)
                if shelf == .videos {
                    Menu {
                        Picker("Show", selection: $videoFilter) {
                            ForEach(["All videos", "Unwatched", "In progress", "Watched"], id: \.self) { Text($0) }
                        }
                    } label: {
                        icon(videoFilter == "All videos" ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                    }.accessibilityLabel("Filter videos, " + videoFilter)
                } else if library.refreshing { ProgressView().controlSize(.small) }
            }
            .padding(.horizontal, 20)
            .background(alignment: .bottom) { Divider() }
            if shelf == .videos && videoFilter != "All videos" {
                Button { videoFilter = "All videos" } label: {
                    Label(videoFilter, systemImage: "xmark.circle").font(.caption).frame(minHeight: 36)
                }
            }
            if let error = library.videos.error {
                Button { library.videos.error = nil } label: {
                    Label(error, systemImage: "exclamationmark.circle").font(.footnote).padding(12)
                }
            } else if let problem = library.syncProblem, library.snapshot != nil {
                HStack {
                    Label("\(problem) · \(library.articles.count + library.threads.count) downloaded", systemImage: "exclamationmark.circle")
                    if library.waiting > 0 {
                        Button("\(library.waiting) to send") { sheet = .waiting }.underline()
                    }
                    Spacer()
                    Button("Retry") { Task { await library.refresh(retryDownloads: true) } }.underline()
                }.font(.caption.monospaced()).padding(.horizontal, 20).frame(minHeight: 44)
                    .background(colors.panel)
            } else if let notice = library.notice {
                Text(notice).font(.footnote.monospaced()).frame(maxWidth: .infinity).padding(12)
                    .background(colors.panel)
            } else if library.waiting > 0 {
                // A page held for a decision is marked, since it won't send on its own.
                Button { sheet = .waiting } label: {
                    HStack(spacing: 6) {
                        if library.unsent.contains(where: { $0.held != nil }) {
                            Image(systemName: "exclamationmark.circle")
                        }
                        Text("\(library.waiting) waiting to send")
                    }.font(.footnote.monospaced()).frame(maxWidth: .infinity).padding(12).background(colors.panel)
                }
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
                            if (entry.video && entry.bookmark.video == nil) ||
                                (entry.x != nil && library.capabilities.x_threads != true) { openURL(entry.bookmark.url) }
                            else { path.append(entry.id) }
                        } label: {
                            LibraryRow(entry: entry, library: library)
                                .fontDesign(style.design(typeface))
                                .foregroundStyle(colors.ink, colors.muted)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .contextMenu { menu(entry) }
                        .task { await library.warm(entry) }
                        Menu { menu(entry) } label: {
                            icon("ellipsis").foregroundStyle(.secondary)
                        }.accessibilityLabel("Actions for \(entry.title)")
                    }
                    .listRowBackground(colors.page)
                    .listRowInsets(EdgeInsets(top: rowPadding, leading: 20, bottom: rowPadding, trailing: 10))
                    .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button { deleting = entry } label: { Label("Delete", systemImage: "trash") }.tint(.red)
                        Button { sheet = .rename(entry) } label: { Label("Rename", systemImage: "pencil") }.tint(.gray)
                    }
                }
                .listStyle(.plain).scrollContentBackground(.hidden).scrollDismissesKeyboard(.immediately)
                .refreshable { await library.refresh(retryDownloads: true) }
                .id(shelf)
            }
        }
    }

    private var rowPadding: CGFloat { style == .calm ? 20 : 16 }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.system(size: 19, weight: .regular)).frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private func tab(_ tab: Shelf, _ count: Int) -> some View {
        Button { shelf = tab } label: {
            HStack(spacing: 6) {
                if tab == .x {
                    XMark().frame(width: 17, height: 17)
                } else if let symbol = tab.symbol {
                    Image(systemName: symbol).font(.system(size: 17, weight: tab == shelf ? .semibold : .regular))
                } else {
                    Text(style == .press ? tab.rawValue.uppercased() : tab.rawValue)
                        .fontWeight(tab == shelf ? .semibold : .regular)
                }
                Text("\(count)").foregroundStyle(colors.muted)
            }
            .font(style == .classic ? .footnote.monospaced() : .footnote).lineLimit(1).minimumScaleFactor(0.7)
            .frame(minHeight: 46).foregroundStyle(tab == shelf ? colors.accent : colors.muted)
            .overlay(alignment: .bottom) {
                if tab == shelf { Rectangle().fill(colors.accent).frame(height: style == .calm ? 3 : 2) }
            }
        }.accessibilityLabel("\(tab == .x ? "X posts, threads and articles" : tab.rawValue), \(count)").accessibilityAddTraits(tab == shelf ? .isSelected : [])
    }

    @ViewBuilder private func empty(_ search: String) -> some View {
        if library.snapshot == nil {
            ContentUnavailableView {
                Label("Library unavailable", systemImage: "wifi.exclamationmark")
            } description: { Text(library.syncProblem ?? "Connect to your server to download your library.") }
            actions: { Button("Try again") { Task { await library.refresh(retryDownloads: true) } } }
        } else if shelf == .videos && videoFilter != "All videos" {
            ContentUnavailableView("No matching videos", systemImage: "play.rectangle")
        } else if !search.isEmpty {
            ContentUnavailableView.search(text: search)
        } else if shelf == .x {
            ContentUnavailableView {
                VStack(spacing: 18) {
                    XMark().frame(width: 30, height: 30)
                    Text("No X posts yet").font(.headline)
                }
            } description: {
                Text("Share a post or Article from X. A post in the middle of a thread works too.")
            } actions: {
                Button("Add a link", systemImage: "plus") { sheet = .add }.buttonStyle(.bordered)
            }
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
        if entry.video {
            let watched = library.videos.point(entry.id).watched
            Button(watched ? "Mark unwatched" : "Mark watched", systemImage: watched ? "circle" : "checkmark.circle") {
                library.videos.toggle(entry.id)
            }
        }
        if let link = library.api.readerLink(entry) {
            ShareLink(item: link) { Label("Share reader view", systemImage: "square.and.arrow.up") }
        } else if library.capabilities.public_sharing && entry.readable != nil {
            Button("Publish reader copy", systemImage: "square.and.arrow.up") { confirmingShare = entry }
                .disabled(publishing != nil)
        }
        ShareLink(item: entry.bookmark.url) { Label("Share original", systemImage: "link") }
        if entry.shared {
            Button("Stop sharing", systemImage: "eye.slash") {
                Task {
                    if await library.mutate({ try await library.revoke(entry) }) {
                        library.notice = "Reader link turned off"
                    }
                }
            }
        }
        Divider()
        Button("Rename", systemImage: "pencil") { sheet = .rename(entry) }
        if entry.failed {
            Button("Retry reader", systemImage: "arrow.clockwise") {
                Task { _ = await library.mutate { try await library.api.retry(entry) } }
            }
        }
        if let id = entry.x?.copyID, !library.threads.contains(id) {
            Button("Download", systemImage: "arrow.down.circle") {
                Task {
                    do { _ = try await library.thread(entry) } catch { library.report(error) }
                }
            }
        }
        if let id = entry.readable?.id, !library.articles.contains(id) {
            Button("Download", systemImage: "arrow.down.circle") {
                Task {
                    do { _ = try await library.body(id) } catch { library.report(error) }
                }
            }
        }
        Button(entry.saves(in: library.entries).count > 1 ? "Manage saves" : "Delete",
               systemImage: "trash", role: .destructive) { deleting = entry }
    }

    // Publishes the saved copy, then offers its link in the share sheet.
    private func publish(_ entry: Entry) {
        publishing = entry.id
        Task {
            defer { publishing = nil }
            do {
                let link = try await library.publish(entry)
                await ShareSheet.present(link)
            } catch { library.report(error) }
            await library.refresh()
        }
    }

    private func miniPlayer(_ current: Entry) -> some View {
        let remaining = Duration.seconds(max(0, library.player.duration - library.player.elapsed))
        return HStack {
            Button { path = [current.id] } label: {
                HStack(spacing: 10) {
                    SoundBars(playing: library.player.playing)
                    Text(current.title).foregroundStyle(colors.ink).lineLimit(1)
                }.font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            Text("−\(remaining.formatted(.time(pattern: .minuteSecond)))")
                .font(.caption.monospaced()).foregroundStyle(colors.muted).lineLimit(1)
                .accessibilityLabel("Time remaining")
                .accessibilityValue(remaining.formatted(.units(allowed: [.minutes, .seconds], width: .wide)))
            Button { library.player.toggle() } label: { icon(library.player.playing ? "pause.fill" : "play.fill") }
                .accessibilityLabel(library.player.playing ? "Pause" : "Play")
            Button { library.player.stop() } label: { icon("xmark") }.accessibilityLabel("Close player").tint(colors.muted)
        }.padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 6)
            .background(.regularMaterial).overlay(alignment: .top) {
                // How far the recording has come, along the bar's top edge.
                ProgressView(value: min(library.player.elapsed, library.player.duration), total: max(1, library.player.duration))
                    .scaleEffect(x: 1, y: 0.5, anchor: .top).accessibilityHidden(true)
            }
    }
}

/// The player's mark: bars that rise and fall while there is sound, and rest as a waveform without it.
private struct SoundBars: View {
    let playing: Bool
    @Environment(\.accessibilityReduceMotion) private var still
    @ScaledMetric(relativeTo: .subheadline) private var height = 16.0
    @State private var started: Date?

    // Each bar's height at rest, as a part of the full height, and how fast it swings.
    private static let bars: [(rest: Double, speed: Double)] = [(0.4, 9.4), (0.75, 7.3), (1, 11.2), (0.55, 8.1), (0.3, 10.3)]

    var body: some View {
        let moving = playing && !still
        TimelineView(.animation(minimumInterval: 1 / 60, paused: !moving)) { timeline in
            let time = started.map(timeline.date.timeIntervalSince) ?? 0
            // The swing grows out of the resting shape, so starting never jumps.
            let swing = moving ? min(1, max(0, time / 0.3)) : 0
            HStack(spacing: height / 8) {
                ForEach(Self.bars.indices, id: \.self) { index in
                    let bar = Self.bars[index]
                    let wave = 0.6 + 0.4 * sin(time * bar.speed + Double(index))
                    Capsule().frame(width: height / 8, height: height * (bar.rest + (wave - bar.rest) * swing))
                }
            }
            .frame(height: height)
        }
        .foregroundStyle(.tint)
        .animation(.easeOut(duration: 0.2), value: moving)
        .onChange(of: moving, initial: true) { started = moving ? .now : nil }
        .accessibilityHidden(true)
    }
}

private struct LibraryRow: View {
    let entry: Entry
    let library: Library

    // Work under way is a small spinner, not a word.
    private func working(_ label: String) -> some View {
        ProgressView().controlSize(.mini).accessibilityLabel(label)
    }

    var body: some View {
        if entry.video {
            VideoRow(entry: entry, videos: library.videos)
        } else if let x = entry.x {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                XMark().frame(width: 15, height: 15).foregroundStyle(.secondary)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] }.accessibilityLabel("X")
                VStack(alignment: .leading, spacing: 8) {
                    Text(entry.title).font(.body.weight(.medium)).lineLimit(2).multilineTextAlignment(.leading)
                    HStack(spacing: 6) {
                        if let handle = x.handle { Text("@\(handle)").truncationMode(.tail); Text("·") }
                        Text(x.label).layoutPriority(1)
                        if x.partial { Text("· partial") }
                        if entry.pending { working("Getting posts") }
                        if let id = x.copyID, library.threads.contains(id) {
                            Image(systemName: "arrow.down.circle.fill").accessibilityLabel("Downloaded")
                        }
                        Spacer(minLength: 0)
                        if let date = entry.savedDate { Text(date, format: .dateTime.month(.abbreviated).day()) }
                    }.font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.85)
                }
            }.accessibilityElement(children: .combine)
        } else { articleRow }
    }

    private var articleRow: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(entry.title).font(.body.weight(.medium)).lineLimit(3).multilineTextAlignment(.leading)
            HStack(spacing: 7) {
                Text(entry.domain).lineLimit(1).truncationMode(.middle)
                if let article = entry.readable {
                    if entry.preview {
                        Text("· possible preview").layoutPriority(1)
                    } else {
                        let fraction = library.places[article.id]?.fraction ?? 0
                        let minutes = max(1, Int(ceil(Double(entry.minutes) * (1 - fraction))))
                        Text("·")
                        Text(fraction == 1 ? "read" : fraction > 0 ? "\(minutes) min left" : "\(minutes) min")
                            .layoutPriority(1)
                    }
                    if library.articles.contains(article.id) {
                        // Filled, as a state: the outline arrow is the Download action.
                        Image(systemName: "arrow.down.circle.fill").accessibilityLabel("Downloaded")
                    }
                    if let audio = entry.narration, library.recordings.contains(audio.id) {
                        Image(systemName: "headphones").accessibilityLabel("Audio downloaded")
                    }
                } else if entry.pending { working("Preparing") }
                else if entry.failed { Text("· link only") }
                if !entry.pending, library.fetching.contains(entry.id) { working("Getting the full article") }
                Spacer(minLength: 0)
                if entry.shared { Image(systemName: "globe").accessibilityLabel("Shared") }
                if let date = entry.savedDate {
                    Text(date, format: .dateTime.month(.abbreviated).day())
                }
            }.font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
        }.accessibilityElement(children: .combine)
    }
}

// The system share sheet, for a link that exists only once an action finishes.
enum ShareSheet {
    @MainActor static func present(_ url: URL) async {
        // Wait out a closing menu or alert, which would refuse the sheet.
        for _ in 0..<20 {
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .first { $0.activationState == .foregroundActive }
            guard var top = scene?.keyWindow?.rootViewController else { return }
            while let next = top.presentedViewController { top = next }
            if !top.isBeingDismissed && !top.isBeingPresented && top.transitionCoordinator == nil {
                let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
                if let popover = sheet.popoverPresentationController {
                    popover.sourceView = top.view
                    popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
                    popover.permittedArrowDirections = []
                }
                top.present(sheet, animated: true)
                return
            }
            try? await Task.sleep(for: .milliseconds(50))
        }
    }
}
