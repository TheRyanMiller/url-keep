import AVKit
import SwiftUI
import WebKit

struct VideoView: View {
    let library: Library
    let entry: Entry
    let video: Entry.Video
    @Environment(\.pageColors) private var colors
    @Environment(\.accessibilityReduceMotion) private var still
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @State private var failed = false
    @State private var pausedByUser = false
    @State private var pause = 0
    @State private var start: Int?
    private var videos: VideoLibrary { library.videos }
    private var point: WatchPoint { videos.point(entry.id) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Color.black.aspectRatio(16 / 9, contentMode: .fit)
                    .overlay { player }.clipShape(RoundedRectangle(cornerRadius: style.radius))
                VStack(alignment: .leading, spacing: 8) {
                    Text(entry.title).font(.system(.title3, design: style.design(typeface), weight: .bold)).tracking(-0.3)
                    HStack(spacing: 6) {
                        if let channel = entry.bookmark.site_name {
                            Text(channel).lineLimit(1)
                            Text("·").foregroundStyle(colors.faint).accessibilityHidden(true)
                        }
                        Text(video.provider == "youtube" ? "YouTube" : entry.domain).lineLimit(1)
                        if point.watched || point.remaining != nil {
                            Text("·").foregroundStyle(colors.faint).accessibilityHidden(true)
                        }
                        if point.watched { Text("Watched") }
                        else if let time = point.remaining { Text(time) }
                    }.font(Keep.meta).foregroundStyle(colors.muted)
                }
                if let error = videos.error { Text(error).font(.callout) }
            }.frame(maxWidth: 840, alignment: .leading).padding(.horizontal, Keep.margin).padding(.vertical, 14)
        }
        .tint(colors.accent)
        .background(colors.page.ignoresSafeArea())
        .foregroundStyle(colors.ink)
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
            ReaderBar {
                Button {
                    pausedByUser = true
                    pause += 1
                    videos.toggle(entry.id)
                } label: {
                    BarIcon(point.watched ? "checkmark.circle.fill" : "checkmark.circle")
                        .foregroundStyle(point.watched ? colors.accent : colors.ink)
                        .symbolEffect(.bounce, options: .speed(1.6), value: !still && point.watched)
                }
                .sensoryFeedback(.selection, trigger: point.watched)
                .accessibilityLabel(point.watched ? "Mark unwatched" : "Mark watched")
                ShareLink(item: entry.bookmark.url) { BarIcon("square.and.arrow.up") }
                    .accessibilityLabel("Share")
                Link(destination: entry.bookmark.url) { BarIcon("arrow.up.right") }
                    .accessibilityLabel("Open original")
            }
        }
        .task(id: library.disconnected) {
            guard !library.disconnected else { return }
            if library.player.playing { library.player.toggle() }
            failed = false
            start = resume
        }
    }

    private var resume: Int { point.watched ? 0 : point.position > 0 ? point.position : video.start }

    @ViewBuilder private var player: some View {
        if library.disconnected {
            Label("Connect to play this video", systemImage: "wifi.slash").foregroundStyle(.white)
        } else if failed {
            Link(destination: entry.bookmark.url) {
                Label("Open original", systemImage: "arrow.up.right.square")
                    .font(Keep.control).foregroundStyle(.white).padding()
            }
        } else if let start {
            if video.provider == "file" {
                NativeMovie(url: entry.bookmark.url, start: start, pause: pause,
                            onPlay: { pausedByUser = false }, onFailure: { failed = true }, save: record)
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
