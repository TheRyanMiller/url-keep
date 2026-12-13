import Foundation

struct Instance: Decodable {
    struct Limits: Decodable { let capture_bytes: Int }
    let id: String
    let epoch: String
    let `protocol`: Int
    let setup_required: Bool
    let limits: Limits
}

struct Session: Codable {
    let origin: URL
    let captureBytes: Int
    struct User: Codable { let email: String }
    let token: String
    let user: User
}

struct SharedPage {
    static let maxBytes = 4_718_592
    let url: URL
    let title: String?
    let html: String?

    init?(_ url: URL, title: String? = nil, html: String? = nil) {
        guard ["https", "http"].contains(url.scheme?.lowercased()),
              url.host?.isEmpty == false, url.user == nil, url.password == nil else { return nil }
        self.url = url
        let clean = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.title = (1...300).contains(clean.utf16.count) ? clean : nil
        self.html = html.flatMap { (1...Self.maxBytes).contains($0.utf8.count) ? $0 : nil }
    }
}

struct CaptureReview: Equatable {
    struct Candidate: Decodable, Equatable {
        let approval: String
        let saved_chars: Int
        let text: String
    }
    let bookmark: String
    let base: String
    let candidate: Candidate
}

enum SaveResult: Equatable {
    case captured, queued, preserved, link, unchanged, failedPending, failedPreserved, unconfirmed, stale
    case review(CaptureReview)

    var message: String {
        switch self {
        case .captured: "Page saved"
        case .queued: "Link saved · preparing reader"
        case .preserved: "Kept saved copy"
        case .link: "Link saved"
        case .unchanged: "This page is already saved"
        case .failedPending: "Page capture failed. The server will try the link."
        case .failedPreserved: "Page capture failed. Kept saved copy."
        case .unconfirmed: "Link saved. Couldn’t confirm page upload."
        case .stale: "The copy changed. Share again to review."
        case .review: "New copy is shorter"
        }
    }

    var needsAttention: Bool {
        switch self {
        case .failedPending, .failedPreserved, .stale, .unconfirmed, .review: true
        default: false
        }
    }
}

enum KeepError: LocalizedError {
    case signIn, credentials, storage, unsupported, server, address, incompatible, setup, limited

    var errorDescription: String? {
        switch self {
        case .address: "Enter an HTTPS server address without a path or credentials."
        case .incompatible: "This server doesn’t support URL Keep protocol 1."
        case .setup: "Create the first account in your web browser, then connect again."
        case .limited: "Too many requests. Try again later."
        case .signIn: "Open URL Keep and sign in, then share again."
        case .credentials: "Check your email and password."
        case .storage: "Couldn’t access the shared Keychain."
        case .unsupported: "Share a webpage or a link that starts with http or https."
        case .server: "Couldn’t reach URL Keep. Try again."
        }
    }
}

private struct Mutation: Decodable {
    struct Item: Decodable {
        struct Bookmark: Decodable { let id: String }
        struct Article: Decodable { let id: String; let status: String }
        let bookmark: Bookmark
        let article: Article?
        var completeID: String? { article?.status == "complete" ? article?.id : nil }
    }
    let item: Item
    enum Outcome: String, Decodable {
        case link_saved, queued, preserved, captured, unchanged, stale, failed_pending, failed_preserved, review
    }
    let outcome: Outcome
    let review: CaptureReview.Candidate?
}

struct KeepClient {
    typealias Transport = (URLRequest) async throws -> (Data, URLResponse)
    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    let origin: URL
    let captureBytes: Int
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()
    private let send: Transport

    static func server(_ input: String) throws -> URL {
        guard var parts = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.percentEncodedPath),
              parts.scheme?.lowercased() == "https" ||
                (parts.scheme == "http" && ["localhost","127.0.0.1","[::1]"].contains(host)) else {
            throw KeepError.address
        }
        parts.path = ""
        guard let url = parts.url else { throw KeepError.address }
        return url
    }

    init(origin: URL, captureBytes: Int = SharedPage.maxBytes,
         send: @escaping Transport = { try await session.data(for: $0) }) {
        self.origin = origin
        self.captureBytes = captureBytes
        self.send = send
    }

    func discover() async throws -> Instance {
        let data = try await request("instance")
        guard let info = try? JSONDecoder().decode(Instance.self, from: data),
              info.protocol == 1, info.id.count == 32, info.epoch.count == 32,
              info.limits.capture_bytes > 0 else { throw KeepError.incompatible }
        guard !info.setup_required else { throw KeepError.setup }
        return info
    }

    private func request(_ path: String, token: String? = nil,
                         json: [String: String]? = nil, html: String? = nil,
                         base: String? = nil, approval: String? = nil) async throws -> Data {
        try Task.checkCancellation()
        var request = URLRequest(url: origin.appending(path: "api").appending(path: path), timeoutInterval: 15)
        request.httpMethod = path == "instance" ? "GET" : html == nil ? "POST" : "PUT"
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let html {
            request.setValue("text/html; charset=utf-8", forHTTPHeaderField: "Content-Type")
            request.setValue(base, forHTTPHeaderField: "X-URL-Keep-Base")
            request.setValue(approval, forHTTPHeaderField: "X-URL-Keep-Replace")
            request.httpBody = Data(html.utf8)
        } else if let json {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(json)
        }
        let (data, response) = try await send(request)
        guard let http = response as? HTTPURLResponse else { throw KeepError.server }
        if http.statusCode == 429 { throw KeepError.limited }
        if http.statusCode == 401 { throw token == nil ? KeepError.credentials : KeepError.signIn }
        guard (200..<300).contains(http.statusCode) else { throw KeepError.server }
        return data
    }

    func login(email: String, password: String) async throws -> Session {
        let data = try await request("auth/login", json: [
            "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
            "password": password, "client_name": "URL Keep for iPhone"
        ])
        struct Credentials: Decodable { let token: String; let user: Session.User }
        let result = try JSONDecoder().decode(Credentials.self, from: data)
        return Session(origin: origin, captureBytes: captureBytes, token: result.token, user: result.user)
    }

    func logout(_ token: String) async throws {
        _ = try await request("auth/logout", token: token)
    }

    func save(_ page: SharedPage, token: String, replacing review: CaptureReview? = nil) async throws -> SaveResult {
        let bookmark: String
        let base: String?
        if let review {
            bookmark = review.bookmark
            base = review.base
        } else {
            var fields = ["url": page.url.absoluteString, "saved_via": "ios_share"]
            fields["title"] = page.title
            let data = try await request("bookmarks", token: token, json: fields)
            let saved = try JSONDecoder().decode(Mutation.self, from: data)
            switch saved.outcome {
            case .link_saved: return .link
            case .preserved, .queued: break
            default: throw KeepError.incompatible
            }
            guard page.html != nil else { return saved.outcome == .preserved ? .preserved : .queued }
            bookmark = saved.item.bookmark.id
            base = saved.item.completeID
        }
        guard let html = page.html, html.utf8.count <= captureBytes else {
            return base == nil ? .failedPending : .failedPreserved
        }
        do {
            let data = try await request("bookmarks/\(bookmark)/capture", token: token, html: html,
                                         base: base, approval: review?.candidate.approval)
            let result = try JSONDecoder().decode(Mutation.self, from: data)
            switch result.outcome {
            case .captured: return .captured
            case .unchanged: return .unchanged
            case .failed_pending: return .failedPending
            case .failed_preserved: return .failedPreserved
            case .stale: return .stale
            case .review:
                guard let candidate = result.review, let base else { throw KeepError.incompatible }
                return .review(CaptureReview(bookmark: bookmark, base: base, candidate: candidate))
            default: throw KeepError.incompatible
            }
        } catch KeepError.signIn {
            throw KeepError.signIn
        } catch {
            try Task.checkCancellation()
            return .unconfirmed
        }
    }
}
