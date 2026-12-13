import Foundation

// Exercise the same client compiled into the iPhone app and Share extension.
@main
enum ClientSmoke {
    static func main() async throws {
        let origin = try KeepClient.server(CommandLine.arguments[1])
        let client = KeepClient(origin: origin)
        let info = try await client.discover()
        let session = try await client.login(email: "owner@example.com", password: "testing password", instance: info)
        let html = "<article><h1>Example</h1><p>" +
            String(repeating: "Subscriber article from the loaded page. ", count: 50) + "</p></article>"
        let page = SharedPage(URL(string: "https://news.example/saved")!, html: html)!
        guard info.limits.capture_bytes >= html.utf8.count,
              [SaveResult.captured, .unchanged].contains(try await client.save(page, token: session.token)) else {
            throw KeepError.server
        }
        let library = LibraryAPI(session)
        guard let snapshot = try await library.sync(after: nil),
              let entry = snapshot.entries.first(where: { $0.bookmark.url == page.url }),
              let article = entry.readable,
              try await library.sync(after: snapshot) == nil,
              try await String(decoding: library.body(article.id), as: UTF8.self).contains("Subscriber article"),
              try await library.share(entry, publish: true) != nil else { throw KeepError.server }
        try await library.revoke(entry)
        try await client.logout(session.token)
        print("Swift capture, reader sync and publishing verified at", origin)
    }
}
