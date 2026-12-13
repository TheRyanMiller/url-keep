import AVFoundation
import MediaPlayer
import Observation

struct NarrationJob: Decodable {
    struct Item: Decodable {
        let status: String
        let retryable: Bool
    }
    let item: Item
}

extension LibraryAPI {
    func prepare(_ entry: Entry, retry: Bool) async throws -> NarrationJob.Item {
        let path = "bookmarks/\(entry.id)/narration"
        for attempt in 0..<60 {
            let first = attempt == 0
            let data = try await client.request(first && retry ? path + "/retry" : path,
                                                method: first ? (retry ? "POST" : "PUT") : "GET",
                                                token: session.token)
            let job = try JSONDecoder().decode(NarrationJob.self, from: data).item
            if job.status != "pending" { return job }
            try await Task.sleep(for: .seconds(3))
        }
        return .init(status: "pending", retryable: false)
    }
}

@MainActor @Observable
final class Narration {
    private var audio: AVAudioPlayer?
    private var clock: Task<Void, Never>?
    private var commands: [(MPRemoteCommand, Any)] = []
    private var observers: [NSObjectProtocol] = []
    private var files: LibraryFiles?
    private(set) var recordingID: String?
    private(set) var entry: Entry?
    private(set) var elapsed = 0.0
    private(set) var playing = false
    var duration: Double { audio?.duration ?? 0 }
    var rate: Float = 1 {
        didSet { audio?.rate = rate; update() }
    }

    func start(_ url: URL, entry: Entry, from position: Double, files: LibraryFiles) throws {
        stop()
        guard let id = entry.narration?.id else { throw KeepError.changed }
        let player = try AVAudioPlayer(contentsOf: url)
        player.enableRate = true
        player.rate = rate
        player.currentTime = position < player.duration - 1 ? position : 0
        self.files = files
        self.entry = entry
        recordingID = id
        audio = player
        installControls()
        guard play() else { stop(); throw KeepError.server }
    }

    @discardableResult private func play() -> Bool {
        guard let audio else { return false }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .spokenAudio)
            try session.setActive(true)
        } catch { return false }
        if audio.currentTime >= audio.duration - 0.1 { audio.currentTime = 0 }
        guard audio.play() else { return false }
        playing = true
        update()
        clock?.cancel()
        clock = Task { [weak self] in
            var ticks = 0
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(0.5)) } catch { return }
                guard let self, let audio = self.audio else { return }
                if !audio.isPlaying { pause(); return }
                elapsed = audio.currentTime
                ticks += 1
                if ticks % 20 == 0 { persist() }
            }
        }
        return true
    }

    func toggle() {
        if playing { pause() } else { play() }
    }

    private func pause() {
        clock?.cancel()
        audio?.pause()
        playing = false
        update()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func seek(_ seconds: Double) {
        audio?.currentTime = min(duration, max(0, seconds))
        update()
    }

    private func persist() {
        guard let files, let id = recordingID else { return }
        let position = elapsed
        Task { try? await files.saveTime(position, id: id) }
    }

    private func update() {
        guard let audio, let entry else { return }
        elapsed = audio.currentTime
        persist()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: entry.title,
            MPMediaItemPropertyArtist: entry.domain,
            MPMediaItemPropertyPlaybackDuration: audio.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: elapsed,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? rate : 0
        ]
    }

    private func installControls() {
        let center = MPRemoteCommandCenter.shared()
        center.skipForwardCommand.preferredIntervals = [15]
        center.skipBackwardCommand.preferredIntervals = [15]
        register(center.playCommand) { $0.play() }
        register(center.pauseCommand) { $0.pause() }
        register(center.togglePlayPauseCommand) { $0.toggle() }
        register(center.skipForwardCommand) { $0.seek($0.elapsed + 15) }
        register(center.skipBackwardCommand) { $0.seek($0.elapsed - 15) }

        let notifications = NotificationCenter.default
        observers.append(notifications.addObserver(forName: AVAudioSession.interruptionNotification,
                                                    object: nil, queue: .main) { [weak self] note in
            if note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                Task { @MainActor in self?.pause() }
            }
        })
        observers.append(notifications.addObserver(forName: AVAudioSession.routeChangeNotification,
                                                    object: nil, queue: .main) { [weak self] note in
            if note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                Task { @MainActor in self?.pause() }
            }
        })
    }

    private func register(_ command: MPRemoteCommand, action: @escaping @MainActor (Narration) -> Void) {
        let target = command.addTarget { [weak self] _ in
            Task { @MainActor in if let self { action(self) } }
            return .success
        }
        commands.append((command, target))
    }

    func stop() {
        guard audio != nil else { return }
        pause()
        audio?.stop()
        for (command, target) in commands { command.removeTarget(target) }
        commands.removeAll()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        audio = nil
        entry = nil
        recordingID = nil
        files = nil
    }
}
