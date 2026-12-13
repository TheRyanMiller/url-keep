import Foundation

struct Instance: Codable {
    struct Capabilities: Codable, Equatable {
        let narration: Bool
        let public_sharing: Bool
    }
    let capabilities: Capabilities
    struct Limits: Codable { let capture_bytes: Int }
    let id: String
    let epoch: String
    let `protocol`: Int
    let setup_required: Bool
    let limits: Limits
}

struct Session: Codable {
    let origin: URL
    let instance: Instance
    let libraryID: UUID
    struct User: Codable {
        let id: String
        let email: String
    }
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
    case queued, preserved, link, video, unchanged, failedPending, failedPreserved, unconfirmed, stale, waiting
    case captured(minutes: Int?, preview: Bool)
    case review(CaptureReview)

    var message: String {
        switch self {
        case .captured(_, true): "Saved · preview only"
        case .captured(let minutes?, _): "Saved · \(minutes) min read"
        case .captured: "Page saved"
        case .waiting: "Saved on iPhone · sends when online"
        case .queued: "Link saved · preparing reader"
        case .preserved: "Kept saved copy"
        case .link: "Link saved"
        case .video: "Video saved"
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
    case signIn, credentials, storage, unsupported, server, address, incompatible, limited, invalidCode, changed, invalidRequest
    case rejectedLink, wrongServer, invalidShare, unavailable, noServer, previewOnly

    var errorDescription: String? {
        switch self {
        case .noServer: "No URL Keep server found at this address. Check it and try again."
        case .wrongServer: "Use the server address shown in URL Keep web settings."
        case .invalidShare: "Couldn’t confirm the reader link. If it’s live, Stop sharing turns it off."
        case .previewOnly: "Only a preview of this article was saved, so its reader view can’t be shared."
        case .rejectedLink: "The server rejected this link. Try sharing the original webpage."
        case .unavailable: "This saved copy is no longer available. Refresh your library."
        case .address: "Enter an HTTPS server address without a path or credentials."
        case .incompatible: "This server doesn’t support URL Keep protocol 1."
        case .invalidCode: "Check the email and code. The code may have expired."
        case .changed: "The saved copy changed. Refresh your library and try again."
        case .invalidRequest: "Check your entry and try again."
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
        struct Bookmark: Decodable { let id: String; let bucket: String? }
        struct Article: Decodable {
            let id: String
            let status: String
            let word_count: Int?
            let preview: Bool?
        }
        let bookmark: Bookmark
        let article: Article?
        var completeID: String? { article?.status == "complete" ? article?.id : nil }
        var minutes: Int? {
            guard completeID != nil, let words = article?.word_count, words > 0 else { return nil }
            return Int(ceil(Double(words) / 230))
        }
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
    static let session: URLSession = {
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
              let scheme = parts.scheme?.lowercased(),
              scheme == "https" ||
                (scheme == "http" && ["localhost","127.0.0.1","[::1]"].contains(host.lowercased())) else {
            throw KeepError.address
        }
        parts.scheme = scheme
        parts.host = host.lowercased()
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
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

    // Only the credential-free discovery step may change hosts. A server can
    // advertise its canonical www spelling or redirect that precise endpoint.
    func serverFor(_ address: URL, path: String) throws -> URL {
        guard var parts = URLComponents(url: address, resolvingAgainstBaseURL: false),
              parts.percentEncodedPath == path else { throw KeepError.wrongServer }
        parts.path = ""
        guard let raw = parts.string, let target = try? Self.server(raw),
              let current = try? Self.server(origin.absoluteString) else { throw KeepError.wrongServer }
        if target == current { return target }
        guard current.scheme == "https", target.scheme == "https", target.port == current.port,
              let host = current.host, let other = target.host,
              host == "www." + other || other == "www." + host else { throw KeepError.wrongServer }
        return target
    }

    func connect(allowAlias: Bool = true) async throws -> (client: KeepClient, info: Instance) {
        var client = self
        for _ in 0...1 {
            let url = client.origin.appending(path: "api/instance")
            let (data, response) = try await send(URLRequest(url: url, timeoutInterval: 15))
            try Task.checkCancellation()
            guard let http = response as? HTTPURLResponse else { throw KeepError.server }
            let redirect = [301, 302, 303, 307, 308].contains(http.statusCode)
            if !redirect {
                do { try Self.validate(http, authenticated: false) }
                catch KeepError.unavailable { throw KeepError.noServer }
            }
            if let location = http.value(forHTTPHeaderField: redirect ? "Location" : "Content-Location") {
                guard let address = URL(string: location, relativeTo: url)?.absoluteURL else { throw KeepError.wrongServer }
                let target = try serverFor(address, path: "/api/instance")
                if allowAlias && target != client.origin {
                    client = KeepClient(origin: target, send: send)
                    continue
                }
            }
            guard !redirect else { throw KeepError.wrongServer }
            guard let info = try? JSONDecoder().decode(Instance.self, from: data),
                  info.protocol == 1, info.id.count == 32, info.epoch.count == 32,
                  info.limits.capture_bytes > 0 else { throw KeepError.incompatible }
            return (client, info)
        }
        throw KeepError.wrongServer
    }

    func discover() async throws -> Instance {
        // Never follow a redirect for an established session.
        try await connect(allowAlias: false).info
    }

    func request(_ path: String, method: String = "GET", token: String? = nil,
                 query: [URLQueryItem] = [],
                 json: [String: String]? = nil, jsonData: Data? = nil, html: String? = nil,
                 base: String? = nil, approval: String? = nil,
                 allowMissing: Bool = false) async throws -> Data {
        try Task.checkCancellation()
        var url = origin.appending(path: "api").appending(path: path)
        if !query.isEmpty {
            // The server parses query strings as form data. Preserve literal plus signs in URLs.
            guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw KeepError.address }
            parts.queryItems = query
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            guard let result = parts.url else { throw KeepError.address }
            url = result
        }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = method
        if path == "auth/redeem" {
            request.setValue("1", forHTTPHeaderField: "X-URL-Keep")
            request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let html {
            request.setValue("text/html; charset=utf-8", forHTTPHeaderField: "Content-Type")
            request.setValue(base, forHTTPHeaderField: "X-URL-Keep-Base")
            request.setValue(approval, forHTTPHeaderField: "X-URL-Keep-Replace")
            request.httpBody = Data(html.utf8)
        } else if let body = try jsonData ?? json.map({ try JSONEncoder().encode($0) }) {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, response) = try await send(request)
        try Task.checkCancellation()
        if allowMissing && Self.reportsMissing(response, data) { return Data() }
        if Self.status(response) == 409 && Self.errorCode(data) == "preview_only" { throw KeepError.previewOnly }
        do { try Self.validate(response, authenticated: token != nil) }
        catch KeepError.invalidRequest where path == "bookmarks" { throw KeepError.rejectedLink }
        return data
    }

    // Only a route that exists answers with this error body. A route an older
    // server lacks answers a plain 404, which must still fail.
    private static func reportsMissing(_ response: URLResponse, _ data: Data) -> Bool {
        status(response) == 404 && errorCode(data) == "not_found"
    }

    private static func status(_ response: URLResponse) -> Int? { (response as? HTTPURLResponse)?.statusCode }

    private static func errorCode(_ data: Data) -> String? {
        struct Failure: Decodable {
            struct Detail: Decodable { let code: String }
            let error: Detail
        }
        return (try? JSONDecoder().decode(Failure.self, from: data))?.error.code
    }

    static func validate(_ response: URLResponse, authenticated: Bool) throws {
        guard let http = response as? HTTPURLResponse else { throw KeepError.server }
        if http.statusCode == 429 { throw KeepError.limited }
        if http.statusCode == 401 { throw authenticated ? KeepError.signIn : KeepError.credentials }
        if http.statusCode == 400 { throw KeepError.invalidRequest }
        if http.statusCode == 404 { throw KeepError.unavailable }
        if http.statusCode == 409 { throw KeepError.changed }
        guard (200..<300).contains(http.statusCode) else { throw KeepError.server }
    }

    func redeem(email: String, password: String, code: String) async throws {
        do {
            _ = try await request("auth/redeem", method: "POST", json: [
                "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
                "password": password, "code": code.trimmingCharacters(in: .whitespacesAndNewlines)
            ])
        } catch KeepError.invalidRequest { throw KeepError.invalidCode }
    }

    func login(email: String, password: String, instance: Instance) async throws -> Session {
        let data = try await request("auth/login", method: "POST", json: [
            "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
            "password": password, "client_name": "URL Keep for iPhone"
        ])
        struct Credentials: Decodable { let token: String; let user: Session.User }
        let result = try JSONDecoder().decode(Credentials.self, from: data)
        return Session(origin: origin, instance: instance, libraryID: UUID(), token: result.token, user: result.user)
    }

    func logout(_ token: String) async throws {
        _ = try await request("auth/logout", method: "POST", token: token)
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
            let data = try await request("bookmarks", method: "POST", token: token, json: fields)
            let saved = try JSONDecoder().decode(Mutation.self, from: data)
            switch saved.outcome {
            case .link_saved: return saved.item.bookmark.bucket == "videos" ? .video : .link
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
            let data = try await request("bookmarks/\(bookmark)/capture", method: "PUT", token: token, html: html,
                                         base: base, approval: review?.candidate.approval)
            let result = try JSONDecoder().decode(Mutation.self, from: data)
            switch result.outcome {
            case .captured: return .captured(minutes: result.item.minutes, preview: result.item.article?.preview == true)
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
