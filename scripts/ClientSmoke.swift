import Foundation

// Exercise the same client compiled into the iPhone app and Share extension.
@main
enum ClientSmoke {
    static func main() async throws {
        let origin = try KeepClient.server(CommandLine.arguments[1])
        let client = KeepClient(origin: origin)
        let info = try await client.discover()
        let session = try await client.login(email: "owner@example.com", password: "testing password")
        let html = "<article><h1>Example</h1><p>" +
            String(repeating: "Subscriber article from the loaded page. ", count: 50) + "</p></article>"
        let page = SharedPage(URL(string: "https://news.example/saved")!, html: html)!
        guard info.limits.capture_bytes >= html.utf8.count,
              [SaveResult.captured, .unchanged].contains(try await client.save(page, token: session.token)) else {
            throw KeepError.server
        }
        try await client.logout(session.token)
        print("Swift capture verified at", origin)
    }
}
