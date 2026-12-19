import Foundation

struct Instance: Codable {
    struct Capabilities: Codable, Equatable {
        let narration: Bool
        let public_sharing: Bool
        let x_threads: Bool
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

extension URL {
    // Same post identities as shared/x.ts. Keep the exact URL for Open original.
    var xAddress: (id: String, handle: String?, article: Bool)? {
        guard let scheme = scheme?.lowercased(), ["http", "https"].contains(scheme),
              user == nil, password == nil, port == nil || port == (scheme == "https" ? 443 : 80),
              host?.lowercased().wholeMatch(of: #/(?:(?:www|mobile|m)\.)?(?:x\.com|twitter\.com|fxtwitter\.com|fixupx\.com)/#) != nil,
              let match = path(percentEncoded: true).wholeMatch(of:
                #/(?i)\/(?:([a-z0-9_]{1,15})\/(?:status|article)|i\/web\/status)\/([1-9][0-9]{0,19})(?:\/(?:photo|video)\/[1-9][0-9]?)?\/?/#)
        else { return nil }
        let handle = match.1.map(String.init)
        return (String(match.2), handle?.lowercased() == "i" ? nil : handle, path.lowercased().contains("/article/"))
    }

    // The native share and the address after a publisher sign-in can differ
    // by this one attribution tag. Never strip an article selector or gift link.
    var articleAddress: URL {
        guard scheme == "https", ["www.nytimes.com", "nytimes.com"].contains(host?.lowercased()),
              port == nil, path.wholeMatch(of: #/\/\d{4}\/\d{2}\/\d{2}\/.+\.html/#) != nil,
              var parts = URLComponents(url: self, resolvingAgainstBaseURL: false),
              parts.percentEncodedQuery == "smid=nytcore-ios-share" else { return self }
        parts.query = nil
        return parts.url ?? self
    }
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
        self.html = url.xAddress == nil ? html.flatMap { (1...Self.maxBytes).contains($0.utf8.count) ? $0 : nil } : nil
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
    case queued, preserved, link, video, unchanged, failedPending, failedPreserved, stale, waiting
    case captured(minutes: Int?, preview: Bool)
    case review(CaptureReview)
    // The bookmark is saved but the server couldn't be reached with the page. `base` is the
    // copy the bookmark had, which is the only one a later try may replace.
    case unconfirmed(bookmark: String, base: String?)

    var message: String {
        switch self {
        case .captured(_, true): "Saved · possible preview"
        case .captured(let minutes?, _): "Saved · \(minutes) min read"
        case .captured: "Page saved"
        case .waiting: "Saved on iPhone · Open URL Keep to send"
        case .queued: "Link saved · preparing reader"
        case .preserved: "Kept saved copy"
        case .link: "Link saved"
        case .video: "Video saved"
        case .unchanged: "This page is already saved"
        case .failedPending: "Page capture failed. The server will try the link."
        case .failedPreserved: "Page capture failed. Kept saved copy."
        case .unconfirmed: "Link saved. Couldn’t confirm page upload."
        case .stale: "The copy changed. Share again to review."
        case .review: "Review new copy"
        }
    }

    var needsAttention: Bool {
        switch self {
        case .failedPending, .failedPreserved, .stale, .unconfirmed, .review: true
        default: false
        }
    }

    // A copy was made of the page, whole or a possible preview.
    var captured: Bool {
        if case .captured = self { true } else { false }
    }

    // The page is saved whole: the copy it became, or the one it matched.
    var whole: Bool {
        switch self {
        case .captured(_, false), .unchanged: true
        default: false
        }
    }

    // One word for it, with nothing of the page in it.
    var word: String {
        switch self {
        case .captured(_, true): "preview"
        case .captured: "whole"
        case .unchanged: "unchanged"
        case .review: "shorter"
        case .stale: "stale"
        case .failedPending, .failedPreserved: "unreadable"
        default: "other"
        }
    }
}

enum KeepError: LocalizedError {
    case signIn, credentials, storage, unsupported, server, address, incompatible, limited, invalidCode, changed, invalidRequest
    case rejectedLink, wrongServer, invalidShare, unavailable, noServer, locked

    var errorDescription: String? {
        switch self {
        case .locked: "Unlock this device and try again."
        case .noServer: "No URL Keep server found at this address. Check it and try again."
        case .wrongServer: "Use the server address shown in URL Keep web settings."
        case .invalidShare: "Couldn’t confirm the reader link. If it’s live, Stop sharing turns it off."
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
        struct Bookmark: Decodable {
            let id: String
            let bucket: String?
            let extraction_status: String?
        }
        struct Article: Decodable {
            let id: String
            let status: String
            let word_count: Int?
            let preview: Bool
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

    // How the save ended when the bookmark is all there is to send, or nil with a page to upload.
    func ended(for page: SharedPage) throws -> SaveResult? {
        switch outcome {
        case .link_saved: return item.bookmark.bucket == "videos" ? .video : .link
        case .preserved: return page.html == nil ? .preserved : nil
        case .queued: return page.html == nil ? .queued : nil
        default: throw KeepError.incompatible
        }
    }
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
                 base: String? = nil, approval: String? = nil, updated: String? = nil,
                 allowMissing: Bool = false, serverError: ((Int, String?) -> Error?)? = nil) async throws -> Data {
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
        request.setValue(updated, forHTTPHeaderField: "X-URL-Keep-Updated")
        request.setValue(base, forHTTPHeaderField: "X-URL-Keep-Base")
        if let html {
            request.setValue("text/html; charset=utf-8", forHTTPHeaderField: "Content-Type")
            request.setValue(approval, forHTTPHeaderField: "X-URL-Keep-Replace")
            request.httpBody = Data(html.utf8)
        } else if let body = try jsonData ?? json.map({ try JSONEncoder().encode($0) }) {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, response) = try await send(request)
        try Task.checkCancellation()
        do { try Self.validate(response, authenticated: token != nil) }
        catch KeepError.invalidRequest where path == "bookmarks" { throw KeepError.rejectedLink }
        catch KeepError.signIn { throw KeepError.signIn }
        catch KeepError.limited { throw KeepError.limited }
        catch {
            if allowMissing || serverError != nil {
                let code = Self.failureCode(data)
                // Only the API can confirm a bookmark is gone. A proxy can also return a plain 404.
                if allowMissing, case KeepError.unavailable = error, code == "not_found" { return Data() }
                if let http = response as? HTTPURLResponse, let mapped = serverError?(http.statusCode, code) { throw mapped }
            }
            throw error
        }
        return data
    }

    static func failureCode(_ data: Data) -> String? {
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
        if http.statusCode == 404 { throw KeepError.unavailable }
        if http.statusCode == 409 { throw KeepError.changed }
        if (400..<500).contains(http.statusCode), http.statusCode != 408 {
            throw KeepError.invalidRequest
        }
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

    // An intentional save: the copy saved now is the one the page may replace.
    func save(_ page: SharedPage, token: String, replacing review: CaptureReview? = nil) async throws -> SaveResult {
        let bookmark: String
        let base: String?
        if let review {
            (bookmark, base) = (review.bookmark, review.base)
        } else {
            let saved = try await find(page, token: token)
            if let done = try saved.ended(for: page) { return done }
            (bookmark, base) = (saved.item.bookmark.id, saved.item.completeID)
        }
        do {
            return try await capture(page, bookmark: bookmark, base: base, approval: review?.candidate.approval,
                                     token: token)
        } catch where Outbox.later(error) {
            return .unconfirmed(bookmark: bookmark, base: base)
        }
    }

    // A share's first request, made as the sheet opens. It saves the link and records the bookmark
    // with the copy it has at this moment, the only one this share's page may replace, so a copy
    // saved from another device while the page loads here is never replaced. Returns how the save
    // ended when the link is all there is to it, such as a video, and nil when the page should follow.
    func link(_ item: inout QueuedSave, token: String) async throws -> SaveResult? {
        guard let page = item.page else { throw KeepError.unsupported }
        let saved = try await find(page, token: token)
        item.bookmark = saved.item.bookmark.id
        item.base = saved.item.completeID
        switch saved.outcome {
        case .link_saved: return saved.item.bookmark.bucket == "videos" ? .video : .link
        case .queued, .preserved: return nil
        default: throw KeepError.incompatible
        }
    }

    // Finishes a queued save as it stood when it was shared. It names the copy recorded then, or
    // none, and never the one the server holds now, so it can't replace a copy that came later.
    // No approval is sent. The item learns its bookmark once the server has answered.
    func retry(_ item: inout QueuedSave, token: String) async throws -> SaveResult {
        guard let page = item.page else { throw KeepError.unsupported }
        let bookmark: String
        if let known = item.bookmark {
            // The link reached the server and the page never arrived here. The server reads it itself.
            guard page.html != nil else { return .queued }
            bookmark = known
        } else {
            let saved = try await find(page, token: token)
            if let done = try saved.ended(for: page) { return done }
            bookmark = saved.item.bookmark.id
            item.bookmark = bookmark
        }
        var copy: String?
        let result = try await capture(page, bookmark: bookmark, base: item.base, fullOnly: item.fullOnly == true,
                                       token: token, copy: &copy)
        // The copy this page became, or already was, is the one a fuller page from the same share
        // may replace.
        switch result {
        case .captured, .unchanged: if let copy { item.base = copy }
        default: break
        }
        return result
    }

    // Creates the bookmark, or finds the one already saved for this address.
    private func find(_ page: SharedPage, token: String) async throws -> Mutation {
        var fields = ["url": page.url.absoluteString, "saved_via": "ios_share"]
        fields["title"] = page.title
        let data = try await request("bookmarks", method: "POST", token: token, json: fields)
        return try JSONDecoder().decode(Mutation.self, from: data)
    }

    // Review never writes. The server returns the version and proof for the text it extracted.
    func review(_ page: SharedPage, bookmark: String, token: String) async throws -> SaveResult {
        try await capture(page, bookmark: bookmark, base: nil, reviewOnly: true, token: token)
    }

    // Without a base the server takes the page only when the bookmark has no complete copy.
    private func capture(_ page: SharedPage, bookmark: String, base: String?, approval: String? = nil,
                         reviewOnly: Bool = false, fullOnly: Bool = false, token: String) async throws -> SaveResult {
        var copy: String?
        return try await capture(page, bookmark: bookmark, base: base, approval: approval, reviewOnly: reviewOnly,
                                 fullOnly: fullOnly, token: token, copy: &copy)
    }

    private func capture(_ page: SharedPage, bookmark: String, base: String?, approval: String? = nil,
                         reviewOnly: Bool = false, fullOnly: Bool = false, token: String,
                         copy: inout String?) async throws -> SaveResult {
        guard let html = page.html, html.utf8.count <= captureBytes else {
            return base == nil ? .failedPending : .failedPreserved
        }
        let query = reviewOnly ? [URLQueryItem(name: "review", value: "1")] :
            fullOnly ? [URLQueryItem(name: "full", value: "1")] : []
        let data = try await request("bookmarks/\(bookmark)/capture", method: "PUT", token: token,
                                     query: query,
                                     html: html, base: base, approval: approval)
        let result = try JSONDecoder().decode(Mutation.self, from: data)
        copy = result.item.completeID
        switch result.outcome {
        case .captured: return .captured(minutes: result.item.minutes, preview: result.item.article?.preview == true)
        case .unchanged: return .unchanged
        case .failed_pending: return .failedPending
        case .failed_preserved: return .failedPreserved
        case .stale: return .stale
        case .review:
            guard let candidate = result.review, let base = reviewOnly ? result.item.completeID : base,
                  result.item.bookmark.id == bookmark else { throw KeepError.incompatible }
            return .review(CaptureReview(bookmark: bookmark, base: base, candidate: candidate))
        default: throw KeepError.incompatible
        }
    }
}
