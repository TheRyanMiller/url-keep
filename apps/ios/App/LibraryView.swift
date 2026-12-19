import SwiftUI
import UIKit

private enum Shelf: String, CaseIterable {
    case all, reading, videos, x, downloaded

    var label: String { self == .x ? "X posts and threads" : rawValue.capitalized }

    // The marks the web library uses for the same tabs.
    var symbol: String? {
        switch self {
        case .all: "bookmark"
        case .x: nil
        case .reading: "book"
        case .videos: "play.square"
        case .downloaded: "checkmark.icloud"
        }
    }
}

enum LibrarySheet: Identifiable {
    case add, settings, waiting, rename(Entry)
    var detents: Set<PresentationDetent> {
        switch self {
        case .add, .rename: [.medium, .large]
        case .settings, .waiting: [.large]
        }
    }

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
    @State private var videoFilter = "All"
    @State private var readingFilter = "All"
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
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.pageColors) private var colors
    @Environment(\.horizontalSizeClass) private var width
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @Namespace private var selection

    var body: some View {
        NavigationStack(path: $path) {
            content
                .frame(maxWidth: 860)
                .frame(maxWidth: .infinity)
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
            .presentationDetents(typeSize.isAccessibilitySize ? [.large] : sheet.detents)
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
        .overlay(alignment: .top) {
            if let issue = library.audioNotice {
                AudioIssueView(issue: issue) { library.audioNotice = nil }
                    .padding(.horizontal, 16)
                    .background(colors.raised, in: RoundedRectangle(cornerRadius: style.panelRadius))
                    .overlay { RoundedRectangle(cornerRadius: style.panelRadius).stroke(colors.line) }
                    .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
                    .frame(maxWidth: 520)
                    .padding(.horizontal, 12)
                    .padding(.top, 54)
                    .id(issue.id)
                    .task {
                        do {
                            try await Task.sleep(for: .seconds(7))
                            if library.audioNotice?.id == issue.id { library.audioNotice = nil }
                        } catch {}
                    }
            }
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
        let pendingEdits = !library.edits.isEmpty && library.unsent.isEmpty && library.syncProblem == nil
        let animateRemoval = !reduceMotion && library.edits.contains { $0.title == nil }
        // One extra match is enough to know whether scrolling should reveal another page.
        let shown = shelf == .all ? matches : rows.filtered(limit: visibleCount + 1) { entry in
            if shelf == .downloaded { return library.downloaded(entry) }
            if shelf == .reading {
                guard !entry.video, entry.x == nil else { return false }
                if readingFilter == "All" { return true }
                guard let article = entry.readable, !article.preview else { return false }
                let fraction = library.places[article.id]?.fraction ?? 0
                if readingFilter == "In progress" { return fraction > 0 && fraction < 1 }
                return readingFilter == "Read" ? fraction == 1 : fraction == 0
            }
            if shelf == .x { return entry.x != nil }
            guard entry.video else { return false }
            if videoFilter == "All" { return true }
            let point = library.videos.point(entry.id)
            switch videoFilter {
            case "Unwatched": return !point.watched
            case "In progress": return point.position > 0
            case "Watched": return point.watched
            default: return true
            }
        }
        return VStack(spacing: 0) {
            libraryHeader
            if !library.entries.isEmpty || shelf != .all || searching {
                filters(rows, searching: !search.isEmpty)
            }
            if shelf == .videos, videoFilter != "All" || matches.contains(where: started) {
                progressChoices(["All", "Unwatched", "In progress", "Watched"], choice: $videoFilter)
            } else if shelf == .reading, readingFilter != "All" || !library.places.isEmpty {
                progressChoices(["All", "Unread", "In progress", "Read"], choice: $readingFilter)
            }
            if let error = library.videos.error {
                Button { library.videos.error = nil } label: {
                    Label(error, systemImage: "exclamationmark.circle").font(Keep.meta).padding(12)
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
                }.tint(colors.ink).banner(colors)
            } else if let notice = library.notice {
                Text(notice).frame(maxWidth: .infinity).banner(colors)
            } else if library.snapshot?.firstPage != nil, library.refreshing {
                Text("Loading older saves…").frame(maxWidth: .infinity).banner(colors)
            } else if !library.unsent.isEmpty {
                // A page held for a decision is marked, since it won't send on its own.
                Button { sheet = .waiting } label: {
                    HStack(spacing: 6) {
                        if library.unsent.contains(where: { $0.held != nil }) {
                            Image(systemName: "exclamationmark.circle")
                        }
                        Text("\(library.waiting) waiting to send")
                    }.frame(maxWidth: .infinity).banner(colors)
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
                        HStack(spacing: 14) {
                            Text(title).groupLabel(colors, prominent: style == .press).accessibilityAddTraits(.isHeader)
                            if style == .press {
                                colors.ink.opacity(0.34).frame(height: 0.5).accessibilityHidden(true)
                            } else { Hairline(strong: true) }
                        }
                            .listRowBackground(colors.page).listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: first ? 18 : 26, leading: Keep.margin, bottom: 3, trailing: Keep.margin))
                    case .entry(let entry, let last):
                        row(entry)
                        .overlay(alignment: .bottom) {
                            if !last { Hairline().padding(.trailing, Keep.margin) }
                        }
                        .onAppear { if entry.id == end { visibleCount += 120 } }
                        .listRowBackground(colors.page).listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 0, leading: Keep.margin, bottom: 0, trailing: 0))
                        .swipeActions(edge: .leading, allowsFullSwipe: false) {
                            progressAction(entry)
                        }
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
                .id("\(shelf)-\(readingFilter)-\(videoFilter)")
            }
        }
        .onChange(of: shelf) { visibleCount = 120 }
        .onChange(of: videoFilter) { visibleCount = 120 }
        .onChange(of: readingFilter) { visibleCount = 120 }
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

    private func row(_ entry: Entry) -> some View {
        let narrow = width == .compact || typeSize.isAccessibilitySize
        let layout = narrow ? AnyLayout(ZStackLayout(alignment: .bottomTrailing)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            Button {
                if (entry.video && entry.bookmark.video == nil) ||
                    (entry.x != nil && !library.capabilities.x_threads) { openURL(entry.bookmark.url) }
                else { path.append(entry.id) }
            } label: {
                LibraryRow(entry: entry, library: library, narrow: narrow)
            }
            .buttonStyle(.plain)
            .contextMenu { menu(entry, inLibrary: true) }
            Menu { menu(entry, inLibrary: true) } label: {
                Image(systemName: "ellipsis").font(.system(size: 16, weight: .medium))
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless).foregroundStyle(colors.faint)
            .accessibilityLabel("Options for \(entry.title)")
        }
        .padding(.trailing, Keep.margin - 10)
    }

    private var libraryHeader: some View {
        let inline = width == .regular && !typeSize.isAccessibilitySize && !library.entries.isEmpty
        let replacing = !inline && (searching || focused || !query.isEmpty)
        return HStack(spacing: 2) {
            if replacing {
                Button {
                    focused = false
                    query = ""
                    searching = false
                } label: { BarIcon("chevron.left") }
                    .accessibilityLabel("Close search")
                    .keyboardShortcut(.escape, modifiers: [])
            } else {
                Brand(width: inline ? 150 : showPendingEdits ? 104 : 130)
                Spacer(minLength: inline ? 12 : 0)
            }
            if replacing || inline {
                searchField.frame(maxWidth: inline ? 328 : .infinity)
                    .padding(.trailing, inline ? 0 : 6)
                    .onAppear { if replacing && query.isEmpty { focused = true } }
                if inline { Spacer(minLength: 12) }
            }
            HStack(spacing: 2) {
                if !replacing {
                    if showPendingEdits {
                        Button { sheet = .waiting } label: { BarIcon("clock.arrow.circlepath") }
                            .accessibilityLabel("\(library.waiting) waiting to send")
                    }
                    if !inline && !library.entries.isEmpty {
                        Button { searching = true } label: { BarIcon("magnifyingglass") }
                            .accessibilityLabel("Search")
                            .keyboardShortcut("/", modifiers: [])
                    }
                    Button { sheet = .settings } label: { BarIcon("gearshape") }
                        .accessibilityLabel("Settings")
                }
                if library.snapshot == nil || !library.entries.isEmpty || replacing || shelf != .all {
                    Button { sheet = .add } label: {
                        Image(systemName: "plus").font(.system(size: 19, weight: .semibold))
                            .foregroundStyle(colors.onAccent)
                            .frame(width: 38, height: 38)
                            .background(colors.accent, in: RoundedRectangle(cornerRadius: style.radius + 2))
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("Add link")
                    .keyboardShortcut("n", modifiers: .command)
                }
            }
            .frame(width: inline ? 150 : nil, alignment: .trailing)
        }
        .tint(colors.ink)
        .padding(.leading, replacing ? 6 : Keep.margin).padding(.trailing, Keep.margin - 3)
        .frame(minHeight: inline ? 70 : 54)
    }

    private var searchField: some View {
        HStack(spacing: 0) {
            Button { focused = true } label: {
                Image(systemName: "magnifyingglass").frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .tint(colors.muted).accessibilityLabel("Focus search").keyboardShortcut("f", modifiers: .command)
            TextField("Title, author or site", text: $query)
                .accessibilityLabel("Search library")
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .focused($focused).submitLabel(.search).onSubmit { focused = false }
            if !query.isEmpty {
                Button { query = ""; focused = true } label: {
                    Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44).contentShape(Rectangle())
                }.tint(colors.faint).accessibilityLabel("Clear search")
            }
        }
        .font(.callout)
        .background(colors.sunken, in: RoundedRectangle(cornerRadius: style.radius))
        .overlay {
            if focused { RoundedRectangle(cornerRadius: style.radius).strokeBorder(colors.accent, lineWidth: 1) }
        }
    }

    // A video that has been opened: only then is there anything to tell watched from unwatched.
    private func started(_ entry: Entry) -> Bool {
        guard entry.video else { return false }
        let point = library.videos.point(entry.id)
        return point.watched || point.position > 0
    }

    // Keep progress filters on a separate line so the tabs above stay in place.
    private func progressChoices(_ names: [String], choice: Binding<String>) -> some View {
        let all = shelf == .videos ? "All videos" : "All articles"
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 2) {
                ForEach(names, id: \.self) { name in
                    let chosen = name == choice.wrappedValue
                    Button { choice.wrappedValue = name } label: {
                        Text(name)
                            .font(Keep.meta).fontWeight(chosen ? .semibold : .medium).lineLimit(1)
                            .padding(.horizontal, 10).frame(minHeight: 34)
                            .foregroundStyle(chosen ? colors.accent : colors.muted)
                            .background {
                                if chosen {
                                    RoundedRectangle(cornerRadius: style.radius).fill(colors.accent.opacity(0.10))
                                        .matchedGeometryEffect(id: "progress", in: selection)
                                }
                            }
                            .frame(minHeight: 48).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(name == "All" ? all : name)
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                }
            }
            .fixedSize(horizontal: true, vertical: false)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: choice.wrappedValue)
            Menu {
                Picker("Progress", selection: choice) {
                    ForEach(names, id: \.self) { name in
                        Text(name == "All" ? all : name).tag(name)
                    }
                }
            } label: {
                Label(choice.wrappedValue == "All" ? all : choice.wrappedValue, systemImage: "line.3.horizontal.decrease")
                    .font(Keep.meta).foregroundStyle(colors.muted)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityHint("Filter by progress")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Keep.margin)
        .keepFeedback(.selection, trigger: choice.wrappedValue)
    }

    private func filters(_ rows: LibraryRows, searching: Bool) -> some View {
        let downloads = searching
            ? rows.items.lazy.filter { library.downloaded($0) }.count
            : library.downloadedArticles + library.threads.intersection(rows.threadCopies).count
        let total = rows.items.count
        let counts: [Shelf: Int] = [.all: total, .reading: total - rows.videos - rows.xCount,
                                    .videos: rows.videos, .x: rows.xCount, .downloaded: downloads]
        return Group {
            if typeSize.isAccessibilitySize {
                shelfMenu(counts)
            } else {
                ViewThatFits(in: .horizontal) {
                    tabs(counts, stacked: false)
                    tabs(counts, stacked: true)
                    tabs(counts, stacked: true, icons: false)
                    shelfMenu(counts)
                }
            }
        }
        .overlay(alignment: .top) { if style == .press { Hairline(strong: true) } }
        .overlay(alignment: .bottom) {
            if style == .press { colors.ink.frame(height: 1) } else { Hairline() }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: shelf)
        .padding(.horizontal, Keep.margin)
        .keepFeedback(.selection, trigger: shelf)
    }

    // When five tabs no longer fit, give the current filter room and name every option.
    private func shelfMenu(_ counts: [Shelf: Int]) -> some View {
        Menu {
            Picker("Filter library", selection: $shelf) {
                ForEach(Shelf.allCases, id: \.self) { tab in
                    Text("\(tab.label) (\(counts[tab, default: 0]))").tag(tab)
                }
            }
        } label: {
            HStack {
                Text(shelf.label)
                Text(String(counts[shelf, default: 0])).font(Keep.meta)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.footnote)
            }
            .font(Keep.control).foregroundStyle(colors.accent)
            .padding(.vertical, 8).frame(minHeight: 46).contentShape(Rectangle())
        }.accessibilityHint("Filter library")
    }

    private func tabs(_ counts: [Shelf: Int], stacked: Bool, icons: Bool = true) -> some View {
        HStack(spacing: 0) {
            ForEach(Shelf.allCases, id: \.self) { tab in
                if tab != .all { Spacer(minLength: stacked ? 6 : 24) }
                chip(tab, counts[tab, default: 0], stacked: stacked, icons: icons)
            }
        }
    }

    private func chip(_ tab: Shelf, _ count: Int, stacked: Bool, icons: Bool) -> some View {
        let chosen = tab == shelf
        let name = tab == .x ? "Posts" : tab.label
        return Button { shelf = tab } label: {
            VStack(spacing: 4) {
                HStack(spacing: 5) {
                    if icons && tab == .x {
                        XMark().frame(width: 14, height: 14)
                    } else if icons, let symbol = tab.symbol {
                        Image(systemName: symbol).font(.subheadline.weight(.medium))
                    }
                    if !stacked { Text(name) }
                    Text(stacked ? count.formatted(.number.notation(.compactName).precision(.fractionLength(0...1))) : String(count))
                        .font(Keep.meta)
                }
                if stacked { Text(name) }
            }
            .font((stacked ? Keep.label : Keep.control).weight(chosen ? .semibold : .medium)).lineLimit(1)
            .foregroundStyle(chosen ? colors.accent : colors.muted)
            .frame(minWidth: 44, minHeight: stacked ? 58 : 46)
            .fixedSize()
            .overlay(alignment: .bottom) {
                if chosen {
                    Capsule().fill(colors.accent).frame(height: 3)
                        .matchedGeometryEffect(id: stacked ? "stacked" : "wide", in: selection)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tab.label).accessibilityValue(String(count))
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    @ViewBuilder private func empty(_ search: String) -> some View {
        if library.snapshot == nil {
            placeholder("Library unavailable", symbol: "wifi.exclamationmark",
                        detail: library.syncProblem ?? "Connect to your server to download your library.") {
                Button("Try again") { Task { await library.refresh(retryDownloads: true) } }
                    .buttonStyle(KeepActionStyle())
            }
        } else if !search.isEmpty {
            let elsewhere = shelf != .all && results?.items.isEmpty == false
            placeholder(elsewhere ? "No matches in this view" : "No results", symbol: "magnifyingglass") {
                if elsewhere { Button("Search all saves") { shelf = .all } }
                else { Button("Clear search") { query = ""; focused = true } }
            }
        } else if shelf == .videos && videoFilter != "All" {
            placeholder("No matching videos", symbol: "play.square") {
                Button("Show all videos") { videoFilter = "All" }
            }
        } else if shelf == .reading && readingFilter != "All" {
            placeholder("No matching articles", symbol: "book") {
                Button("Show all articles") { readingFilter = "All" }
            }
        } else if shelf == .downloaded {
            placeholder("No downloads yet", symbol: "checkmark.icloud",
                        detail: "Open an article online or choose Download from its menu.") { EmptyView() }
        } else {
            let title = shelf == .videos ? "No videos yet" : shelf == .reading ? "No articles yet" :
                shelf == .x ? "No X posts yet" : "Nothing saved yet"
            placeholder(title, symbol: shelf.symbol, detail: shelf == .all ? "In Safari, tap Share and choose URL Keep." : nil) {
                if shelf == .all && !searching {
                    Button("Add link", systemImage: "plus") { sheet = .add }
                        .buttonStyle(KeepActionStyle()).keyboardShortcut("n", modifiers: .command)
                }
            }
        }
    }

    private func placeholder<Action: View>(_ title: String, symbol: String?, detail: String? = nil,
                                           @ViewBuilder action: () -> Action) -> some View {
        ScrollView {
            VStack(spacing: 12) {
                Group {
                    if let symbol { Image(systemName: symbol).font(.system(size: 30, weight: .regular)) }
                    else { XMark().frame(width: 28, height: 28) }
                }.foregroundStyle(colors.faint).accessibilityHidden(true)
                Text(title).font(.system(.title, design: style.design(nil), weight: .bold))
                    .tracking(-0.5).accessibilityAddTraits(.isHeader)
                if let detail { Text(detail).font(.subheadline).foregroundStyle(colors.muted) }
                action().frame(minHeight: 44).tint(colors.accent)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, Keep.margin).padding(.vertical, 56)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    @ViewBuilder private func progressAction(_ entry: Entry) -> some View {
        if entry.video {
            let watched = library.videos.point(entry.id).watched
            Button(watched ? "Mark unwatched" : "Mark watched", systemImage: watched ? "circle" : "checkmark.circle") {
                library.videos.toggle(entry.id)
            }
        }
        else if entry.x == nil, let article = entry.readable, !article.preview {
            let read = library.places[article.id]?.fraction == 1
            Button(read ? "Mark unread" : "Mark read", systemImage: read ? "circle" : "checkmark.circle") {
                library.setRead(!read, articleID: article.id)
            }
        }
    }

    @ViewBuilder private func menu(_ entry: Entry, inLibrary: Bool = false) -> some View {
        if let date = entry.savedDate {
            Text("Saved \(date.formatted(date: .abbreviated, time: .omitted))")
        }
        if inLibrary || entry.video { progressAction(entry) }
        Link(destination: entry.bookmark.url) { Label("Open original", systemImage: "arrow.up.right.square") }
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
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            Button { path = [current.id] } label: {
                NowPlaying(entry: current, library: library)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).padding(.trailing, 4)
            HStack(spacing: 0) {
                if typeSize.isAccessibilitySize { Color.clear.frame(width: 44, height: 1) }
                PlaybackControls(player: player, compact: !typeSize.isAccessibilitySize)
                Button { player.stop() } label: {
                    Image(systemName: "xmark").font(.system(size: 15, weight: .medium))
                        .frame(width: 44, height: 46).contentShape(Rectangle())
                }.tint(colors.muted).accessibilityLabel("Close player")
            }
        }
        .padding(.leading, 10).padding(.trailing, 2).padding(.vertical, 9)
        .overlay(alignment: .bottomLeading) {
            GeometryReader { bar in
                let part = player.duration > 0 ? min(1, max(0, player.elapsed / player.duration)) : 0
                colors.line.overlay(alignment: .leading) { colors.accent.frame(width: bar.size.width * part) }
            }.frame(height: 3).accessibilityHidden(true)
        }
        .modifier(PlayerPanel())
    }
}

/// What the mini player is playing: the article's picture, its title and the time left.
/// The bars that move with the sound sit in the tile when there is no picture, and beside the time when there is.
private struct NowPlaying: View {
    let entry: Entry
    let library: Library
    @State private var loaded: UIImage?
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var typeSize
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
        let shape = RoundedRectangle(cornerRadius: style.radius)
        let picture = picture
        HStack(spacing: 8) {
            ZStack {
                colors.sunken
                if let picture {
                    Color.clear.overlay { Image(uiImage: picture).resizable().scaledToFill() }.transition(.opacity)
                } else {
                    SoundBars(playing: player.playing).tint(colors.accent)
                }
            }
            .frame(width: 36, height: 36).clipShape(shape)
            .overlay { if picture != nil { shape.strokeBorder(colors.strongLine, lineWidth: 0.5) } }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.title).font(.system(.footnote, weight: .semibold)).foregroundStyle(colors.ink).lineLimit(typeSize.isAccessibilitySize ? 1 : 2)
                HStack(spacing: 6) {
                    if picture != nil { SoundBars(playing: player.playing, size: 11).tint(colors.accent) }
                    TimeRemaining(player: player)
                }.font(Keep.meta).foregroundStyle(colors.accent).lineLimit(1)
            }
        }
        .animation(still ? nil : .easeOut(duration: 0.2), value: picture != nil)
        .task(id: entry.picture) {
            loaded = nil
            guard let url = entry.picture, case .ready(let image) = await library.picture(url) else { return }
            loaded = image
        }
    }
}

private extension View {
    // A line of status across the screen, under the filters.
    func banner(_ colors: PageColors) -> some View {
        font(Keep.meta).foregroundStyle(colors.muted)
            .padding(.horizontal, Keep.margin).frame(minHeight: 44).frame(maxWidth: .infinity)
            .background(colors.sunken)
    }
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
        .animation(still ? nil : .easeOut(duration: 0.2), value: moving)
        .onChange(of: moving, initial: true) { started = moving ? .now : nil }
        .accessibilityHidden(true)
    }
}

/// Lead with the title, keeping source, duration and availability together.
struct LibraryRow: View {
    let entry: Entry
    let library: Library
    let narrow: Bool
    @Environment(\.pageColors) private var colors
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("compactList") private var compact = false
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("typeface") private var typeface: Typeface?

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
            if let id = x.copyID, library.threads.contains(id) { facts.marks.append(("checkmark.icloud", "Available offline")) }
        } else {
            facts.words = [entry.domain]
            if let article = entry.readable {
                let fraction = library.places[article.id]?.fraction ?? 0
                if entry.preview {
                    facts.words.append("Possible preview")
                } else {
                    let minutes = max(1, Int(ceil(Double(entry.minutes) * (1 - fraction))))
                    facts.done = fraction == 1
                    facts.words.append(fraction == 1 ? "Read" : fraction > 0 ? "\(minutes) min left" : "\(minutes) min")
                    if fraction < 1 { facts.progress = fraction }
                }
                if library.downloaded(entry) { facts.marks.append(("checkmark.icloud", "Available offline")) }
                if let audio = entry.narration, library.recordings.contains(audio.id) {
                    facts.marks.append(("headphones", "Audio downloaded"))
                }
            } else if entry.pending { facts.working = "Preparing" }
            else if entry.failed { facts.words.append("Link only") }
            if !entry.pending, library.fetching.contains(entry.id) { facts.working = "Getting the full article" }
            if entry.shared { facts.marks.append(("globe", "Shared")) }
        }
        let player = library.player
        if player.entry?.id == entry.id, player.duration > 0 {
            let left = max(1, Int(ceil((player.duration - player.elapsed) / 60)))
            facts.live = true
            facts.marks.removeAll()
            facts.words = [player.playing ? "Playing" : "Paused", "\(left) min left"]
            facts.progress = min(1, max(0, player.elapsed / player.duration))
        }
        return facts
    }

    @ViewBuilder private var picture: some View {
        if !compact, !typeSize.isAccessibilitySize, let url = entry.picture {
            RowPicture(url: url, library: library, narrow: narrow)
        }
    }

    var body: some View {
        let facts = facts
        let finished = facts.done && !facts.live
        HStack(spacing: 20) {
            VStack(alignment: .leading, spacing: compact ? 3 : narrow ? 8 : 6) {
                HStack(spacing: 12) {
                    Text(entry.title).font(Keep.title(style, typeface)).fontWeight(finished ? .medium : nil)
                        .tracking(-0.2).foregroundStyle(finished ? colors.muted : colors.ink)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : (entry.x == nil ? 3 : 2) - (compact ? 1 : 0))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if narrow { picture }
                }
                source(facts).padding(.trailing, narrow ? 36 : 0)
            }.frame(maxWidth: .infinity, alignment: .leading)
            if !narrow { picture }
        }
        .padding(.trailing, narrow ? 10 : 0)
        .padding(.vertical, compact ? 10 : 16)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .task(id: entry.readable.flatMap { library.articles.contains($0.id) ? $0.id : nil }) {
            if entry.readable != nil, library.downloaded(entry) { await library.warm(entry) }
        }
    }

    private func source(_ facts: Facts) -> some View {
        let stack = typeSize.isAccessibilitySize && facts.words.count > 1
        return VStack(alignment: .leading, spacing: 3) {
            if stack { Text(facts.words[0]).lineLimit(2).truncationMode(.middle) }
            details(facts, separateSource: stack)
        }
        .font(Keep.meta)
        .foregroundStyle(facts.live ? colors.accent : facts.done ? colors.faint : colors.muted)
        .tint(facts.live ? colors.accent : colors.faint)
    }

    private func details(_ facts: Facts, separateSource: Bool) -> some View {
        HStack(spacing: 6) {
            if facts.live {
                SoundBars(playing: library.player.playing, size: 11)
            } else if facts.mark == .x {
                XMark().frame(width: 10.5, height: 10.5).accessibilityLabel("X")
            } else if facts.mark == .video {
                Image(systemName: "play.square").accessibilityLabel("Video")
            }
            let start = separateSource ? 1 : 0
            ForEach(start..<facts.words.count, id: \.self) { index in
                let word = facts.words[index]
                if index > start { Text("·").foregroundStyle(facts.live ? colors.accent : colors.faint).accessibilityHidden(true) }
                if index == 1 && facts.done && !facts.live {
                    Image(systemName: "checkmark.circle").accessibilityHidden(true)
                } else if index == 1 && facts.progress > 0 {
                    ZStack {
                        Circle().stroke(colors.accent.opacity(0.2), lineWidth: 2)
                        Circle().trim(from: 0, to: facts.progress).stroke(colors.accent, lineWidth: 2)
                            .rotationEffect(.degrees(-90))
                    }
                    .frame(width: 11, height: 11)
                    .accessibilityLabel(facts.progress.formatted(.percent.precision(.fractionLength(0))) + " complete")
                }
                // The first word is the source, which gives way when the line is short of room.
                Text(word).truncationMode(index == 0 ? .middle : .tail).layoutPriority(index == 0 ? 0 : 1)
                if index == 0, !narrow, !facts.live, !entry.preview, let author = entry.readable?.author, !author.isEmpty {
                    Text("·").foregroundStyle(colors.faint).accessibilityHidden(true)
                    Text(author).foregroundStyle(colors.faint)
                }
            }
            if let working = facts.working { ProgressView().controlSize(.mini).accessibilityLabel(working) }
            ForEach(facts.marks, id: \.symbol) { mark in
                Image(systemName: mark.symbol).foregroundStyle(colors.faint).accessibilityLabel(mark.label)
            }
        }
        .lineLimit(separateSource ? 2 : 1)
    }
}

/// A row's picture. Its place is held while it loads, and given up if there turns out to be none.
private struct RowPicture: View {
    let url: URL
    let library: Library
    let narrow: Bool
    @State private var loaded: Library.Picture?
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: min(style.radius, 8))
        let size = narrow ? CGSize(width: 96, height: 68) : CGSize(width: 124, height: 86)
        Group {
            switch loaded ?? library.cachedPicture(url) {
            case .none: EmptyView()
            case .waiting: colors.sunken.frame(width: size.width, height: size.height).clipShape(shape)
            case .ready(let image):
                // Fit the whole picture and draw the rule around its edges inside the reserved space.
                Image(uiImage: image).resizable().scaledToFit()
                    .background(colors.sunken)
                    .clipShape(shape)
                    .overlay(shape.strokeBorder(colors.strongLine, lineWidth: 0.5))
                    .frame(width: size.width, height: size.height, alignment: .trailing)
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
