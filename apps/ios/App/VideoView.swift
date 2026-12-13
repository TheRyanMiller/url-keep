import AVKit
import SwiftUI
import WebKit

extension Entry {
    var canDownloadVideo: Bool {
        video && bookmark.downloadable == true && bookmark.url.pathExtension.lowercased() != "webm"
    }
}

extension VideoLibrary {
    func offer(for entry: Entry) -> String {
        let quality = entry.bookmark.video?.provider == "file" ? "Original" : "Up to \(self.quality)p"
        return "\(quality) · \(size(available)) available" + (wifiOnly ? " · Wi-Fi only" : "")
    }
}

struct VideoRow: View {
    let entry: Entry
    let videos: VideoLibrary
    @AppStorage("readingStyle") private var style = ReadingStyle.press

    var body: some View {
        let point = videos.point(entry.id)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 8) {
                Text(entry.title).font(.body.weight(.medium)).lineLimit(3).multilineTextAlignment(.leading)
                HStack(spacing: 6) {
                    Image(systemName: point.watched ? "checkmark.circle" : "play.rectangle")
                        .accessibilityLabel(point.watched ? "Watched" : "Video")
                    Text(entry.bookmark.site_name ?? entry.domain).truncationMode(.tail)
                    if let remaining = point.remaining, !point.watched {
                        Text(remaining).layoutPriority(1)
                    }
                    if videos.downloading == entry.id {
                        ProgressView(value: videos.progress).controlSize(.small).frame(maxWidth: 44)
                    } else if videos.copies[entry.id] != nil {
                        Image(systemName: "arrow.down.circle").accessibilityLabel("Downloaded")
                    }
                }.font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }.frame(maxWidth: .infinity, alignment: .leading)
            if let raw = entry.bookmark.image_url, let url = URL(string: raw), url.scheme == "https" {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill().frame(width: 88, height: 50)
                            .clipShape(RoundedRectangle(cornerRadius: style.radius))
                    }
                }.accessibilityHidden(true)
            }
        }.accessibilityElement(children: .combine)
    }
}

private func size(_ bytes: Int) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
}

struct VideoView: View {
    let library: Library
    let entry: Entry
    let video: Entry.Video
    @Environment(\.pageColors) private var colors
    @AppStorage("typeface") private var typeface = "Serif"
    @AppStorage("readingStyle") private var style = ReadingStyle.press
    @State private var failed = false
    @State private var offer = false
    @State private var removing = false
    @State private var manage = false
    @State private var pausedByUser = false
    @State private var pause = 0
    @State private var start: Int?
    @State private var playingFile: URL?
    private var videos: VideoLibrary { library.videos }
    private var point: WatchPoint { videos.point(entry.id) }
    private var local: URL? { videos.local(entry.id) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Color.black.aspectRatio(16 / 9, contentMode: .fit).frame(minHeight: 200)
                    .overlay { player }.clipShape(RoundedRectangle(cornerRadius: style.radius))
                VStack(alignment: .leading, spacing: 8) {
                    Text(entry.title).font(.title3.weight(.semibold)).fontDesign(ReadingStyle.design(typeface))
                    HStack {
                        if let channel = entry.bookmark.site_name { Text(channel).lineLimit(1) }
                        Text(video.provider == "youtube" ? "YouTube" : entry.domain).lineLimit(1)
                        if point.watched { Label("Watched", systemImage: "checkmark.circle") }
                        else if let time = point.remaining { Text(time) }
                    }.font(.caption).foregroundStyle(colors.muted)
                }
                if let error = videos.error {
                    Text(error).font(.callout)
                    Button("Manage downloads") { manage = true }
                }
            }.padding()
        }
        .background(colors.page.ignoresSafeArea())
        .foregroundStyle(colors.ink)
        .toolbarBackground(colors.page, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                downloadControl
                Button {
                    pausedByUser = true
                    pause += 1
                    videos.toggle(entry.id)
                } label: { Image(systemName: point.watched ? "checkmark.circle.fill" : "circle") }
                .accessibilityLabel(point.watched ? "Mark unwatched" : "Mark watched")
                ShareLink(item: entry.bookmark.url)
                Link(destination: entry.bookmark.url) { Image(systemName: "arrow.up.right") }
                    .accessibilityLabel("Open original")
            }
        }
        .task {
            if library.player.playing { library.player.toggle() }
            playingFile = local
            start = resume
        }
        .onChange(of: local) {
            // Keep an active stream uninterrupted when the download finishes.
            if local == nil || failed {
                playingFile = local
                failed = false
                start = resume
            }
        }
        .confirmationDialog("Download to this iPhone?", isPresented: $offer, titleVisibility: .visible) {
            if videos.available > 0 { Button("Download") { videos.download(entry) } }
            Button("Manage downloads") { manage = true }
        } message: {
            Text(videos.offer(for: entry))
        }
        .confirmationDialog("Remove download and keep the bookmark?", isPresented: $removing, titleVisibility: .visible) {
            Button("Remove download", role: .destructive) { videos.remove([entry.id]) }
        }
        .sheet(isPresented: $manage) {
            NavigationStack {
                VideoSettings(library: library).toolbar { Button("Done") { manage = false } }
            }
        }
    }

    private var resume: Int { point.watched ? 0 : point.position > 0 ? point.position : video.start }

    @ViewBuilder private var downloadControl: some View {
        if local != nil {
            Button { removing = true } label: { Image(systemName: "arrow.down.circle.fill") }
                .accessibilityLabel("Remove download")
        } else if videos.downloading == entry.id {
            Button { videos.cancel() } label: {
                ZStack {
                    if let fraction = videos.progress {
                        Circle().trim(from: 0, to: fraction).stroke(lineWidth: 2).frame(width: 24, height: 24)
                            .rotationEffect(.degrees(-90))
                    } else { ProgressView().controlSize(.small) }
                    Image(systemName: "stop.fill").font(.caption2)
                }
            }.accessibilityLabel("Cancel download")
        } else if entry.canDownloadVideo {
            Button {
                if videos.confirmed && videos.available > 0 { videos.download(entry) }
                else { offer = true }
            } label: { Image(systemName: "arrow.down.to.line") }
            .disabled(videos.downloading != nil)
            .accessibilityLabel("Download")
        }
    }

    @ViewBuilder private var player: some View {
        if failed {
            Link("Open original ↗", destination: entry.bookmark.url).foregroundStyle(.white)
        } else if let start {
            if playingFile != nil || video.provider == "file" {
                NativeMovie(url: playingFile ?? entry.bookmark.url, start: start, pause: pause,
                            onPlay: { pausedByUser = false }, onFailure: { failed = true }, save: record)
                    .id(playingFile)
            } else if let url = embed(start: start) {
                EmbeddedMovie(url: url, pause: pause, onPlay: { pausedByUser = false },
                              onFailure: { failed = true }, save: record)
            }
        } else { ProgressView().tint(.white) }
    }

    private func record(_ position: Int, _ duration: Int, _ watched: Bool) {
        if !pausedByUser { videos.record(entry.id, position: position, duration: duration, watched: watched) }
    }

    private func embed(start: Int) -> URL? {
        guard video.id.wholeMatch(of: #/[A-Za-z0-9_-]+/#) != nil else { return nil }
        switch video.provider {
        case "youtube":
            var parts = URLComponents(url: library.api.session.origin.appending(path: "player.html"), resolvingAgainstBaseURL: false)
            parts?.fragment = "id=\(video.id)&start=\(start)"
            return parts?.url
        case "vimeo": return URL(string: "https://player.vimeo.com/video/\(video.id)#t=\(start)s")
        case "loom": return URL(string: "https://www.loom.com/embed/\(video.id)")
        default: return nil
        }
    }
}

private struct NativeMovie: View {
    let url: URL
    let start: Int
    let pause: Int
    let onPlay: () -> Void
    let onFailure: () -> Void
    let save: (Int, Int, Bool) -> Void
    @State private var player = AVPlayer()
    @State private var finished = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VideoPlayer(player: player)
            .onAppear {
                player.replaceCurrentItem(with: AVPlayerItem(url: url))
                if start > 0 { player.seek(to: CMTime(seconds: Double(start), preferredTimescale: 600)) }
                player.play()
            }
            .onChange(of: pause) { player.pause() }
            .onChange(of: phase) { if phase != .active { checkpoint() } }
            .onReceive(player.publisher(for: \.timeControlStatus).removeDuplicates()) { status in
                if status == .playing { finished = false; onPlay() }
                else if status == .paused { checkpoint() }
            }
            .onReceive(NotificationCenter.default.publisher(for: AVPlayerItem.didPlayToEndTimeNotification)) { note in
                guard let item = note.object as? AVPlayerItem, item === player.currentItem else { return }
                finished = true
                checkpoint()
            }
            .task {
                var ticks = 0
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    if player.currentItem?.status == .failed { onFailure(); return }
                    if player.timeControlStatus == .playing {
                        ticks += 1
                        if ticks % 15 == 0 { checkpoint() }
                    }
                }
            }
            .onDisappear { checkpoint(); player.pause(); player.replaceCurrentItem(with: nil) }
    }

    private func checkpoint() {
        guard let duration = player.currentItem?.duration.seconds, duration.isFinite, duration > 0, duration <= 604800 else { return }
        let time = player.currentTime().seconds
        if time.isFinite && time > 0 && time <= 604800 { save(Int(time), Int(duration), finished) }
    }
}

// Only the hosted provider player uses WebKit. Never share cookies or app credentials.
private struct EmbeddedMovie: UIViewRepresentable {
    let url: URL
    let pause: Int
    let onPlay: () -> Void
    let onFailure: () -> Void
    let save: (Int, Int, Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(context.coordinator, name: "playback")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.scrollView.isScrollEnabled = false
        var request = URLRequest(url: url)
        if let bundle = Bundle.main.bundleIdentifier {
            request.setValue("https://" + bundle.lowercased(), forHTTPHeaderField: "Referer")
        }
        view.load(request)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if context.coordinator.parent.pause != pause {
            view.pauseAllMediaPlayback(completionHandler: nil)
        }
        context.coordinator.parent = self
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "playback")
        view.pauseAllMediaPlayback(completionHandler: nil)
        view.stopLoading()
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var parent: EmbeddedMovie
        init(_ parent: EmbeddedMovie) { self.parent = parent }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, parent.url.path == "/player.html",
                  let body = message.body as? [String: Any] else { return }
            if body["failed"] as? Bool == true { parent.onFailure() }
            if body["playing"] as? Bool == true { parent.onPlay() }
            if let time = body["position"] as? Int, let duration = body["duration"] as? Int,
               let watched = body["watched"] as? Bool { parent.save(time, duration, watched) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url != parent.url ? .cancel : .allow)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            parent.onFailure()
        }
    }
}

struct VideoSettings: View {
    let library: Library
    @Environment(\.pageColors) private var colors
    @State private var sort = "Largest"
    @State private var selected = Set<String>()
    @State private var remove = [String]()
    @State private var custom = false
    private let options = [1.0, 2, 5, 10, 20]
    private var videos: VideoLibrary { library.videos }

    private var sorted: [VideoCopy] {
        videos.copies.values.sorted { a, b in
            switch sort {
            case "Oldest": return a.date < b.date
            case "Watched" where videos.point(a.id).watched != videos.point(b.id).watched:
                return videos.point(a.id).watched
            default: return a.bytes > b.bytes
            }
        }
    }

    var body: some View {
        @Bindable var model = videos
        let watched = sorted.filter { videos.point($0.id).watched }.map(\.id)
        Form {
            Section {
                LabeledContent("On this iPhone", value: size(videos.used))
                Picker("Limit", selection: Binding(get: {
                    custom || !options.contains(videos.limitGB) ? 0 : videos.limitGB
                }, set: { value in
                    custom = value == 0
                    if !custom { videos.limitGB = value }
                })) {
                    ForEach(options, id: \.self) { Text("\(Int($0)) GB").tag($0) }
                    Text("Custom").tag(0.0)
                }
                if custom || !options.contains(videos.limitGB) {
                    LabeledContent("Limit in GB") {
                        TextField("GB", value: $model.limitGB, format: .number)
                            .keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    }
                }
                Picker("Quality", selection: $model.quality) {
                    ForEach([480, 720, 1080], id: \.self) { Text("Up to \($0)p").tag($0) }
                }
                Toggle("Wi-Fi only", isOn: $model.wifiOnly)
            }.disabled(videos.downloading != nil).listRowBackground(colors.panel)
            if videos.downloading != nil {
                Button("Cancel download", role: .destructive) { videos.cancel() }
            }
            if let error = videos.error {
                Button { videos.error = nil } label: { Label(error, systemImage: "xmark.circle").font(.footnote) }
            }
            if !sorted.isEmpty {
                Section {
                    Picker("Sort by", selection: $sort) {
                        ForEach(["Largest", "Oldest", "Watched"], id: \.self) { Text($0) }
                    }
                    ForEach(sorted) { copy in
                        Button {
                            if !selected.insert(copy.id).inserted { selected.remove(copy.id) }
                        } label: {
                            HStack {
                                Image(systemName: selected.contains(copy.id) ? "checkmark.circle.fill" : "circle")
                                Text(library.entries.first { $0.id == copy.id }?.title ?? "Video").lineLimit(2)
                                Spacer()
                                Text(size(copy.bytes)).font(.caption).foregroundStyle(.secondary)
                            }
                        }.swipeActions {
                            Button("Remove", role: .destructive) { remove = [copy.id] }
                        }
                    }
                    if !selected.isEmpty { Button("Remove selected", role: .destructive) { remove = Array(selected) } }
                    if !watched.isEmpty { Button("Remove watched", role: .destructive) { remove = watched } }
                } header: { Text("Downloads") } footer: { Text("Removing downloads keeps bookmarks and watch progress.") }
                .listRowBackground(colors.panel)
            }
        }
        .readingForm()
        .navigationTitle("Video downloads")
        .confirmationDialog("Remove from this iPhone?", isPresented: .init(get: { !remove.isEmpty }, set: { if !$0 { remove = [] } }),
                            titleVisibility: .visible, presenting: remove) { ids in
            Button("Remove", role: .destructive) { videos.remove(ids); selected.subtract(ids) }
        }
    }
}
