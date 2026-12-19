import AVFoundation
import MediaPlayer
import Observation

// Only show known failures. Service responses can include private details.
enum NarrationError: String, LocalizedError {
    case textTooLarge = "text_too_large", fileTooLarge = "file_too_large", empty = "empty_text"
    case incomplete = "narration_unavailable", busy = "narration_service_unavailable"
    case resubmit = "submission_required", missing = "audio_missing", changed = "source_mismatch"
    case failed = "generation_failed", playback

    var errorDescription: String? {
        switch self {
        case .textTooLarge, .fileTooLarge: "This article is too long for the narration service."
        case .empty: "This article has no text to narrate."
        case .incomplete: "Save the full article before generating audio."
        case .busy: "The narration service is busy. Try again later."
        case .resubmit: "The audio request expired. Tap Listen to try again."
        case .missing: "This recording needs to be generated again."
        case .changed: "The article changed before audio finished. Refresh your library."
        case .failed: "Couldn’t generate this recording."
        case .playback: "Couldn’t play this recording. Check your audio output and try again."
        }
    }
}

struct NarrationJob: Decodable {
    struct Item: Decodable {
        enum Status: String, Decodable { case pending, ready, failed }
        let status: Status
        let retryable: Bool
        let error_code: String?
        var failure: NarrationError { error_code.flatMap(NarrationError.init(rawValue:)) ?? .failed }
    }
    let item: Item
}

extension LibraryAPI {
    enum NarrationRequest { case generate, retry, status }

    func narration(_ entry: Entry, _ action: NarrationRequest) async throws -> NarrationJob.Item {
        let path = "bookmarks/\(entry.id)/narration"
        let method = switch action {
        case .generate: "PUT"
        case .retry: "POST"
        case .status: "GET"
        }
        do {
            let data = try await client.request(action == .retry ? path + "/retry" : path,
                                                method: method, token: session.token,
                                                serverError: { NarrationError(rawValue: $0) })
            return try JSONDecoder().decode(NarrationJob.self, from: data).item
        } catch KeepError.invalidRequest, is DecodingError { throw NarrationError.failed }
    }
}

@MainActor @Observable
final class ListenRequest {
    var requested = false
    var retry = false
    var message: String?

    func run(_ entry: Entry, in library: Library) async {
        guard requested else { return }
        defer { if !Task.isCancelled { requested = false } }
        message = nil
        do {
            if entry.narration == nil {
                let job = try await library.prepare(entry, retry: retry)
                try Task.checkCancellation()
                retry = job.retryable
                if job.status == .failed { message = job.failure.localizedDescription; return }
                await library.refresh()
            }
            try Task.checkCancellation()
            guard requested else { return }
            guard let latest = library.entries.first(where: { $0.id == entry.id }),
                  latest.readable?.id == entry.readable?.id else { throw KeepError.changed }
            guard latest.narration != nil else {
                message = "Audio is ready. Refresh your library to download it."
                return
            }
            try await library.listen(latest)
        } catch is CancellationError { return }
        catch KeepError.signIn { library.report(KeepError.signIn) }
        catch is URLError {
            if !Task.isCancelled {
                message = entry.readable.map { library.pendingAudio.contains($0.id) } == true
                    ? "Couldn’t check the recording. Reconnect and tap Check audio."
                    : "Check your connection and try listening again."
            }
        } catch {
            if !Task.isCancelled { message = error.localizedDescription }
        }
    }
}

// The app's mark. The lock screen shows it alone when the article has no picture.
private let mark = UIImage(named: "Cover")
private let plain = mark.map(Narration.item)

// AVAudioPlayer tells an NSObject when a recording ends.
private final class Ending: NSObject, AVAudioPlayerDelegate {
    private let done: @MainActor (Bool) -> Void

    init(_ done: @escaping @MainActor (Bool) -> Void) { self.done = done }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let done = done
        Task { @MainActor in done(flag) }
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        audioPlayerDidFinishPlaying(player, successfully: false)
    }
}

@MainActor @Observable
final class Narration {
    static let rates: [Float] = [0.75, 1, 1.25, 1.5, 1.75, 2]
    static let skip = 10.0
    // The recording left in the player, to offer again after the app has been closed.
    static var remembered: String? {
        get { UserDefaults.standard.string(forKey: "listening") }
        set { UserDefaults.standard.set(newValue, forKey: "listening") }
    }

    private let makePlayer: (URL) throws -> AVAudioPlayer
    var onPlaybackFailure: (() -> Void)?
    private var audio: AVAudioPlayer?
    private var ending: Ending?
    private var source: URL?
    private var starts = 0
    private var clock: Task<Void, Never>?
    private var commands: [(MPRemoteCommand, Any)] = []
    private var observers: [NSObjectProtocol] = []
    private var files: LibraryFiles?
    // This app holds the phone's sound, and gives it back when the player closes or the recording ends.
    private var active = false
    // A call, Siri or another app took the sound mid-recording. It picks up again when that ends.
    private var interrupted = false
    // When the sound stopped without a pause from the reader. The reason usually follows.
    private var silenced: Date?
    // What the lock screen shows beside the title.
    private var cover = plain
    private(set) var recordingID: String?
    private(set) var entry: Entry?
    private(set) var elapsed = 0.0
    private(set) var playing = false
    var duration: Double { audio?.duration ?? 0 }
    private static var keptRate: Float {
        let kept = UserDefaults.standard.float(forKey: "listeningRate")
        return rates.contains(kept) ? kept : 1
    }
    var rate: Float = Narration.keptRate {
        didSet {
            UserDefaults.standard.set(rate, forKey: "listeningRate")
            audio?.rate = rate
            update()
        }
    }

    init(makePlayer: @escaping (URL) throws -> AVAudioPlayer = { try AVAudioPlayer(contentsOf: $0) }) {
        self.makePlayer = makePlayer
    }

    // Paused, the recording waits in the player without taking the phone's sound or its lock screen.
    func start(_ url: URL, entry: Entry, from position: Double, files: LibraryFiles, paused: Bool = false) throws {
        guard let id = entry.narration?.id else { throw KeepError.changed }
        guard let player = try? makePlayer(url) else { throw NarrationError.playback }
        stop()
        self.files = files
        self.entry = entry
        cover = plain
        source = url
        recordingID = id
        attach(player, at: position)
        if paused { return }
        guard play() else { stop(); throw NarrationError.playback }
    }

    private func attach(_ player: AVAudioPlayer, at position: Double) {
        player.enableRate = true
        player.rate = rate
        player.currentTime = position < player.duration ? position : 0
        starts += 1
        let ending = Ending { [weak self, starts] success in
            guard let self, self.starts == starts, self.audio != nil else { return }
            if success { self.finish() }
            else {
                self.reopen()
                self.onPlaybackFailure?()
            }
        }
        player.delegate = ending
        self.ending = ending
        audio = player
        elapsed = player.currentTime
    }

    private func retryStart() -> Bool {
        guard let source, let next = try? makePlayer(source) else { return false }
        audio?.stop()
        attach(next, at: elapsed)
        return play(canRetry: false)
    }

    private func play(canRetry: Bool = true) -> Bool {
        guard let audio else { return false }
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .spokenAudio)
            try session.setActive(true)
            active = true
        } catch { return false }
        if silenced != nil { audio.currentTime = elapsed }
        if audio.currentTime >= audio.duration - 0.1 { audio.currentTime = 0 }
        audio.rate = rate
        guard audio.play() else { return canRetry && retryStart() }
        if observers.isEmpty { observe() }
        let outputs = session.currentRoute.outputs.map(\.uid)
        // A video plays through the system's own player, which can leave the lock screen's buttons
        // switched off or answering to itself. They are taken back each time a recording plays.
        installControls()
        playing = true
        interrupted = false
        silenced = nil
        Self.remembered = recordingID
        update()
        clock?.cancel()
        clock = Task { [weak self] in
            var ticks = 0
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(0.5)) } catch { return }
                guard let self, let audio = self.audio else { return }
                if !audio.isPlaying {
                    silenced = .now
                    // A stale player can accept Play and stop before the first tick.
                    // Give interruptions, unplugging and the finish delegate time to
                    // cancel this clock. Retry once, only on the same output.
                    if ticks == 0, elapsed + Double(rate) < audio.duration {
                        do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                        guard !Task.isCancelled, playing, self.audio === audio else { return }
                        if audio.isPlaying { silenced = nil; continue }
                        if !outputs.isEmpty, session.currentRoute.outputs.map(\.uid) == outputs {
                            if canRetry && retryStart() { return }
                            release()
                            onPlaybackFailure?()
                        }
                    }
                    playing = false
                    // The decoder may already have reset before its delegate was called.
                    update(at: elapsed)
                    return
                }
                elapsed = audio.currentTime
                ticks += 1
                if ticks % 20 == 0 { persist() }
            }
        }
        return true
    }

    func toggle() {
        if playing { pause() } else { resume() }
    }

    private func resume() {
        if !play() {
            release()
            onPlaybackFailure?()
        }
    }

    // The reader's own pause. The app keeps the sound, so the lock screen keeps its controls.
    private func pause() {
        interrupted = false
        silenced = nil
        halt()
    }

    private func halt() {
        clock?.cancel()
        audio?.pause()
        playing = false
        update()
    }

    func seek(_ seconds: Double) {
        guard let audio else { return }
        // Short of the end, so a recording moved there still finishes by playing out.
        audio.currentTime = min(max(0, audio.duration - 0.25), max(0, seconds))
        update()
    }

    // Played out: rest at the start, and let whatever played before have the sound back.
    private func finish() {
        guard let audio else { return }
        clock?.cancel()
        audio.pause()
        audio.currentTime = 0
        playing = false
        interrupted = false
        silenced = nil
        Self.remembered = nil
        update()
        release()
    }

    private func release() {
        guard active else { return }
        active = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func interruption(began: Bool, resume: Bool) {
        guard audio != nil else { return }
        if began {
            // The sound is already off. Keeping hold of it is what brings word that this is over.
            let heard = playing || silenced.map { $0.timeIntervalSinceNow > -3 } == true
            silenced = nil
            if playing { halt() }
            interrupted = heard
        } else {
            guard interrupted, resume else { interrupted = false; return }
            if play() { return }
            // The phone can still be letting go of the sound. Ask once more.
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(1))
                guard let self, interrupted, !playing else { return }
                interrupted = false
                self.resume()
            }
        }
    }

    // A decoder error or audio service reset can leave the old player's clock at zero.
    // Save the last good position even if the file can't be reopened right now.
    private func reopen() {
        guard let source, let entry, let files else { return }
        let position = elapsed, shown = cover
        persist()
        detachPlayer()
        try? start(source, entry: entry, from: position, files: files, paused: true)
        cover = shown
    }

    private func persist() {
        guard let files, let id = recordingID else { return }
        let position = elapsed
        Task { try? await files.saveTime(position, id: id) }
    }

    private func update(at position: Double? = nil) {
        guard let audio, let entry else { return }
        elapsed = position ?? audio.currentTime
        persist()
        // The lock screen shows a recording once it has played.
        guard !commands.isEmpty else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: entry.title,
            MPMediaItemPropertyArtist: entry.domain,
            MPMediaItemPropertyPlaybackDuration: audio.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: elapsed,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? rate : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: rate,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue
        ]
        if let cover { info[MPMediaItemPropertyArtwork] = cover }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    /// The article's picture, for the lock screen. The library brings it once it has it.
    func show(_ picture: UIImage, for entry: Entry) {
        guard self.entry?.id == entry.id else { return }
        cover = Self.item(Self.artwork(picture, mark: mark))
        update()
    }

    // Made off the main actor, because the system asks for the image on a thread of its own.
    nonisolated static func item(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    /// The picture cropped square, with the app's mark on a small tile in its bottom corner.
    nonisolated static func artwork(_ picture: UIImage, mark: UIImage?, side: CGFloat = 600) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
            let fill = max(side / picture.size.width, side / picture.size.height)
            let drawn = CGSize(width: picture.size.width * fill, height: picture.size.height * fill)
            picture.draw(in: CGRect(x: (side - drawn.width) / 2, y: (side - drawn.height) / 2,
                                    width: drawn.width, height: drawn.height))
            guard let mark else { return }
            // Clear of the corner the lock screen rounds off.
            let tile = CGRect(x: side * 0.72, y: side * 0.72, width: side * 0.22, height: side * 0.22)
            let shape = UIBezierPath(roundedRect: tile, cornerRadius: tile.width * 0.225)
            context.cgContext.saveGState()
            context.cgContext.setShadow(offset: CGSize(width: 0, height: side * 0.006), blur: side * 0.03,
                                        color: UIColor.black.withAlphaComponent(0.35).cgColor)
            UIColor.white.setFill()
            shape.fill()
            context.cgContext.restoreGState()
            shape.addClip()
            mark.draw(in: tile)
        }
    }

    private func installControls() {
        for (command, target) in commands { command.removeTarget(target) }
        commands.removeAll()
        let center = MPRemoteCommandCenter.shared()
        let skip = Self.skip
        center.skipForwardCommand.preferredIntervals = [NSNumber(value: skip)]
        center.skipBackwardCommand.preferredIntervals = [NSNumber(value: skip)]
        center.changePlaybackRateCommand.supportedPlaybackRates = Self.rates.map { NSNumber(value: $0) }
        register(center.playCommand) { $0.resume() }
        register(center.pauseCommand) { $0.pause() }
        register(center.togglePlayPauseCommand) { $0.toggle() }
        register(center.skipForwardCommand) { $0.seek($0.elapsed + skip) }
        register(center.skipBackwardCommand) { $0.seek($0.elapsed - skip) }
        // Headphones and cars have these buttons and no others. One recording has nowhere else to go.
        register(center.nextTrackCommand) { $0.seek($0.elapsed + skip) }
        register(center.previousTrackCommand) { $0.seek($0.elapsed - skip) }
        // Dragging the lock screen's own timeline.
        let position = center.changePlaybackPositionCommand
        position.isEnabled = true
        commands.append((position, position.addTarget { [weak self] event in
            guard let time = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime else { return .commandFailed }
            Task { @MainActor in self?.seek(time) }
            return .success
        }))
        let speed = center.changePlaybackRateCommand
        let rates = Self.rates
        speed.isEnabled = true
        commands.append((speed, speed.addTarget { [weak self] event in
            guard let wanted = (event as? MPChangePlaybackRateCommandEvent)?.playbackRate,
                  let rate = rates.first(where: { $0 == wanted }) else { return .commandFailed }
            Task { @MainActor in self?.rate = rate }
            return .success
        }))
    }

    private func observe() {
        let notifications = NotificationCenter.default
        observers.append(notifications.addObserver(forName: AVAudioSession.interruptionNotification,
                                                    object: nil, queue: .main) { [weak self] note in
            guard let type = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
            let options = AVAudioSession.InterruptionOptions(
                rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            let began = type == AVAudioSession.InterruptionType.began.rawValue
            let resume = options.contains(.shouldResume)
            Task { @MainActor in self?.interruption(began: began, resume: resume) }
        })
        observers.append(notifications.addObserver(forName: AVAudioSession.routeChangeNotification,
                                                    object: nil, queue: .main) { [weak self] note in
            // Headphones came out, or their battery died. Never carry on through the speaker.
            if note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                Task { @MainActor in self?.pause() }
            }
        })
        observers.append(notifications.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification,
                                                    object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.reopen() }
        })
    }

    private func register(_ command: MPRemoteCommand, action: @escaping @MainActor (Narration) -> Void) {
        command.isEnabled = true
        let target = command.addTarget { [weak self] _ in
            Task { @MainActor in if let self { action(self) } }
            return .success
        }
        commands.append((command, target))
    }

    func stop() {
        guard audio != nil else { return }
        halt()
        Self.remembered = nil
        detachPlayer()
    }

    private func detachPlayer() {
        clock?.cancel()
        playing = false
        audio?.stop()
        for (command, target) in commands { command.removeTarget(target) }
        commands.removeAll()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        audio = nil
        ending = nil
        source = nil
        entry = nil
        recordingID = nil
        files = nil
        interrupted = false
        silenced = nil
        release()
    }
}
