import ImageIO
import SwiftUI
import UIKit

/// The reader's size and spacing also apply to threads and pages waiting to sync.
struct ReaderTypography: DynamicProperty {
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readerSpacing") private var spacing = "Normal"
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @ScaledMetric private var scale = 1.0

    private var leading: CGFloat { spacing == "Tight" ? 0.2 : spacing == "Loose" ? 0.48 : 0.31 }
    private var points: CGFloat { CGFloat(size) * scale }
    var design: Font.Design { style.design(typeface) }
    var radius: CGFloat { style.radius }
    var font: Font { .system(size: points, design: design) }
    var lineSpacing: CGFloat { points * leading }
    var paragraphSpacing: CGFloat { CGFloat(size) * leading / 0.31 }

    func heading(_ level: Int) -> Font {
        .system(size: points * (level == 1 ? 1.54 : level == 2 ? 1.3 : 1.12), weight: .bold, design: design)
    }
}

struct ReaderView<Actions: View>: View {
    let library: Library
    let entry: Entry
    let previous: Bool
    @ViewBuilder let actions: () -> Actions
    private var typography = ReaderTypography()
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @Environment(\.pageColors) private var colors
    @State private var blocks = [ArticleBlock]()
    @State private var sections = [ArticleSection]()
    @State private var notes = [ArticleBlock]()
    @State private var selectedNote: ArticleBlock?
    @State private var nestedCitation: String?
    private var citations: [ArticleBlock] { notes.filter { $0.noteKey?.hasPrefix("s") == false } }
    @State private var position: Int?
    @State private var atEnd = false
    @State private var loaded = false
    @State private var problem: String?
    @State private var attempt = 0
    @State private var publisher = false
    @State private var expanded = false
    @State private var openFailed = false
    @State private var progress = ReadingProgress()
    @State private var listening = ListenRequest()

    init(library: Library, entry: Entry, previous: Bool = false, @ViewBuilder actions: @escaping () -> Actions) {
        self.library = library
        self.entry = entry
        self.previous = previous
        self.actions = actions
        // An article read or listed recently opens complete, at the reader's place.
        if let id = entry.readable?.id, let blocks = library.layout(id) {
            let body = Array(blocks.prefix { $0.noteKey == nil })
            _blocks = State(initialValue: body)
            _sections = State(initialValue: ArticleSection.contents(blocks))
            _notes = State(initialValue: blocks.filter { $0.noteKey != nil })
            _loaded = State(initialValue: true)
            if !entry.preview, let place = library.places[id], place.fraction < 1 {
                _position = State(initialValue: body.restoredPosition(place.block))
            }
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: typography.paragraphSpacing) {
                header.id(-1)
                if entry.preview {
                    previewCard
                }
                if let problem {
                    Text(problem).foregroundStyle(colors.muted).font(.callout)
                    Button("Try again", systemImage: "arrow.clockwise") {
                        if library.offline { Task { await library.refresh(retryDownloads: true) } }
                        else { attempt += 1 }
                    }.buttonStyle(.bordered)
                } else if entry.readable == nil {
                    unavailable
                } else if !loaded {
                    ProgressView().frame(maxWidth: .infinity)
                } else if !entry.preview {
                    ForEach(blocks) { block in
                        render(block).id(block.id)
                    }
                    if !citations.isEmpty {
                        DisclosureGroup("Notes (\(citations.count))") {
                            VStack(alignment: .leading, spacing: 16) {
                                ForEach(citations) { note in
                                    HStack(alignment: .firstTextBaseline) {
                                        Text((note.noteKey ?? "") + ".").font(Keep.meta).foregroundStyle(colors.muted)
                                        render(note)
                                    }
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 12)
                        }
                        .font(.callout.weight(.medium))
                    }
                    HStack(spacing: 14) {
                        Hairline()
                        Image(systemName: "bookmark").font(.footnote).foregroundStyle(colors.faint)
                        Hairline()
                    }.frame(maxWidth: .infinity).padding(.top, 8)
                        .id(blocks.endPosition)
                }
            }
            .scrollTargetLayout()
            .onGeometryChange(for: Bool.self) { proxy in
                guard let viewport = proxy.bounds(of: .scrollView) else { return false }
                return viewport.maxY >= proxy.size.height
            } action: { atEnd = $0 }
            .onGeometryChange(for: Double.self) { proxy in
                guard let viewport = proxy.bounds(of: .scrollView) else { return 0 }
                let room = proxy.size.height - viewport.height
                guard room > 0 else { return 1 }
                let fraction = Double(min(max(viewport.minY / room, 0), 1))
                return (fraction * 300).rounded() / 300
            } action: { progress.fraction = $0 }
            .foregroundStyle(colors.readerInk, colors.muted)
            .textSelection(.enabled)
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .tint(colors.accent)
        .scrollPosition(id: $position, anchor: .top)
        .background(colors.page.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
            ReaderBar {
                if !entry.preview { ArticleContentsButton(sections: sections, position: $position) }
                ReadingStyleButton()
                Menu {
                    // Only while there is more to get: a copy taken for a preview, or none at all.
                    if canSignIn, entry.preview || entry.failed {
                        signIn
                        Divider()
                    }
                    actions()
                } label: { BarIcon("ellipsis") }.accessibilityLabel("Article actions")
            }
            .overlay(alignment: .bottom) {
                if loaded && !entry.preview { ProgressLine(progress: progress, color: colors.accent) }
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            guard url.scheme == "url-keep-note" else { return .systemAction }
            guard let note = notes.first(where: { $0.noteKey == url.path }) else {
                return .discarded
            }
            selectedNote = note
            return .handled
        })
        .sheet(item: $selectedNote, onDismiss: { nestedCitation = nil }) { note in
            NavigationStack {
                notePage(note)
                    .navigationDestination(item: $nestedCitation) { key in
                        if let citation = citations.first(where: { $0.noteKey == key }) { notePage(citation) }
                    }
            }
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == "url-keep-note" else { return .systemAction }
                nestedCitation = url.path
                return .handled
            })
            .tint(colors.accent)
            .preferredColorScheme(scheme)
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $publisher) {
            PublisherView(library: library, entry: entry)
                .tint(colors.accent)
                .preferredColorScheme(scheme)
        }
        .safeAreaInset(edge: .bottom) {
            if library.player.entry?.id == entry.id { PlaybackView(player: library.player) }
        }
        .task(id: attempt) { await read() }
        // The header is lazy. Scrolling it offscreen must not cancel Generate and play.
        .task(id: listening.requested) { await listening.run(entry, in: library) }
        .onChange(of: library.player.playing) {
            if library.player.playing, library.player.entry?.id != entry.id { listening.requested = false }
        }
        .onChange(of: library.syncProblem) {
            if library.syncProblem == nil, problem != nil, !loaded { attempt += 1 }
        }
        .onDisappear { listening.requested = false; savePlace() }
        .onChange(of: phase) { if phase != .active { savePlace() } }
    }

    private func notePage(_ note: ArticleBlock) -> some View {
        let key = note.noteKey ?? ""
        return ScrollView {
            render(note)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(24)
        }
        .background(colors.page.ignoresSafeArea())
        .foregroundStyle(colors.readerInk)
        .navigationTitle(key.hasPrefix("s") ? "Details" : "Note \(key)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { DoneButton { selectedNote = nil } }
    }

    @ViewBuilder private var readingDetails: some View {
        if let article = entry.readable {
            let time = entry.preview ? "Possible preview" : "\(entry.minutes) min read"
            if let raw = article.published_date, let date = raw.prefix(10).isoDay {
                Text("\(date.formatted(.dateTime.month(.abbreviated).day().year())) · \(time)")
            } else {
                Text(time)
            }
        }
    }

    // Where it came from, what it is called, who wrote it, and the way to hear it.
    private var header: some View {
        VStack(alignment: .leading, spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    Text(entry.domain)
                    if entry.readable != nil {
                        Text("·").foregroundStyle(colors.faint).accessibilityHidden(true)
                        readingDetails
                    }
                }.fixedSize()
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.domain).lineLimit(2).truncationMode(.middle)
                    readingDetails
                }
            }
            .font(Keep.meta).foregroundStyle(colors.muted)
            ReaderHeadline(title: entry.title, compact: entry.preview).padding(.top, 10)
            if let article = entry.readable {
                if let author = article.author, !author.isEmpty {
                    Text(author).font(.system(.subheadline, weight: .medium))
                        .foregroundStyle(colors.ink).padding(.top, 12)
                }
                if library.fetching.contains(entry.id) { fetching.padding(.top, 12) }
            }
            if previous {
                Label("Previous download · update pending", systemImage: "arrow.triangle.2.circlepath")
                    .font(.footnote).foregroundStyle(colors.muted).padding(.top, 12)
            } else if entry.readable != nil, !entry.preview, library.capabilities.narration {
                ListenStrip(library: library, entry: entry, request: listening).padding(.top, 18)
            } else {
                Hairline().padding(.top, 20)
            }
        }
    }

    // The app has this article's page open, as the reader signed in there, to save the rest.
    private var fetching: some View {
        ProgressView().controlSize(.small).accessibilityLabel("Getting the full article")
    }

    private var canSignIn: Bool { !previous && entry.bookmark.url.scheme?.lowercased() == "https" }

    private var signIn: some View {
        Button { publisher = true } label: {
            Label("Sign in to save full article", systemImage: "person.crop.circle")
                .font(.callout.weight(.medium)).frame(minHeight: 44)
        }
        .accessibilityHint("Opens the publisher inside URL Keep")
    }

    @ViewBuilder private var previewCard: some View {
        let sample = ArticlePreview(blocks)
        let site = entry.bookmark.site_name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let name = site.isEmpty ? entry.domain : site
        if let article = entry.readable?.id {
            if let photo = sample.photo, case let .image(url, alt, size) = photo.kind {
                ArticlePhoto(library: library, article: article, url: url, alt: alt, size: size, cover: true)
            } else if loaded, let raw = entry.bookmark.image_url, let url = URL(string: raw),
                      url.scheme == "https", SharedPage(url) != nil {
                ArticlePhoto(library: library, article: article, url: url, alt: "", size: nil, cover: true)
            }
        }
        if let excerpt = sample.excerpt {
            Text(excerpt.text).font(typography.font).lineSpacing(typography.lineSpacing)
                .lineSpacing(4).fixedSize(horizontal: false, vertical: true)
        }
        VStack(spacing: 4) {
            Button {
                let url = entry.bookmark.url
                Task {
                    openFailed = false
                    if !(await UIApplication.shared.open(url, options: [.universalLinksOnly: true])) {
                        openFailed = !(await UIApplication.shared.open(url))
                    }
                }
            } label: {
                HStack {
                    Text("Read in \(name)").multilineTextAlignment(.leading)
                    Spacer(minLength: 8)
                    Image(systemName: "arrow.up.right")
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                .font(.body.weight(.semibold)).foregroundStyle(colors.onAccent)
                .background(colors.accent, in: RoundedRectangle(cornerRadius: typography.radius))
            }
            .buttonStyle(.plain)
            if openFailed { Text("Couldn’t open the original.").font(.footnote) }
            if canSignIn { signIn }
        }
        if !sample.remaining.isEmpty {
            Hairline()
            DisclosureGroup("More from the saved copy", isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(sample.remaining) { block in render(block) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 14)
            }
            .font(Keep.control.weight(.medium))
        }
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 16) {
            if entry.pending && library.offline {
                Text("The link is saved. Its reader copy will download when you reconnect.")
            } else if entry.pending {
                ProgressView().accessibilityLabel("Preparing the reader")
            } else if entry.failed {
                Text("The link is saved. The site didn’t provide a readable copy.")
                if library.fetching.contains(entry.id) { fetching }
                if canSignIn { signIn }
                Button("Retry reader", systemImage: "arrow.clockwise") {
                    Task { _ = await library.mutate { try await library.api.retry(entry) } }
                }
            } else { Text("This save is a link to the original page.") }
            Link(destination: entry.bookmark.url) { Label("Open original", systemImage: "arrow.up.right.square") }
        }.font(.callout)
    }

    @ViewBuilder private func render(_ block: ArticleBlock) -> some View {
        let text = Text(block.text).lineSpacing(typography.lineSpacing).fixedSize(horizontal: false, vertical: true)
        switch block.kind {
        case .paragraph: text.font(typography.font)
        case .note: text.font(.body).fontDesign(typography.design)
        case .heading(let level):
            text.font(typography.heading(level)).foregroundStyle(colors.ink)
                .padding(.top, 8).accessibilityAddTraits(.isHeader)
        case .caption: text.font(.footnote).foregroundStyle(colors.muted)
        case .quote:
            text.font(typography.font.italic()).foregroundStyle(colors.muted).padding(.leading, 16)
                .overlay(alignment: .leading) { Rectangle().fill(colors.accent).frame(width: 2) }
        case .rule: Hairline(strong: true)
        case .code:
            ScrollView(.horizontal) {
                text.font(.callout.monospaced()).fixedSize().padding(14)
            }.background(colors.sunken, in: RoundedRectangle(cornerRadius: typography.radius))
        case .image(let url, let alt, let size):
            if let article = entry.readable?.id {
                ArticlePhoto(library: library, article: article, url: url, alt: alt, size: size)
            }
        }
    }

    private func read() async {
        guard let article = entry.readable, !loaded else { return }
        problem = nil
        do {
            if try await library.queueOfflineRead(entry) {
                problem = "This copy will download when you reconnect."
                return
            }
            let parsed = try await library.blocks(entry)
            try Task.checkCancellation()
            blocks = Array(parsed.prefix { $0.noteKey == nil })
            sections = ArticleSection.contents(blocks)
            notes = parsed.filter { $0.noteKey != nil }
            if !entry.preview, let place = library.places[article.id], place.fraction < 1 {
                position = blocks.restoredPosition(place.block)
            }
            loaded = true
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch let error as URLError {
            do {
                if try await library.queueOfflineRead(entry, after: error) {
                    problem = "This copy will download when you reconnect."
                } else { problem = "Couldn’t open this copy. Try again." }
            } catch { if !Task.isCancelled { problem = error.localizedDescription } }
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }

    private func savePlace() {
        guard !entry.preview, loaded, let id = entry.readable?.id, !blocks.isEmpty else { return }
        let place = ReadingPlace(block: position ?? -1, count: blocks.endPosition, atEnd: atEnd)
        if place.fraction == 0, library.places[id]?.fraction == 1 { return }
        library.remember(place, articleID: id)
    }
}

struct ReaderHeadline: View {
    let title: String
    var compact = false
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @Environment(\.pageColors) private var colors

    var body: some View {
        Text(title)
            .font(.system(compact ? .title2 : .title, design: style.design(typeface), weight: .bold))
            .tracking(-0.5).foregroundStyle(colors.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }
}

struct ReadingStyleButton: View {
    @Environment(\.colorScheme) private var scheme
    @State private var preferences = false

    var body: some View {
        Button { preferences = true } label: { BarIcon("textformat.size") }
            .accessibilityLabel("Reading style")
            .sheet(isPresented: $preferences) {
                ReaderPreferencesSheet().preferredColorScheme(scheme)
            }
    }
}

struct ArticleContentsButton: View {
    let sections: [ArticleSection]
    @Binding var position: Int?
    @Environment(\.colorScheme) private var scheme
    @State private var showingContents = false

    var body: some View {
        if sections.count > 1 {
            Button { showingContents = true } label: { BarIcon("list.bullet") }
                .accessibilityLabel("Contents")
                .sheet(isPresented: $showingContents) {
                    let current = sections.last { $0.id <= (position ?? -1) }?.id ?? -1
                    ReaderContents(title: "Contents", sections: sections, start: -1, current: current) { position = $0 }
                        .preferredColorScheme(scheme)
                }
        }
    }
}

/// One contents sheet for articles, thread posts and sections within posts.
struct ReaderContents<ID: Hashable>: View {
    let title: String
    let sections: [ReaderSection<ID>]
    let start: ID
    let current: ID
    let jump: (ID) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let firstLevel = sections.map(\.level).min() ?? 2
        NavigationStack {
            ScrollViewReader { proxy in
                List {
                    item(start) {
                        Image(systemName: "arrow.up.to.line").accessibilityHidden(true)
                        Text("Start")
                    }.id(start)
                    ForEach(sections) { section in
                        item(section.id) {
                            if let number = section.number {
                                Text(String(format: "%02d", number)).font(Keep.meta)
                                    .foregroundStyle(colors.faint).accessibilityHidden(true)
                            }
                            Text(section.title).lineLimit(3).padding(.leading, section.level > firstLevel ? 14 : 0)
                            if section.saved { Image(systemName: "bookmark.fill").accessibilityLabel("Saved post") }
                        }
                    }
                }
                .readingForm()
                .onAppear {
                    if current != start { proxy.scrollTo(current, anchor: .center) }
                }
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar { DoneButton { dismiss() } }
        }
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
    }

    private func item<Label: View>(_ id: ID, @ViewBuilder label: () -> Label) -> some View {
        Button {
            jump(id)
            dismiss()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                label()
                Spacer(minLength: 0)
                if id == current { Image(systemName: "checkmark").accessibilityHidden(true) }
            }
            .font(.system(.body, weight: id == current ? .semibold : .regular))
            .foregroundStyle(id == current ? colors.accent : colors.ink)
        }
        .accessibilityAddTraits(id == current ? .isSelected : [])
        .card(colors)
    }
}

@Observable final class ReadingProgress {
    var fraction = 0.0
}

/// A button felt under the finger when it is tapped: firmer for play and pause, lighter for the rest.
/// The system leaves it out when System Haptics is off.
struct TapButton<Label: View>: View {
    var weight: SensoryFeedback.Weight = .light
    let action: () -> Void
    @ViewBuilder let label: () -> Label
    @State private var taps = 0

    var body: some View {
        Button(action: { taps += 1; action() }, label: label)
            .keepFeedback(.impact(weight: weight), trigger: taps)
    }
}

/// A control in a bar across the top of a screen, drawn flat on the page.
struct BarIcon: View {
    private let name: String

    init(_ name: String) { self.name = name }

    var body: some View {
        Image(systemName: name).font(.system(size: 20, weight: .medium)).frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }
}

/// The bar over a reader. It is the app's own in place of the system's, so the way back and the
/// reader's controls look like the library's.
struct ReaderBar<Middle: View, Actions: View>: View {
    private let middle: Middle
    private let actions: Actions
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors

    init(@ViewBuilder middle: () -> Middle, @ViewBuilder actions: () -> Actions) {
        self.middle = middle()
        self.actions = actions()
    }

    var body: some View {
        HStack(spacing: 0) {
            Button { dismiss() } label: { BarIcon("chevron.left") }.accessibilityLabel("Back")
            Spacer(minLength: 0)
            actions
        }
        .overlay { middle }
        .tint(colors.ink)
        .frame(maxWidth: 720).padding(.horizontal, 9).frame(maxWidth: .infinity, minHeight: 50)
        .background(colors.page.ignoresSafeArea(edges: .top))
        .background { SwipeBack().frame(width: 0, height: 0).accessibilityHidden(true) }
    }
}

extension ReaderBar where Middle == EmptyView {
    init(@ViewBuilder actions: () -> Actions) { self.init(middle: { EmptyView() }, actions: actions) }
}

/// UIKit refuses the swipe back while the system's bar is hidden. Under a reader's own bar the
/// stack is told to allow it whenever there is a screen to go back to.
private struct SwipeBack: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {}

    final class Controller: UIViewController {
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            navigationController?.interactivePopGestureRecognizer?.delegate = Allow.shared
            if #available(iOS 26.0, *) {
                navigationController?.interactiveContentPopGestureRecognizer?.delegate = Allow.shared
            }
        }
    }

    // One for the whole app, because a recognizer holds its delegate weakly.
    @MainActor final class Allow: NSObject, UIGestureRecognizerDelegate {
        static let shared = Allow()

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            ((recognizer.view?.next as? UINavigationController)?.viewControllers.count ?? 0) > 1
        }
    }
}

// How far through the article the reader is. Only this line redraws while scrolling.
struct ProgressLine: View {
    let progress: ReadingProgress
    let color: Color

    var body: some View {
        GeometryReader { proxy in
            Rectangle().fill(color.opacity(0.55)).frame(width: proxy.size.width * progress.fraction, height: 2)
        }
        .frame(height: 2).allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct ArticlePhoto: View {
    let library: Library
    let article: String
    let url: URL
    let alt: String
    let size: CGSize?
    var cover = false
    @State private var image: UIImage?
    @State private var failed = false
    @State private var zoomed = false
    private struct PhotoRequest: Equatable {
        let url: URL
        let online: Bool
    }
    @State private var displayed: URL?

    var body: some View {
        Group {
            if let image {
                Button { zoomed = true } label: {
                    if cover {
                        Color.clear.aspectRatio(16 / 9, contentMode: .fit)
                            .overlay { Image(uiImage: image).resizable().scaledToFill() }.clipped()
                    } else {
                        Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: image.size.width)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(alt.isEmpty ? "Photo" : alt)
                .accessibilityHint("Opens the photo full screen")
            } else if failed {
                if alt.isEmpty { Color.clear.frame(height: 1) }
                else { Label(alt, systemImage: "photo").font(.footnote).foregroundStyle(.secondary) }
            } else {
                // Hold the photo's place so the text doesn't jump when it arrives.
                Rectangle().fill(.quaternary)
                    .aspectRatio(cover ? 16 / 9 : size.map { $0.width / $0.height } ?? 3 / 2, contentMode: .fit)
                    .frame(maxWidth: size?.width)
                    .accessibilityHidden(true)
            }
        }
        .task(id: PhotoRequest(url: url, online: !library.offline)) {
            guard displayed != url else { return }
            image = nil
            failed = false
            do {
                let data = try await library.photo(url, article: article)
                let screen = UIScreen.main.nativeBounds
                guard let decoded = await downsample(data, side: max(screen.width, screen.height)) else {
                    throw KeepError.unavailable
                }
                try Task.checkCancellation()
                displayed = url
                image = decoded
            } catch { if !Task.isCancelled { failed = true } }
        }
        .fullScreenCover(isPresented: $zoomed) {
            if let image { PhotoViewer(image: image, alt: alt) }
        }
    }
}

// Decodes a photo no larger than the screen can show, so an original never sits in memory at
// full size. The same picture serves the page and the full-screen viewer.
func downsample(_ data: Data, side: CGFloat) async -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
        return nil
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
}

struct PhotoViewer: View {
    let image: UIImage
    let alt: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZoomingImage(image: image)
            .ignoresSafeArea()
            .background(Color.black)
            .accessibilityLabel(alt.isEmpty ? "Photo" : alt)
            .overlay(alignment: .topTrailing) {
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.system(size: 17, weight: .semibold))
                        .frame(width: 44, height: 44).background(.ultraThinMaterial, in: Circle())
                }
                .tint(.white).padding(16).accessibilityLabel("Close photo")
            }
            .statusBarHidden()
    }
}

// Pinch or double-tap to zoom, as in Photos.
private struct ZoomingImage: UIViewRepresentable {
    let image: UIImage

    final class Canvas: UIScrollView, UIScrollViewDelegate {
        let photo = UIImageView()

        override func layoutSubviews() {
            super.layoutSubviews()
            if zoomScale == 1 {
                photo.frame = bounds
                contentSize = bounds.size
            }
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }

        @objc func toggle(_ tap: UITapGestureRecognizer) {
            if zoomScale > 1 { return setZoomScale(1, animated: true) }
            let point = tap.location(in: photo)
            zoom(to: CGRect(x: point.x - bounds.width / 6, y: point.y - bounds.height / 6,
                            width: bounds.width / 3, height: bounds.height / 3), animated: true)
        }
    }

    func makeUIView(context: Context) -> Canvas {
        let canvas = Canvas()
        canvas.delegate = canvas
        canvas.maximumZoomScale = 5
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.photo.image = image
        canvas.photo.contentMode = .scaleAspectFit
        canvas.addSubview(canvas.photo)
        let tap = UITapGestureRecognizer(target: canvas, action: #selector(Canvas.toggle(_:)))
        tap.numberOfTapsRequired = 2
        canvas.addGestureRecognizer(tap)
        return canvas
    }

    func updateUIView(_ canvas: Canvas, context: Context) {}
}

private extension Substring {
    var isoDay: Date? {
        try? Date(String(self), strategy: Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
    }
}

// The reader keeps the explanation by Listen. When the button is offscreen,
// show the same message briefly without moving the reader's place.
struct AudioIssueView: View {
    let issue: AudioIssue
    let dismiss: () -> Void
    @Environment(\.pageColors) private var colors
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.circle").accessibilityHidden(true)
                Text(issue.stage.title).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.subheadline.weight(.medium))
                        .frame(width: 44, height: 44, alignment: .trailing).contentShape(Rectangle())
                }.accessibilityLabel("Dismiss audio error").tint(colors.muted)
            }.font(Keep.control)
            Text(issue.reason.localizedDescription).font(Keep.meta)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { code.fixedSize(); Spacer(minLength: 0); copyButton.fixedSize() }
                VStack(alignment: .leading, spacing: 0) { code.padding(.top, 8); copyButton }
            }
        }
        .foregroundStyle(colors.ink)
        .textSelection(.disabled)
    }

    private var code: some View {
        Text(issue.code).font(.system(.caption, design: .monospaced)).foregroundStyle(colors.muted)
            .textSelection(.enabled)
    }

    private var copyButton: some View {
        TapButton {
            UIPasteboard.general.string = issue.details
            copied = true
        } label: {
            Label(copied ? "Copied" : "Copy details", systemImage: copied ? "checkmark" : "doc.on.doc")
                .font(Keep.meta).frame(minHeight: 44).contentShape(Rectangle())
        }
        .tint(colors.accent)
        .task(id: copied) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)); copied = false } catch {}
        }
    }
}

// The way to hear an article, on a strip of its own between two lines.
private struct ListenStrip: View {
    let library: Library
    let entry: Entry
    let request: ListenRequest
    @Environment(\.pageColors) private var colors
    @State private var confirm = false

    private var issue: AudioIssue? { library.audioIssue(for: entry) }
    private var retry: Bool { issue?.retry == true }

    private var downloaded: Bool {
        entry.narration.map { library.recordings.contains($0.id) } ?? false
    }

    private var pending: Bool {
        entry.narration == nil && entry.readable.map { library.pendingAudio.contains($0.id) } == true
    }

    // The recording in the player is this article's.
    private var current: Bool { library.player.entry?.id == entry.id }
    // Asked for, and still being made or fetched.
    private var waiting: Bool { request.requested && !current }

    private var label: String {
        if current { return library.player.playing ? "Pause" : "Resume" }
        if waiting { return entry.narration == nil ? "Preparing audio…" : downloaded ? "Starting…" : "Downloading audio…" }
        if pending { return "Check audio" }
        return retry ? "Retry narration" : "Listen"
    }

    private var hint: String {
        if downloaded { return "Plays offline" }
        if pending || (entry.narration != nil && !retry) { return "Downloads and plays audio when ready" }
        return "Asks before generating audio"
    }

    private var listenLabel: some View {
        HStack(spacing: 11) {
            ZStack {
                if waiting { ProgressView().controlSize(.small).tint(colors.onAccent) }
                else if !current && (pending || retry) {
                    Image(systemName: pending ? "clock" : "arrow.clockwise").font(.system(size: 13, weight: .bold))
                } else {
                    PlaySymbol(playing: current && library.player.playing, size: 16)
                }
            }
            .foregroundStyle(colors.onAccent).frame(width: 34, height: 34)
            .background(colors.accent, in: Circle())
            Text(label).font(Keep.control).foregroundStyle(colors.ink)
            if let minutes = entry.narration?.minutes, !current, !waiting {
                Text("\(minutes) min").font(Keep.meta).foregroundStyle(colors.muted)
            }
        }.frame(maxWidth: .infinity, minHeight: 62, alignment: .leading).contentShape(Rectangle())
    }

    var body: some View {
        let player = library.player
        VStack(alignment: .leading, spacing: 0) {
            Hairline()
            HStack(spacing: 10) {
                if waiting {
                    listenLabel.accessibilityElement(children: .ignore).accessibilityLabel(label)
                } else {
                    TapButton(weight: .medium) {
                        if current { player.toggle() }
                        else if library.offline && !downloaded {
                            let stage: AudioIssue.Stage = pending ? .check : entry.narration == nil ? .generate : .download
                            library.reportAudio(AudioIssue(stage, NarrationError.offline, retry: retry), for: entry)
                        }
                        else if (entry.narration == nil || retry) && !pending { confirm = true }
                        else { request.requested = true }
                    } label: { listenLabel }
                    .buttonStyle(.plain)
                    .accessibilityLabel(label)
                    .accessibilityValue(current ? "" : entry.narration.map { "\($0.minutes) minutes" } ?? "")
                    .accessibilityHint(current ? "" : hint)
                }
                if waiting {
                    Button { request.requested = false } label: {
                        Image(systemName: "xmark").font(.system(size: 14, weight: .medium))
                            .frame(width: 44, height: 44, alignment: .trailing).contentShape(Rectangle())
                    }
                    .tint(colors.faint).accessibilityLabel("Cancel playback")
                    .accessibilityHint("The recording will still be saved for offline listening")
                } else if current {
                    SoundBars(playing: player.playing, size: 12).tint(colors.accent)
                    TimeRemaining(player: player).font(Keep.meta).foregroundStyle(colors.accent)
                } else if entry.narration != nil {
                    Image(systemName: downloaded ? "checkmark.icloud" : "icloud.and.arrow.down")
                        .font(.subheadline).foregroundStyle(colors.faint)
                        .accessibilityLabel(downloaded ? "Available offline" : "Not downloaded")
                }
            }
            Hairline()
            if let issue, !waiting {
                AudioIssueView(issue: issue) { library.clearAudioIssue(for: entry) }
                    .id(issue.id)
                Hairline()
            } else if pending {
                Text(waiting ? "Audio will start here when it’s ready. If you leave, it will download for later."
                             : "Your recording will download when it’s ready.")
                    .font(Keep.meta).foregroundStyle(colors.muted).padding(.top, 10)
            }
        }
        .onGeometryChange(for: Bool.self) { proxy in
            guard let viewport = proxy.bounds(of: .scrollView) else { return false }
            return viewport.contains(CGPoint(x: proxy.size.width / 2, y: proxy.size.height / 2))
        } action: { visible in
            if visible { library.visibleListenID = entry.readable?.id }
            else if library.visibleListenID == entry.readable?.id { library.visibleListenID = nil }
        }
        .onDisappear {
            if library.visibleListenID == entry.readable?.id { library.visibleListenID = nil }
        }
        .confirmationDialog("Generate audio?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Generate and play") { request.requested = true }
        } message: { Text("Your server will send this article to its narration provider. The recording will be saved on this iPhone.") }
    }
}

/// The arrow is drawn around the same center as the number. Only the arrow turns.
private struct SkipArrow: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.addArc(center: CGPoint(x: 12, y: 12), radius: 9,
                    startAngle: .degrees(-45), endAngle: .degrees(270), clockwise: false)
        path.addLine(to: CGPoint(x: 14, y: 3))
        path.move(to: CGPoint(x: 11.5, y: 0.5))
        path.addLine(to: CGPoint(x: 14, y: 3))
        path.addLine(to: CGPoint(x: 11.5, y: 5.5))
        return path.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
    }
}

private struct SkipButton: View {
    let player: Narration
    let forward: Bool
    let compact: Bool
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var turns = 0

    var body: some View {
        let direction = forward ? 1 : -1
        let diameter: CGFloat = compact ? 25 : 28
        let seconds = Int(Narration.skip)
        TapButton {
            turns += direction
            player.seek(player.elapsed + Double(direction) * Narration.skip)
        } label: {
            ZStack {
                SkipArrow()
                    .stroke(style: StrokeStyle(lineWidth: diameter * 0.075, lineCap: .round, lineJoin: .round))
                    .frame(width: diameter, height: diameter)
                    .scaleEffect(x: CGFloat(direction), y: 1)
                    .rotationEffect(.degrees(360 * Double(turns)))
                    .animation(still ? nil : .timingCurve(0.28, 0.02, 0.16, 1, duration: 0.31), value: turns)
                Text(String(seconds)).font(.system(size: compact ? 9 : 10, weight: .bold)).tracking(-0.2)
            }
            .frame(width: compact ? 44 : 48, height: 46).contentShape(Rectangle())
        }
        .accessibilityLabel(forward ? "Forward \(seconds) seconds" : "Back \(seconds) seconds")
    }
}

/// Both halves share an edge at rest and separate into two bars during playback.
private struct PlayGlyph: Shape {
    var amount: CGFloat
    var animatableData: CGFloat {
        get { amount }
        set { amount = newValue }
    }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        func half(_ left: CGFloat, _ top: CGFloat, _ right: CGFloat, _ tip: CGFloat, bar: CGFloat) {
            let x1 = left + (bar - left) * amount
            let x2 = right + (bar + 3 - right) * amount
            let y1 = top + (3 - top) * amount
            let y2 = tip + (3 - tip) * amount
            path.move(to: CGPoint(x: x1, y: y1))
            path.addLine(to: CGPoint(x: x2, y: y2))
            path.addLine(to: CGPoint(x: x2, y: 20 - y2))
            path.addLine(to: CGPoint(x: x1, y: 20 - y1))
            path.closeSubpath()
        }
        half(5, 3, 11, 6.36, bar: 4)
        half(11, 6.36, 17.5, 10, bar: 13)
        return path.applying(CGAffineTransform(scaleX: rect.width / 20, y: rect.height / 20))
    }
}

private struct PlaySymbol: View {
    let playing: Bool
    var size: CGFloat = 20
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        PlayGlyph(amount: playing ? 1 : 0)
            .fill().stroke(.foreground, style: StrokeStyle(lineWidth: size / 10, lineJoin: .round))
            .frame(width: size, height: size)
            .animation(still ? nil : .timingCurve(0.2, 0, 0, 1, duration: 0.18), value: playing)
    }
}

struct TimeRemaining: View {
    let player: Narration

    var body: some View {
        let left = player.duration - player.elapsed
        Text("−\(left.playbackTime)")
            .lineLimit(1).minimumScaleFactor(0.7)
            .accessibilityLabel("Time remaining")
            .accessibilityValue(left.spokenTime)
    }
}

/// Shared by the reader and the floating player over the library.
struct PlaybackControls: View {
    let player: Narration
    var compact = false
    @Environment(\.pageColors) private var colors

    var body: some View {
        let diameter: CGFloat = compact ? 38 : 46
        HStack(spacing: compact ? 0 : 8) {
            SkipButton(player: player, forward: false, compact: compact)
            TapButton(weight: .medium) { player.toggle() } label: {
                PlaySymbol(playing: player.playing, size: compact ? 18 : 20)
                    .foregroundStyle(colors.onAccent)
                    .frame(width: diameter, height: diameter).background(colors.accent, in: Circle())
                    .frame(width: 46, height: 46).contentShape(Rectangle())
            }.accessibilityLabel(player.playing ? "Pause" : "Play")
            SkipButton(player: player, forward: true, compact: compact)
        }
        .foregroundStyle(colors.ink)
        .buttonStyle(.plain)
    }
}

/// A common surface and safe-area inset for both players.
struct PlayerPanel: ViewModifier {
    @Environment(\.pageColors) private var colors
    @Environment(\.colorScheme) private var scheme
    @AppStorage("readingStyle") private var style = ReadingStyle.standard

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: style.panelRadius)
        content
            .frame(maxWidth: 740)
            .background(colors.raised)
            .clipShape(shape)
            .overlay(shape.strokeBorder(colors.strongLine, lineWidth: 0.5))
            .shadow(color: .black.opacity(scheme == .dark ? 0.32 : 0.12), radius: 14, y: 5)
            .padding(.horizontal, 10).padding(.top, 16).padding(.bottom, 6)
            .frame(maxWidth: .infinity)
            .background {
                LinearGradient(colors: [colors.page.opacity(0), colors.page], startPoint: .top, endPoint: .center)
                    .ignoresSafeArea().allowsHitTesting(false)
            }
    }
}

// The full controls, docked under the article while its recording is in the player.
private struct PlaybackView: View {
    let player: Narration
    @Environment(\.pageColors) private var colors

    var body: some View {
        VStack(spacing: 2) {
            Scrubber(player: player)
            // Equal space on either side keeps play centered at every speed.
            HStack(spacing: 0) {
                Menu {
                    ForEach(Narration.rates, id: \.self) { rate in
                        Button {
                            player.rate = rate
                        } label: {
                            if player.rate == rate {
                                Label("\(rate.formatted())×", systemImage: "checkmark")
                            } else {
                                Text("\(rate.formatted())×")
                            }
                        }
                    }
                } label: {
                    Text("\(player.rate.formatted())×").font(Keep.control)
                        .lineLimit(1).minimumScaleFactor(0.75)
                        .frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .accessibilityLabel("Playback speed")
                .accessibilityValue("\(player.rate.formatted())×")
                .frame(maxWidth: .infinity, alignment: .leading)
                .tint(colors.muted)
                PlaybackControls(player: player)
                Button { player.stop() } label: {
                    Image(systemName: "xmark").font(.system(size: 16, weight: .medium))
                        .frame(width: 44, height: 44, alignment: .trailing).contentShape(Rectangle())
                }.accessibilityLabel("Close player")
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .tint(colors.faint)
            }.font(.system(size: 21, weight: .medium))
        }.padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 10)
            .modifier(PlayerPanel())
    }
}

// The place in a recording and the way to move it: a thin line with a dot on it, as on the web.
// A tap on the track jumps to that time. Grabbing the dot keeps its offset under the finger.
private struct Scrubber: View {
    let player: Narration
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.pageColors) private var colors
    // Where the drag began and where it has reached, in seconds.
    @State private var from: Double?
    @State private var to: Double?
    // Goes back to false by itself when the system takes a drag away, which reports no end.
    @GestureState private var held = false

    private static let dot: CGFloat = 14

    var body: some View {
        let length = max(1, player.duration)
        let shown = min(length, max(0, to ?? player.elapsed))
        HStack(spacing: 10) {
            // As wide as the full length, so the line keeps its place as the minutes grow.
            Text(player.duration.playbackTime).hidden().overlay(alignment: .leading) {
                Text(shown.playbackTime).foregroundStyle(to == nil ? colors.muted : colors.ink)
            }
            GeometryReader { proxy in
                let travel = max(1, proxy.size.width - Self.dot)
                ZStack(alignment: .leading) {
                    Capsule().fill(colors.strongLine).frame(height: 2)
                    Capsule().fill(colors.accent).frame(width: Self.dot / 2 + travel * shown / length, height: 2)
                    // The ring is the player's own colour, so the line stops short of the dot.
                    Circle().fill(colors.accent).overlay(Circle().strokeBorder(colors.raised, lineWidth: 2))
                        .frame(width: Self.dot, height: Self.dot)
                        .scaleEffect(held ? 1.35 : 1)
                        .animation(still ? nil : .easeOut(duration: 0.14), value: held)
                        .offset(x: travel * shown / length)
                }
                .frame(maxHeight: .infinity).contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .updating($held) { _, held, _ in held = true }
                        .onChanged { drag in
                            let at = (drag.startLocation.x - Self.dot / 2) / travel * length
                            let onThumb = abs(at - player.elapsed) / length * travel <= Self.dot
                            let start = from ?? (onThumb ? player.elapsed : at)
                            from = start
                            to = min(length, max(0, start + drag.translation.width / travel * length))
                        }
                        .onEnded { _ in
                            if let to { player.seek(to) }
                        }
                )
            }
            // As tall as a finger needs, without making the player any taller.
            .frame(minWidth: 76).frame(height: 44).padding(.vertical, -7)
            Text(player.duration.playbackTime).foregroundStyle(colors.muted)
        }
        .font(Keep.meta).lineLimit(1).minimumScaleFactor(0.6)
        .onChange(of: held) {
            // A gesture interrupted by the system should leave playback alone.
            if !held {
                from = nil
                to = nil
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Playback position")
        .accessibilityValue("\(shown.spokenTime) of \(player.duration.spokenTime)")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: player.seek(player.elapsed + Narration.skip)
            case .decrement: player.seek(player.elapsed - Narration.skip)
            @unknown default: break
            }
        }
    }

}
