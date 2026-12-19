import Foundation

// Only show known failures. Service responses can include private details.
enum NarrationError: String, LocalizedError, Codable {
    case textTooLarge = "text_too_large", fileTooLarge = "file_too_large", empty = "empty_text"
    case incomplete = "narration_unavailable", busy = "narration_service_unavailable"
    case resubmit = "submission_required", missing = "audio_missing", changed = "source_mismatch"
    case failed = "generation_failed", encoder = "encoder_failed", worker = "worker_interrupted"
    case full = "storage_full", storage = "storage_io", invalid = "invalid_service_output"
    case input = "input_mismatch", replaced = "article_changed"
    case expired = "retry_unavailable", disabled, limited = "rate_limited", server = "server_error"
    case offline, network, timeout, interrupted, checksum = "checksum_mismatch", disk = "device_storage"
    case refresh = "refresh_required", playback, decode = "decoder_failed", output = "audio_session_failed"
    case stalled = "playback_stopped"

    var errorDescription: String? {
        switch self {
        case .textTooLarge: "This article exceeds the server’s text limit."
        case .fileTooLarge: "The article or recording exceeds the narration service’s size limit."
        case .empty: "This article has no text to narrate."
        case .incomplete: "Save the full article before generating audio."
        case .busy: "The narration service is busy. Try again later."
        case .resubmit: "The audio request expired. Tap Listen to try again."
        case .missing: "This recording needs to be generated again."
        case .changed, .replaced: "The article changed before audio finished. Refresh your library."
        case .input: "The narration service received different text. Refresh your library."
        case .encoder: "The server couldn’t encode the recording as an MP3."
        case .worker: "The narration service stopped before it finished."
        case .full: "The narration server is out of storage space."
        case .storage: "The server couldn’t save the recording."
        case .invalid: "The narration service returned an invalid response."
        case .expired: "There are no more retries for this recording. Refresh your library."
        case .disabled: "Narration is turned off on this server."
        case .limited: "Too many audio requests. Try again later."
        case .server: "URL Keep couldn’t complete the request. Try again later."
        case .offline: "Connect to the internet and try again."
        case .network: "Check your connection and try again."
        case .timeout: "The server took too long to respond. Try again."
        case .interrupted: "The request was interrupted. Try again."
        case .checksum: "The downloaded file didn’t match the recording. Tap Listen to download it again."
        case .disk: "The recording couldn’t be saved. Check the available space on this device."
        case .refresh: "The recording is ready. Refresh your library to download it."
        case .failed: "The narration service couldn’t finish this recording."
        case .playback: "Check your audio output and try again."
        case .decode: "This device couldn’t read the audio file."
        case .output: "This device couldn’t start an audio session. Check your audio output and try again."
        case .stalled: "Playback stopped unexpectedly. Tap Resume to try again."
        }
    }
}

// Retain a status and a known code, never a server's message, request URL or response body.
struct AudioResponseError: Error {
    let status: Int
    let reason: NarrationError

    init(_ status: Int, _ code: String?) {
        self.status = status
        if let code, let known = NarrationError(rawValue: code) { reason = known }
        else {
            reason = switch status {
            case 404: .missing
            case 409: .changed
            case 413: .textTooLarge
            case 408, 504: .timeout
            case 500...599: .server
            default: .failed
            }
        }
    }
}

struct AudioIssue: Identifiable, Codable, Error {
    enum Stage: String, Codable {
        case generate, check, sync, download, play

        var title: String {
            switch self {
            case .generate: "Couldn’t generate audio"
            case .check: "Couldn’t check audio"
            case .sync: "Couldn’t sync audio"
            case .download: "Couldn’t download audio"
            case .play: "Couldn’t play audio"
            }
        }
    }
    let id: UUID
    let date: Date
    let stage: Stage
    let reason: NarrationError
    let http: Int?
    let systemCode: Int?
    let retry: Bool

    init(_ stage: Stage, _ error: Error, retry: Bool = false, systemCode: Int? = nil) {
        id = UUID()
        date = .now
        self.stage = stage
        let response = error as? AudioResponseError
        self.retry = retry || (stage == .download && response?.status == 409 && response?.reason == .missing)
        http = response?.status ?? ((error as? KeepError) == .limited ? 429 : nil)
        self.systemCode = systemCode ?? (error as? URLError)?.errorCode ?? (error as? CocoaError)?.errorCode
        switch error {
        case let response as AudioResponseError: reason = response.reason
        case let known as NarrationError: reason = known
        case KeepError.limited: reason = .limited
        case KeepError.changed, KeepError.unavailable: reason = .changed
        case is CancellationError: reason = .interrupted
        case let network as URLError:
            reason = switch network.code {
            case .timedOut: .timeout
            case .notConnectedToInternet: .offline
            case .cancelled: .interrupted
            case .cannotDecodeContentData: .checksum
            case .cannotCreateFile, .cannotWriteToFile, .cannotMoveFile: .disk
            default: .network
            }
        case is CocoaError: reason = .disk
        default: reason = .server
        }
    }

    var code: String {
        [http.map { "HTTP \($0)" }, reason.rawValue, systemCode.map { "iOS \($0)" }].compactMap { $0 }.joined(separator: " · ")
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
                                                serverError: AudioResponseError.init)
            return try JSONDecoder().decode(NarrationJob.self, from: data).item
        } catch is DecodingError { throw NarrationError.invalid }
    }
}
