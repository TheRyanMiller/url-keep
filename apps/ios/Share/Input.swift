import Foundation
import UniformTypeIdentifiers

enum ShareInput {
    static func read(_ items: [NSExtensionItem]) async throws -> SharedPage {
        let providers = items.flatMap { $0.attachments ?? [] }
        // Safari may supply a plain URL before its preprocessing results.
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier) {
            guard let plist = try? await provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? [String: Any],
                  let values = plist[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any],
                  let href = values["url"] as? String, let url = URL(string: href),
                  let page = SharedPage(url, title: values["title"] as? String, html: values["html"] as? String)
            else { continue }
            return page
        }
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            if provider.canLoadObject(ofClass: NSURL.self) {
                let object: URL? = await withCheckedContinuation { continuation in
                    provider.loadObject(ofClass: NSURL.self) { object, _ in
                        continuation.resume(returning: object as? URL)
                    }
                }
                if let object, let page = SharedPage(object) { return page }
            }
            guard let value = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) else { continue }
            let url = value as? URL
                ?? (value as? String).flatMap { URL(string: $0) }
                ?? (value as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
            if let url, let page = SharedPage(url) { return page }
        }
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            guard let value = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) else { continue }
            if let text = value as? String ?? (value as? Data).flatMap({ String(data: $0, encoding: .utf8) }),
               let page = fromText(text) { return page }
        }
        for item in items {
            if let text = item.attributedContentText?.string, let page = fromText(text) { return page }
        }
        throw KeepError.unsupported
    }

    static func fromText(_ text: String) -> SharedPage? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
        var first: SharedPage?
        var post: SharedPage?
        for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text),
                  text[range].lowercased().hasPrefix("http"),
                  let url = match.url, let page = SharedPage(url) else { continue }
            if first == nil { first = page }
            if let address = url.xAddress {
                // Multiple post links are ambiguous. Let the person share the intended URL.
                if let post, post.url.xAddress?.id != address.id { return nil }
                post = page
            }
        }
        return post ?? first
    }
}
