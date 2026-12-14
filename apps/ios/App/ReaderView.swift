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
    @State private var position: Int?
    @State private var atEnd = false
    @State private var loaded = false
    @State private var problem: String?
    @State private var attempt = 0
    @State private var preferences = false
    @State private var progress = ReadingProgress()

    init(library: Library, entry: Entry, @ViewBuilder actions: @escaping () -> Actions) {
        self.library = library
        self.entry = entry
        self.actions = actions
        // An article read or listed recently opens complete, at the reader's place.
        if let id = entry.readable?.id, let blocks = library.layout(id) {
            _blocks = State(initialValue: blocks)
            _loaded = State(initialValue: true)
            if let place = library.places[id], place.block >= 0, place.block < blocks.count {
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
                        Link(destination: entry.bookmark.url) {
                            Label("Continue on \(entry.domain)", systemImage: "arrow.up.right.square")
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
            if loaded { ProgressLine(progress: progress, color: colors.accent) }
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
                Menu { actions() } label: { Image(systemName: "ellipsis") }.accessibilityLabel("Article actions")
            }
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

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(entry.title).font(.title.bold()).fontDesign(style.design(typeface))
                .fixedSize(horizontal: false, vertical: true)
            if let article = entry.readable {
                if let author = article.author, !author.isEmpty {
                    Text(author).font(.subheadline.weight(.medium))
                }
                HStack {
                    Text("\(entry.minutes) min read")
                    if let raw = article.published_date, let date = raw.prefix(10).isoDay {
                        Text("·")
                        Text(date, format: .dateTime.month(.abbreviated).day().year())
                    }
                    Spacer()
                    if library.articles.contains(article.id) {
                        Label("Offline", systemImage: "arrow.down.circle")
                    }
                }.font(.caption.monospaced()).foregroundStyle(.secondary)
                if entry.preview { PossiblePreview() }
                if library.capabilities.narration && library.player.entry?.id != entry.id {
                    ListenButton(library: library, entry: entry).tint(colors.audio)
                }
            }
            Divider().padding(.top, 6)
        }
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 16) {
            if entry.pending {
                HStack { ProgressView(); Text("Preparing the reader…") }
            } else if entry.failed {
                Text("The link is saved, but no readable copy arrived. Share it to URL Keep again to open the page and sign in, or share it from Safari.")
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

@Observable private final class ReadingProgress {
    var fraction = 0.0
}

// Marks a copy that may stop short. Why stays behind the info button.
private struct PossiblePreview: View {
    @Environment(\.pageColors) private var colors
    @State private var explaining = false

    var body: some View {
        Button { explaining = true } label: {
            Label("Possible preview", systemImage: "info.circle")
        }
        .font(.caption.monospaced()).foregroundStyle(.secondary)
        .popover(isPresented: $explaining) {
            Text("The site may have shown only the start of this article, before a paywall or sign-up prompt. Share it to URL Keep again to open the page and sign in, or share it from Safari.")
                .font(.footnote).foregroundStyle(colors.ink).fixedSize(horizontal: false, vertical: true)
                .frame(width: 260).padding()
                .presentationBackground(colors.page)
                .presentationCompactAdaptation(.popover)
        }
    }
}

// How far through the article the reader is. Only this line redraws while scrolling.
private struct ProgressLine: View {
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
    @State private var image: UIImage?
    @State private var failed = false
    @State private var zoomed = false

    var body: some View {
        Group {
            if let image {
                Button { zoomed = true } label: {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: image.size.width)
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
                    .aspectRatio(size.map { $0.width / $0.height } ?? 3 / 2, contentMode: .fit)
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
private func downsample(_ data: Data, side: CGFloat) async -> UIImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
        return nil
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: side
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
}

private struct PhotoViewer: View {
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
