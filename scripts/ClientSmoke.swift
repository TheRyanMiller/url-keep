import Foundation

// Exercise the same client compiled into the iPhone app and Share extension.
@main
enum ClientSmoke {
    static func main() async throws {
        let origin = try KeepClient.server(CommandLine.arguments[1])
        let (client, info) = try await KeepClient(origin: origin).connect()
        let session = try await client.login(email: "owner@example.com", password: "testing password", instance: info)
        let html = "<article><h1>Example</h1><p>" +
            String(repeating: "Subscriber article from the loaded page. ", count: 50) + "</p></article>"
        let page = SharedPage(URL(string: "https://news.example/saved")!, html: html)!
        guard info.limits.capture_bytes >= html.utf8.count else { throw KeepError.server }
        switch try await client.save(page, token: session.token) {
        case .captured, .unchanged: break
        default: throw KeepError.server
        }
        let library = LibraryAPI(session)
        guard let snapshot = try await library.sync(after: nil),
              let entry = snapshot.entries.first(where: { $0.bookmark.url == page.url }),
              let article = entry.readable,
              try await library.sync(after: snapshot) == nil,
              try await String(decoding: library.body(article.id), as: UTF8.self).contains("Subscriber article"),
              try await library.share(entry, publish: true) != nil else { throw KeepError.server }
        try await library.revoke(entry)
        // Insert the URL as seen by a browser, before Foundation escapes it.
        let raw = "https://www.youtube.com/watch?v=Abc12345xyz&tag=[a|b]"
        _ = try await client.request("bookmarks", method: "POST", token: session.token,
                                     json: ["url": raw, "saved_via": "ios_share"])
        guard let updated = try await library.sync(after: snapshot),
              let video = updated.entries.first(where: { $0.bookmark.url.host == "www.youtube.com" }) else {
            throw KeepError.server
        }
        guard video.bookmark.video?.provider == "youtube", video.bookmark.downloadable == true else {
            throw KeepError.incompatible
        }
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let videos = VideoLibrary(api: library, root: root)
        videos.open()
        videos.reconcile(updated.entries)
        guard videos.used == 0, videos.downloading == nil else { throw KeepError.server }
        videos.record(video.id, position: 57, duration: 132, watched: false)
        await videos.sync().value
        guard videos.point(video.id).sequence > 0 else { throw KeepError.server }
        videos.download(video)
        for _ in 0..<100 where videos.downloading != nil { try await Task.sleep(for: .milliseconds(100)) }
        guard let file = videos.local(video.id),
              try Data(contentsOf: file) == Data("0000ftypisomfixture".utf8) else {
            print("Video transfer failed", videos.error ?? "no file")
            throw KeepError.server
        }
        let offline = VideoLibrary(api: library, root: root)
        offline.open()
        guard offline.local(video.id) == file, offline.point(video.id).position == 57 else { throw KeepError.server }
        offline.remove([video.id])
        guard offline.used == 0, !FileManager.default.fileExists(atPath: file.path),
              offline.point(video.id).position == 57 else { throw KeepError.server }
        try await library.remove(video)
        try await library.remove(video) // Already gone: still a success.
        guard let final = try await library.sync(after: updated),
              Set(final.entries.map(\.id)) == Set(snapshot.entries.map(\.id)) else { throw KeepError.server }
        try await client.logout(session.token)
        print("Swift capture, reader sync, video transfer, watch progress, publishing and deletion verified at", origin)
    }
}
