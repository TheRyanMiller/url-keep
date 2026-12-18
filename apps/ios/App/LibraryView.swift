import SwiftUI
import UIKit

private enum Shelf: String, CaseIterable {
    case all, reading, videos, x, downloaded

    // The marks the web library uses for the same tabs.
    var symbol: String? {
        switch self {
        case .all, .x: nil
        case .reading: "book"
        case .videos: "play.square"
        case .downloaded: "checkmark.icloud"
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
    private struct Search: Equatable {
        let text: String
        let version: Int
    }
    @State private var results: LibraryRows?
    @State private var visibleCount = 120
    @State private var searching = false
    @State private var sheet: LibrarySheet?
    @State private var deleting: Entry?
    @State private var showPendingEdits = false
    // A reader link makes the saved copy public, so every new one asks.
    @State private var confirmingShare: Entry?
    @State private var publishing: String?
    @FocusState private var focused: Bool
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
                            let copy = library.readingCopy(entry)
                            ReaderView(library: library, entry: copy, previous: copy.readable?.id != entry.readable?.id) { menu(entry) }
                                .id(copy.readable?.id)
                        }
                    } else {
                        ContentUnavailableView("No longer saved", systemImage: "bookmark.slash")
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .background(colors.page.ignoresSafeArea())
                            .toolbar(.hidden, for: .navigationBar)
                            .safeAreaInset(edge: .top, spacing: 0) { ReaderBar {} }
                    }
                }
        }
        // The bar over a reader is drawn in ink. What is on the page keeps the accent.
        .tint(colors.ink)
        // The article on screen is the one to finish first, should it still be on its way.
        .onChange(of: path, initial: true) { library.opened = path.last }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let current = library.player.entry, path.last != current.id {
                miniPlayer(current)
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
            else { Text("“\(entry.title)” will be removed here. Its saved copy, audio and public link are removed from the server when this device syncs.") }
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
            do { try await library.edit(entries, title: nil) }
            catch { library.report(error) }
            if let last = path.last, !library.entries.contains(where: { $0.id == last }) { path.removeLast() }
        }
    }

    private var content: some View {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let rows = search.isEmpty ? library.rows : results ?? library.rows
        let matches = rows.items
        let xCount = rows.xCount
        let videos = rows.videos
        let pendingEdits = !library.edits.isEmpty && library.unsent.isEmpty && library.syncProblem == nil
        let animateRemoval = !reduceMotion && library.edits.contains { $0.title == nil }
        // One extra match is enough to know whether scrolling should reveal another page.
        let shown = shelf == .all ? matches : rows.filtered(limit: visibleCount + 1) { entry in
            if shelf == .downloaded { return library.downloaded(entry) }
            if shelf == .reading { return !entry.video && entry.x == nil }
            if shelf == .x { return entry.x != nil }
            guard entry.video else { return false }
            if videoFilter == "All videos" { return true }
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
                Brand(width: 116)
                Spacer(minLength: 0)
                // A pending edit mustn't push the whole list down and back up during deletion.
                if pendingEdits && showPendingEdits {
                    Button { sheet = .waiting } label: { icon("clock.arrow.circlepath") }
                        .accessibilityLabel("\(library.waiting) waiting to send")
                }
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
            .tint(colors.ink)
            .padding(.leading, Keep.margin).padding(.trailing, 9).frame(height: 50)
            if searching {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(colors.faint).accessibilityHidden(true)
                    TextField("Title, author, or URL", text: $query)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .focused($focused).submitLabel(.search)
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }
                            .tint(colors.faint).accessibilityLabel("Clear search")
                    }
                }
                .font(.system(.callout, design: Keep.chrome(style)))
                .padding(.horizontal, 12).frame(minHeight: 40)
                .background(colors.sunken, in: RoundedRectangle(cornerRadius: style.radius))
                .padding(.horizontal, Keep.margin).padding(.vertical, 4)
            }
            HStack(spacing: 6) {
                ViewThatFits(in: .horizontal) {
                    tabs(total: matches.count, videos: videos, x: xCount)
                    tabs(total: matches.count, videos: videos, x: xCount, compact: true)
                    ScrollView(.horizontal) {
                        tabs(total: matches.count, videos: videos, x: xCount, compact: true)
                    }.scrollIndicators(.hidden).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                chip(.downloaded, nil)
            }
            .padding(.horizontal, Keep.margin)
            if shelf == .videos, videoFilter != "All videos" || matches.contains(where: started) { videoChoices }
            if let error = library.videos.error {
                Button { library.videos.error = nil } label: {
                    Label(error, systemImage: "exclamationmark.circle").font(Keep.meta(style)).padding(12)
                }.tint(colors.muted)
            } else if let problem = library.syncProblem, library.snapshot != nil {
                HStack {
                    let count = library.downloadedArticles + library.threads.intersection(library.rows.threadCopies).count
                    Label("\(problem) · \(count) downloaded", systemImage: "exclamationmark.circle")
                    if library.waiting > 0 {
                        Button("\(library.waiting) pending") { sheet = .waiting }.underline()
                    }
                    Spacer()
                    Button("Retry") { Task { await library.refresh(retryDownloads: true) } }.underline()
                }.tint(colors.ink).banner(style, colors)
            } else if let notice = library.notice {
                Text(notice).frame(maxWidth: .infinity).banner(style, colors)
            } else if library.snapshot?.firstPage != nil, library.refreshing {
                Text("Loading older saves…").frame(maxWidth: .infinity).banner(style, colors)
            } else if !library.unsent.isEmpty {
                // A page held for a decision is marked, since it won't send on its own.
                Button { sheet = .waiting } label: {
                    HStack(spacing: 6) {
                        if library.unsent.contains(where: { $0.held != nil }) {
                            Image(systemName: "exclamationmark.circle")
                        }
                        Text("\(library.waiting) waiting to send")
                    }.frame(maxWidth: .infinity).banner(style, colors)
                }.buttonStyle(.plain)
            }
            if library.snapshot == nil && library.entries.isEmpty && library.syncProblem == nil {
                Spacer()
                ProgressView("Loading library…")
                Spacer()
            } else if shown.isEmpty {
                empty(search)
            } else {
                let end = visibleCount < shown.count ? shown[visibleCount - 1].id : nil
                List(Line.grouped(Array(shown.prefix(visibleCount)))) { line in
                    switch line {
                    case .group(let title, let first, _):
                        Text(title).groupLabel(style, colors)
                            .accessibilityAddTraits(.isHeader)
                            .listRowBackground(colors.page).listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: first ? 12 : 22, leading: Keep.margin, bottom: 4, trailing: Keep.margin))
                    case .entry(let entry, let last):
                        Button {
                            if (entry.video && entry.bookmark.video == nil) ||
                                (entry.x != nil && library.capabilities.x_threads != true) { openURL(entry.bookmark.url) }
                            else { path.append(entry.id) }
                        } label: {
                            LibraryRow(entry: entry, library: library, divider: !last)
                        }
                        .buttonStyle(.plain)
                        .contextMenu { menu(entry) }
                        .onAppear { if entry.id == end { visibleCount += 120 } }
                        .listRowBackground(colors.page).listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 0, leading: Keep.margin, bottom: 0, trailing: 0))
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button { deleting = entry } label: { Label("Delete", systemImage: "trash") }.tint(.red)
                            Button { sheet = .rename(entry) } label: { Label("Rename", systemImage: "pencil") }.tint(.gray)
                        }
                    }
                }
                .listStyle(.plain).scrollContentBackground(.hidden).scrollDismissesKeyboard(.immediately)
                // Use the full count. A deletion can pull a replacement row into a full page.
                .animation(animateRemoval ? .smooth(duration: 0.25) : nil, value: matches.count)
                .environment(\.defaultMinListRowHeight, 1)
                .refreshable { await library.refresh(retryDownloads: true) }
                .id(shelf)
            }
        }
        .onChange(of: shelf) { visibleCount = 120 }
        .onChange(of: videoFilter) { visibleCount = 120 }
        .onChange(of: search) { visibleCount = 120 }
        .task(id: pendingEdits) {
            showPendingEdits = false
            guard pendingEdits else { return }
            // Avoid flashing an icon for edits that sync immediately.
            do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
            showPendingEdits = true
        }
        .task(id: Search(text: search, version: library.listVersion)) {
            guard !search.isEmpty else {
                if results != nil { results = nil }
                return
            }
            let entries = library.entries
            let work = Task.detached(priority: .userInitiated) { LibraryRows(entries, search: search) }
            let next = await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
            guard !Task.isCancelled else { return }
            results = next
        }
    }

    private func icon(_ name: String) -> some View { BarIcon(name) }

    // A video that has been opened: only then is there anything to tell watched from unwatched.
    private func started(_ entry: Entry) -> Bool {
        guard entry.video else { return false }
        let point = library.videos.point(entry.id)
        return point.watched || point.position > 0
    }

    // Which videos to show, on a line of their own so the tabs above never move.
    private var videoChoices: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 2) {
                ForEach(["All videos", "Unwatched", "In progress", "Watched"], id: \.self) { name in
                    let chosen = name == videoFilter
                    Button { videoFilter = name } label: {
                        Text(name == "All videos" ? "All" : name)
                            .font(Keep.meta(style)).fontWeight(chosen ? .semibold : .medium).lineLimit(1)
                            .padding(.horizontal, 13).frame(minHeight: 28)
                            .foregroundStyle(chosen ? colors.ink : colors.muted)
                            .background(chosen ? colors.sunken : .clear, in: RoundedRectangle(cornerRadius: style.radius))
                            .frame(minHeight: 40).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(name).accessibilityAddTraits(chosen ? .isSelected : [])
                }
            }
            // The chosen one's fill lines up with the tabs' own.
            .padding(.horizontal, Keep.margin)
        }.scrollIndicators(.hidden)
    }

    private func tabs(total: Int, videos: Int, x: Int, compact: Bool = false) -> some View {
        HStack(spacing: compact ? 1 : 6) {
            chip(.all, total, compact: compact)
            chip(.reading, total - videos - x, compact: compact)
            chip(.videos, videos, compact: compact)
            chip(.x, x, compact: compact)
        }.fixedSize()
    }

    // A filter is chosen by turning it over: ink behind, the page's colour on top.
    private func chip(_ tab: Shelf, _ count: Int?, compact: Bool = false) -> some View {
        let chosen = tab == shelf
        return Button { shelf = tab } label: {
            HStack(spacing: compact ? 4 : 7) {
                if tab == .x {
                    XMark().frame(width: 13, height: 13)
                } else if let symbol = tab.symbol {
                    Image(systemName: symbol).font(.system(size: 15, weight: .medium))
                } else {
                    Text("All")
                }
                if let count {
                    Text("\(count)").fontWeight(.regular).monospacedDigit()
                        .foregroundStyle(chosen ? colors.page : colors.faint)
                }
            }
            .font(Keep.control(style, weight: chosen ? .semibold : .medium)).lineLimit(1)
            .padding(.horizontal, compact ? 7 : 13).frame(minWidth: 44, minHeight: 32)
            .foregroundStyle(chosen ? colors.page : colors.muted)
            .background(chosen ? colors.ink : .clear, in: RoundedRectangle(cornerRadius: style.radius * 1.4))
            .frame(minHeight: 46).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel((tab == .x ? "X posts, threads and articles" : tab.rawValue) + (count.map { ", \($0)" } ?? ""))
        .accessibilityAddTraits(chosen ? .isSelected : [])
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
        } else if shelf == .downloaded {
            ContentUnavailableView("No downloads yet", systemImage: "checkmark.icloud",
                                   description: Text("Open an article online or hold a save and choose Download."))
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
                    .font(.system(.headline, design: Keep.chrome(style)))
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
        } else if library.capabilities.public_sharing && entry.readable != nil && library.previousArticle(entry) == nil {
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
        if entry.downloadID != nil, !library.downloaded(entry) {
            let waiting = library.requested.contains(entry.id) && library.offline
            Button(waiting ? "Download queued" : library.offline ? "Download when online" : "Download",
                   systemImage: waiting ? "clock" : "arrow.down.circle") {
                Task {
                    do { try await library.requestDownload(entry) } catch { library.report(error) }
                }
            }.disabled(waiting)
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

    // The player floats over the list, which fades out beneath it.
    private func miniPlayer(_ current: Entry) -> some View {
        let player = library.player
        let shape = RoundedRectangle(cornerRadius: style.radius * 1.5)
        // The four controls sit the same distance apart, so the skips read as one group with play.
        return HStack(spacing: 0) {
            Button { path = [current.id] } label: {
                NowPlaying(entry: current, library: library)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).padding(.trailing, 4)
            skip("gobackward.15", "Back 15 seconds") { player.seek(player.elapsed - Narration.skip) }
            TapButton(weight: .medium) { player.toggle() } label: {
                Image(systemName: player.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 15, weight: .bold)).foregroundStyle(colors.onAccent)
                    .frame(width: 38, height: 38).background(colors.accent, in: style.button)
                    .frame(width: 46, height: 46).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityLabel(player.playing ? "Pause" : "Play")
            skip("goforward.15", "Forward 15 seconds") { player.seek(player.elapsed + Narration.skip) }
            Button { player.stop() } label: {
                Image(systemName: "xmark").font(.system(size: 14, weight: .medium))
                    .frame(width: 42, height: 46).contentShape(Rectangle())
            }.tint(colors.faint).accessibilityLabel("Close player")
        }
        .padding(.leading, 10).frame(height: 60)
        .background(colors.raised)
        .overlay(alignment: .bottomLeading) {
            // How far the recording has come, along the bar's bottom edge.
            GeometryReader { bar in
                let part = player.duration > 0 ? min(1, max(0, player.elapsed / player.duration)) : 0
                colors.line.overlay(alignment: .leading) { colors.accent.frame(width: bar.size.width * part) }
            }.frame(height: 2).accessibilityHidden(true)
        }
        .clipShape(shape)
        .overlay(shape.strokeBorder(colors.strongLine, lineWidth: 0.5))
        .shadow(color: .black.opacity(0.3), radius: 16, y: 8)
        .padding(.horizontal, 10).padding(.top, 28).padding(.bottom, 6)
        .background {
            LinearGradient(colors: [colors.page.opacity(0), colors.page], startPoint: .top, endPoint: .center)
                .ignoresSafeArea().allowsHitTesting(false)
        }
    }

    private func skip(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        TapButton(action: action) {
            Image(systemName: symbol).font(.system(size: 19, weight: .medium))
                .frame(width: 40, height: 46).contentShape(Rectangle())
        }.tint(colors.ink).accessibilityLabel(label)
    }
}

/// What the mini player is playing: the article's picture, its title and the time left.
/// The bars that move with the sound sit in the tile when there is no picture, and beside the time when there is.
private struct NowPlaying: View {
    let entry: Entry
    let library: Library
    @State private var loaded: UIImage?
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard

    // A picture the list has already shown is here at once, so the player arrives complete.
    private var picture: UIImage? {
        if let loaded { return loaded }
        guard let url = entry.picture, case .ready(let image) = library.cachedPicture(url) else { return nil }
        return image
    }

    var body: some View {
        let player = library.player
        let remaining = Duration.seconds(max(0, player.duration - player.elapsed))
        let shape = RoundedRectangle(cornerRadius: style.radius / 2)
        let picture = picture
        HStack(spacing: 12) {
            ZStack {
                colors.sunken
                if let picture {
                    Color.clear.overlay { Image(uiImage: picture).resizable().scaledToFill() }.transition(.opacity)
                } else {
                    SoundBars(playing: player.playing).tint(colors.accent)
                }
            }
            .frame(width: 40, height: 40).clipShape(shape)
            .overlay { if picture != nil { shape.strokeBorder(colors.strongLine, lineWidth: 0.5) } }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.title).font(Keep.control(style)).foregroundStyle(colors.ink).lineLimit(1)
                HStack(spacing: 6) {
                    if picture != nil { SoundBars(playing: player.playing, size: 11).tint(colors.accent) }
                    Text("−\(remaining.formatted(.time(pattern: .minuteSecond)))")
                        .accessibilityLabel("Time remaining")
                        .accessibilityValue(remaining.formatted(.units(allowed: [.minutes, .seconds], width: .wide)))
                }.font(Keep.meta(style)).foregroundStyle(colors.muted).lineLimit(1)
            }
        }
        .animation(.easeOut(duration: 0.2), value: picture != nil)
        .task(id: entry.picture) {
            loaded = nil
            guard let url = entry.picture, case .ready(let image) = await library.picture(url) else { return }
            loaded = image
        }
    }
}

private extension View {
    // A line of status across the screen, under the filters.
    func banner(_ style: ReadingStyle, _ colors: PageColors) -> some View {
        font(Keep.meta(style)).foregroundStyle(colors.muted)
            .padding(.horizontal, Keep.margin).frame(minHeight: 44).frame(maxWidth: .infinity)
            .background(colors.sunken)
    }
}

extension ReadingStyle {
    /// A filled button's outline: round in Calm, the style's own corner elsewhere.
    var button: AnyShape { self == .calm ? AnyShape(Circle()) : AnyShape(RoundedRectangle(cornerRadius: radius)) }
}

/// The list's rows in order: a heading wherever the day's group changes, then the items under it.
private enum Line: Identifiable {
    case group(String, first: Bool, occurrence: Int)
    // The last item of a group has no line beneath it.
    case entry(Entry, last: Bool)

    var id: String {
        switch self {
        case .group(let title, _, let occurrence): "group-\(title)-\(occurrence)"
        case .entry(let entry, _): entry.id
        }
    }

    static func grouped(_ entries: [Entry], now: Date = .now) -> [Line] {
        let titles = entries.map { $0.savedDate.map { SavedGroup.title($0, now: now) } ?? "Earlier" }
        var lines = [Line]()
        // A deletion changes row offsets, not the identity of later headings.
        // An undated save can split a day into two runs with the same title.
        var occurrences = [String: Int]()
        for (index, entry) in entries.enumerated() {
            let title = titles[index]
            if index == 0 || title != titles[index - 1] {
                lines.append(.group(title, first: index == 0, occurrence: occurrences[title, default: 0]))
                occurrences[title, default: 0] += 1
            }
            lines.append(.entry(entry, last: index == entries.count - 1 || titles[index + 1] != titles[index]))
        }
        return lines
    }
}

/// The player's mark: bars that rise and fall while there is sound, and rest as a waveform without it.
struct SoundBars: View {
    let playing: Bool
    var size = 16.0
    @Environment(\.accessibilityReduceMotion) private var still
    @ScaledMetric(relativeTo: .subheadline) private var scale = 1.0
    @State private var started: Date?

    // Each bar's height at rest, as a part of the full height, and how fast it swings.
    private static let bars: [(rest: Double, speed: Double)] = [(0.4, 9.4), (0.75, 7.3), (1, 11.2), (0.55, 8.1), (0.3, 10.3)]

    var body: some View {
        let moving = playing && !still
        let height = size * scale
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

/// One saved item: where it came from over its title, with its picture beside them.
struct LibraryRow: View {
    let entry: Entry
    let library: Library
    // The line beneath, which also shows how far in the reader or listener is.
    var divider = true
    @Environment(\.pageColors) private var colors
    @Environment(\.displayScale) private var displayScale
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("typeface") private var typeface: Typeface?

    // What the line over the title says, and how the whole row is weighted.
    private struct Facts {
        enum Mark { case x, video }
        var mark: Mark?
        var words = [String]()
        var working: String?
        var marks = [(symbol: String, label: String)]()
        // Read or watched to the end.
        var done = false
        // The recording in the player is this item's.
        var live = false
        var progress = 0.0
    }

    private var facts: Facts {
        var facts = Facts()
        if entry.video {
            let point = library.videos.point(entry.id)
            facts.mark = .video
            facts.words = [entry.bookmark.site_name ?? entry.domain]
            facts.done = point.watched
            if point.watched { facts.words.append("Watched") }
            else if let remaining = point.remaining { facts.words.append(remaining) }
            if !point.watched, point.duration > 0 { facts.progress = Double(point.position) / Double(point.duration) }
        } else if let x = entry.x {
            facts.mark = .x
            if let handle = x.handle { facts.words.append("@\(handle)") }
            facts.words.append(x.label)
            if x.partial { facts.words.append("partial") }
            if entry.pending { facts.working = "Getting posts" }
            if let id = x.copyID, !library.threads.contains(id) { facts.marks.append(("cloud", "Not downloaded")) }
        } else {
            facts.words = [entry.domain]
            if let article = entry.readable {
                let fraction = library.places[article.id]?.fraction ?? 0
                if entry.preview {
                    facts.words.append("possible preview")
                } else {
                    let minutes = max(1, Int(ceil(Double(entry.minutes) * (1 - fraction))))
                    facts.done = fraction == 1
                    facts.words.append(fraction == 1 ? "Read" : fraction > 0 ? "\(minutes) min left" : "\(minutes) min")
                    if fraction < 1 { facts.progress = fraction }
                }
                if !library.downloaded(entry) { facts.marks.append(("cloud", "Not downloaded")) }
                if let audio = entry.narration, library.recordings.contains(audio.id) {
                    facts.marks.append(("headphones", "Audio downloaded"))
                }
            } else if entry.pending { facts.working = "Preparing" }
            else if entry.failed { facts.words.append("link only") }
            if !entry.pending, library.fetching.contains(entry.id) { facts.working = "Getting the full article" }
            if entry.shared { facts.marks.append(("globe", "Shared")) }
        }
        let player = library.player
        if player.entry?.id == entry.id, player.duration > 0 {
            let left = max(1, Int(ceil((player.duration - player.elapsed) / 60)))
            facts.live = true
            facts.words = [player.playing ? "Playing" : "Paused", "\(left) min left"]
            facts.progress = min(1, max(0, player.elapsed / player.duration))
        }
        return facts
    }

    var body: some View {
        let facts = facts
        let hairline = 1 / displayScale
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 5) {
                source(facts)
                Text(entry.title).font(Keep.title(style, typeface)).fontWeight(facts.done ? .medium : nil)
                    .tracking(-0.3).foregroundStyle(facts.done ? colors.muted : colors.ink)
                    .lineLimit(3).multilineTextAlignment(.leading)
            }.frame(maxWidth: .infinity, alignment: .leading)
            if let url = entry.picture { RowPicture(url: url, library: library) }
        }
        .padding(.top, 13).padding(.bottom, 14).padding(.trailing, Keep.margin)
        .contentShape(Rectangle())
        .overlay(alignment: .bottomLeading) {
            // Progress always has a line to run along, even under a group's last row.
            if divider || facts.progress > 0 {
                colors.line.frame(height: hairline).padding(.trailing, divider ? 0 : Keep.margin)
            }
            if facts.progress > 0 {
                GeometryReader { row in
                    colors.accent.frame(width: max(2, (row.size.width - Keep.margin) * facts.progress))
                }.frame(height: 2)
            }
        }
        .accessibilityElement(children: .combine)
        .task(id: entry.readable.flatMap { library.articles.contains($0.id) ? $0.id : nil }) {
            if entry.readable != nil, library.downloaded(entry) { await library.warm(entry) }
        }
    }

    private func source(_ facts: Facts) -> some View {
        HStack(spacing: 6) {
            if facts.live {
                SoundBars(playing: library.player.playing, size: 11)
            } else if facts.mark == .x {
                XMark().frame(width: 10.5, height: 10.5).accessibilityLabel("X")
            } else if facts.mark == .video {
                Image(systemName: "play.square").accessibilityLabel("Video")
            }
            ForEach(Array(facts.words.enumerated()), id: \.offset) { index, word in
                if index > 0 { Text("·").foregroundStyle(facts.live ? colors.accent : colors.faint).accessibilityHidden(true) }
                // The first word is the source, which gives way when the line is short of room.
                Text(word).truncationMode(index == 0 ? .middle : .tail).layoutPriority(index == 0 ? 0 : 1)
            }
            if let working = facts.working { ProgressView().controlSize(.mini).accessibilityLabel(working) }
            ForEach(facts.marks, id: \.symbol) { mark in
                Image(systemName: mark.symbol).foregroundStyle(colors.faint).accessibilityLabel(mark.label)
            }
        }
        .font(Keep.meta(style)).lineLimit(1)
        .foregroundStyle(facts.live ? colors.accent : facts.done ? colors.faint : colors.muted)
        .tint(facts.live ? colors.accent : colors.faint)
    }
}

/// A row's picture. Its place is held while it loads, and given up if there turns out to be none.
private struct RowPicture: View {
    let url: URL
    let library: Library
    @State private var loaded: Library.Picture?
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: style.radius / 2)
        Group {
            switch loaded ?? library.cachedPicture(url) {
            case .none: EmptyView()
            case .waiting: colors.sunken.frame(width: 56, height: 56).clipShape(shape)
            case .ready(let image):
                colors.sunken.frame(width: 56, height: 56)
                    .overlay { Image(uiImage: image).resizable().scaledToFill() }
                    .clipShape(shape)
                    .overlay(shape.strokeBorder(colors.strongLine, lineWidth: 0.5))
            }
        }
        .accessibilityHidden(true)
        .task(id: url) { loaded = await library.picture(url) }
        .onChange(of: library.syncProblem) {
            if library.syncProblem == nil, case .waiting = loaded {
                Task { loaded = await library.picture(url) }
            }
        }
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
