import ImageIO
import SwiftUI
import UIKit

struct ReaderView<Actions: View>: View {
    let library: Library
    let entry: Entry
    @ViewBuilder let actions: () -> Actions
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readerSpacing") private var spacing = "Normal"
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @ScaledMetric private var scale = 1.0
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @Environment(\.pageColors) private var colors
    @State private var blocks = [ArticleBlock]()
    @State private var notes = [ArticleBlock]()
    @State private var selectedNote: ArticleBlock?
    @State private var nestedCitation: String?
    private var citations: [ArticleBlock] { notes.filter { $0.noteKey?.hasPrefix("s") == false } }
    @State private var position: Int?
    @State private var atEnd = false
    @State private var loaded = false
    @State private var problem: String?
    @State private var attempt = 0
    @State private var preferences = false
    @State private var publisher = false
    @State private var expanded = false
    @State private var openFailed = false
    @State private var progress = ReadingProgress()

    init(library: Library, entry: Entry, @ViewBuilder actions: @escaping () -> Actions) {
        self.library = library
        self.entry = entry
        self.actions = actions
        // An article read or listed recently opens complete, at the reader's place.
        if let id = entry.readable?.id, let blocks = library.layout(id) {
            _blocks = State(initialValue: Array(blocks.prefix { $0.noteKey == nil }))
            _notes = State(initialValue: blocks.filter { $0.noteKey != nil })
            _loaded = State(initialValue: true)
            if !entry.preview, let place = library.places[id], place.block >= 0, place.block < blocks.prefix(while: { $0.noteKey == nil }).count {
                _position = State(initialValue: place.block)
            }
        }
    }

    private var leading: CGFloat { spacing == "Tight" ? 0.2 : spacing == "Loose" ? 0.48 : 0.31 }

    private var font: Font {
        .system(size: CGFloat(size) * scale, design: style.design(typeface))
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 19 * leading / 0.31) {
                header.id(-1)
                if entry.preview {
                    previewCard
                }
                if let problem {
                    Text(problem).foregroundStyle(.secondary).font(.callout)
                    Button("Try again") { attempt += 1 }.buttonStyle(.bordered)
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
                                        Text((note.noteKey ?? "") + ".").font(.footnote.monospaced()).foregroundStyle(colors.muted)
                                        render(note)
                                    }
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 12)
                        }
                        .font(.callout.weight(.medium))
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
            .padding(.horizontal, 22).padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        .scrollPosition(id: $position, anchor: .top)
        .background(colors.page.ignoresSafeArea())
        .overlay(alignment: .top) {
            if loaded && !entry.preview { ProgressLine(progress: progress, color: colors.accent) }
        }
        .toolbarBackground(colors.page, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(entry.domain).font(.footnote.monospaced()).foregroundStyle(colors.ink).lineLimit(1)
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Reading style", systemImage: "textformat.size") { preferences = true }
                Menu {
                    // Only while there is more to get: a copy taken for a preview, or none at all.
                    if canSignIn, entry.preview || entry.failed {
                        signIn
                        Divider()
                    }
                    actions()
                } label: { Image(systemName: "ellipsis") }.accessibilityLabel("Article actions")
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
            .preferredColorScheme(scheme)
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $publisher) {
            PublisherView(library: library, entry: entry)
                .preferredColorScheme(scheme)
        }
        .sheet(isPresented: $preferences) {
            NavigationStack {
                Form { ReaderPreferences().listRowBackground(colors.panel) }
                    .readingForm()
                    .navigationTitle("Reading style").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("Done") { preferences = false } }
            }
            .preferredColorScheme(scheme)
            .presentationDetents([.height(530), .large])
        }
        .safeAreaInset(edge: .bottom) {
            if library.player.entry?.id == entry.id { PlaybackView(player: library.player).tint(colors.audio) }
        }
        .task(id: attempt) { await read() }
        .onDisappear { savePlace() }
        .onChange(of: phase) { if phase != .active { savePlace() } }
    }

    private func notePage(_ note: ArticleBlock) -> some View {
        let key = note.noteKey ?? ""
        return ScrollView {
            render(note)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(22)
        }
        .background(colors.page.ignoresSafeArea())
        .foregroundStyle(colors.readerInk)
        .navigationTitle(key.hasPrefix("s") ? "Details" : "Note \(key)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { selectedNote = nil } }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(entry.title).font(entry.preview ? .title2.bold() : .title.bold()).fontDesign(style.design(typeface))
                .fixedSize(horizontal: false, vertical: true)
            if let article = entry.readable {
                if let author = article.author, !author.isEmpty {
                    Text(author).font(.subheadline.weight(.medium))
                }
                HStack {
                    if entry.preview { Text("Possible preview") }
                    else { Text("\(entry.minutes) min read") }
                    if let raw = article.published_date, let date = raw.prefix(10).isoDay {
                        Text("·")
                        Text(date, format: .dateTime.month(.abbreviated).day().year())
                    }
                }.font(.caption.monospaced()).foregroundStyle(.secondary)
                if library.fetching.contains(entry.id) { fetching }
                if !entry.preview && library.capabilities.narration && library.player.entry?.id != entry.id {
                    ListenButton(library: library, entry: entry).tint(colors.audio)
                }
            }
            Divider().padding(.top, 6)
        }
    }

    // The app has this article's page open, as the reader signed in there, to save the rest.
    private var fetching: some View {
        ProgressView().controlSize(.small).accessibilityLabel("Getting the full article")
    }

    private var canSignIn: Bool { entry.bookmark.url.scheme?.lowercased() == "https" }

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
            Text(excerpt.text).font(.callout).fontDesign(style.design(typeface))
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
                .font(.body.weight(.semibold)).foregroundStyle(colors.page)
                .background(colors.accent, in: RoundedRectangle(cornerRadius: style.radius))
            }
            .buttonStyle(.plain)
            if openFailed { Text("Couldn’t open the original.").font(.footnote) }
            if canSignIn { signIn }
        }
        if !sample.remaining.isEmpty {
            Divider()
            DisclosureGroup("More from the saved copy", isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(sample.remaining) { block in render(block) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 14)
            }
            .font(.footnote.monospaced())
        }
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 16) {
            if entry.pending {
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
        let text = Text(block.text).lineSpacing(CGFloat(size) * leading).fixedSize(horizontal: false, vertical: true)
        switch block.kind {
        case .paragraph: text.font(font)
        case .note: text.font(.body).fontDesign(style.design(typeface))
        case .heading(let level):
            text.font(level <= 2 ? .title2.bold() : .headline).fontDesign(style.design(typeface)).padding(.top, 8)
        case .caption: text.font(.footnote).foregroundStyle(.secondary)
        case .quote:
            text.font(font.italic()).foregroundStyle(colors.muted).padding(.leading, 16)
                .overlay(alignment: .leading) { Rectangle().fill(colors.accent).frame(width: 2) }
        case .rule: Divider()
        case .code:
            ScrollView(.horizontal) {
                text.font(.callout.monospaced()).fixedSize().padding(14)
            }.background(colors.panel, in: RoundedRectangle(cornerRadius: style.radius))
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
            let data = try await library.body(article.id)
            let base = entry.bookmark.url
            let parsed = try await Task.detached(priority: .userInitiated) {
                try ArticleText.parse(data, base: base)
            }.value
            try Task.checkCancellation()
            library.keepLayout(parsed, for: article.id)
            blocks = Array(parsed.prefix { $0.noteKey == nil })
            notes = parsed.filter { $0.noteKey != nil }
            if !entry.preview, let place = library.places[article.id], place.block >= 0, place.block < blocks.count {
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
        guard !entry.preview, loaded, let id = entry.readable?.id, !blocks.isEmpty else { return }
        let place = ReadingPlace(block: position ?? -1, count: blocks.count, atEnd: atEnd)
        library.remember(place, articleID: id)
    }
}

@Observable final class ReadingProgress {
    var fraction = 0.0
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
        .task(id: url) {
            do {
                let data = try await library.photo(url, article: article)
                let screen = UIScreen.main.nativeBounds
                guard let decoded = await downsample(data, side: max(screen.width, screen.height)) else {
                    throw KeepError.unavailable
                }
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

private struct ListenButton: View {
    let library: Library
    let entry: Entry
    @State private var confirm = false
    @State private var retry = false
    @State private var message: String?
    @State private var playing = false

    private var downloaded: Bool {
        entry.narration.map { library.recordings.contains($0.id) } ?? false
    }

    private var pending: Bool {
        entry.narration == nil && entry.readable.map { library.pendingAudio.contains($0.id) } == true
    }

    private var hint: String {
        if downloaded { return "Plays offline" }
        if pending || entry.narration != nil { return "Downloads and plays audio when ready" }
        return "Asks before generating audio"
    }

    var body: some View {
        VStack(alignment: .leading) {
            if playing && !downloaded {
                Button { playing = false } label: {
                    HStack(spacing: 8) {
                        Image(systemName: entry.narration == nil ? "waveform" : "arrow.down.circle")
                            .symbolEffect(.pulse, options: .repeating)
                        Text(entry.narration == nil ? "Preparing…" : "Downloading…")
                        Image(systemName: "xmark").font(.caption.bold()).padding(.leading, 2)
                    }
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("Cancel playback")
                .accessibilityValue(entry.narration == nil ? "Preparing audio" : "Downloading audio")
                .accessibilityHint("The recording will still be saved for offline listening")
            } else {
                let remote = entry.narration != nil && !downloaded
                Button(pending ? "Check audio" : retry ? "Retry narration" : "Listen",
                       systemImage: pending ? "clock" : remote ? "arrow.down.circle" : "headphones") {
                    if entry.narration == nil && !pending { confirm = true } else { playing = true }
                }
                .buttonStyle(.bordered)
                .disabled(playing)
                .accessibilityHint(hint)
            }
            if let message { Text(message).foregroundStyle(.secondary) }
        }
        .font(.footnote.monospaced())
        .onChange(of: entry.narration?.id) { message = nil; retry = false }
        .onChange(of: downloaded) { if downloaded { message = nil } }
        .confirmationDialog("Generate audio?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Generate and play") { playing = true }
        } message: { Text("Your server will send this article to its narration provider. The recording will be saved on this iPhone.") }
        .task(id: playing) {
            guard playing else { return }
            defer { if !Task.isCancelled { playing = false } }
            message = nil
            do {
                if entry.narration == nil {
                    let result = try await library.prepare(entry, retry: retry)
                    retry = result.retryable
                    if result.status == "failed" { message = "Couldn’t generate this recording."; return }
                    if result.status == "pending" { message = "Still preparing. Audio will download when ready."; return }
                    await library.refresh()
                }
                guard let latest = library.entries.first(where: { $0.id == entry.id }),
                      latest.readable?.id == entry.readable?.id else { throw KeepError.changed }
                try await library.listen(latest)
            } catch KeepError.signIn { library.report(KeepError.signIn) }
            catch is URLError where entry.narration != nil {
                if !Task.isCancelled { message = "Audio isn’t downloaded yet. Check your connection and tap Listen to retry." }
            }
            catch { if !Task.isCancelled { message = error.localizedDescription } }
        }
    }
}

private struct PlaybackView: View {
    let player: Narration
    @Environment(\.pageColors) private var colors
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
            }.font(.caption.monospaced()).foregroundStyle(colors.muted)
            // Equal space on either side keeps play centered at every speed.
            HStack(spacing: 0) {
                Menu {
                    ForEach(Narration.rates, id: \.self) { rate in
                        Button("\(rate.formatted())×") { player.rate = rate }
                    }
                } label: {
                    Text("\(player.rate.formatted())×").font(.footnote.monospaced())
                        .lineLimit(1).minimumScaleFactor(0.75)
                        .frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .accessibilityLabel("Playback speed")
                .accessibilityValue("\(player.rate.formatted())×")
                .frame(maxWidth: .infinity, alignment: .leading)
                .tint(colors.muted)
                Button { player.seek(player.elapsed - Narration.skip) } label: {
                    Image(systemName: "gobackward.15").frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Back 15 seconds").tint(colors.ink)
                Button { player.toggle() } label: {
                    Image(systemName: player.playing ? "pause.fill" : "play.fill")
                        .font(.system(size: 24, weight: .medium)).frame(width: 56, height: 44).contentShape(Rectangle())
                }.accessibilityLabel(player.playing ? "Pause" : "Play")
                Button { player.seek(player.elapsed + Narration.skip) } label: {
                    Image(systemName: "goforward.15").frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Forward 15 seconds").tint(colors.ink)
                Button { player.stop() } label: {
                    Image(systemName: "xmark").font(.body)
                        .frame(width: 44, height: 44, alignment: .trailing).contentShape(Rectangle())
                }.accessibilityLabel("Close player")
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .tint(colors.muted)
            }.font(.title2)
        }.padding(.horizontal, 20).padding(.vertical, 6)
            .background(.regularMaterial).overlay(alignment: .top) { Divider() }
    }

    private func time(_ seconds: Double) -> String {
        String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
    }
}
