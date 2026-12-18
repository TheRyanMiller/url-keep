import SwiftUI
import libxml2.HTMLparser

struct ArticleBlock: Identifiable {
    enum Kind: Equatable {
        case paragraph, heading(Int), quote, caption, code, rule, image(URL, String, CGSize?), note(String)
    }
    let id: Int
    let kind: Kind
    let text: AttributedString

    var noteKey: String? {
        if case .note(let number) = kind { return number }
        return nil
    }
}

/// Keep the block ID, so headings with the same title still lead to different passages.
struct ReaderSection<ID: Hashable>: Identifiable, Equatable {
    let id: ID
    let number: Int?
    let title: String
    let level: Int
    var saved = false
}

typealias ArticleSection = ReaderSection<Int>

extension ReaderSection where ID == Int {
    static func contents(_ blocks: [ArticleBlock]) -> [ArticleSection] {
        var sections = [ArticleSection]()
        for block in blocks {
            guard case .heading(let level) = block.kind else { continue }
            let title = String(block.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !title.isEmpty else { continue }
            sections.append(ArticleSection(id: block.id, number: sections.count + 1, title: title, level: level))
        }
        return sections
    }
}

// Parse the saved HTML as data. No browser, script execution or document fetches.
final class ArticleText {
    private struct Style {
        var kind: ArticleBlock.Kind = .paragraph
        var intent: InlinePresentationIntent = []
        var link: URL?
    }

    private var blocks: [ArticleBlock] = []
    private var notes = [String: AttributedString]()
    private var text = AttributedString()
    private var space = false
    private var lists = [Int?]()
    private var marker: String?
    private let base: URL

    private init(base: URL) { self.base = base }

    static func parse(_ html: Data, base: URL) throws -> [ArticleBlock] {
        let options = HTML_PARSE_RECOVER.rawValue | HTML_PARSE_NOERROR.rawValue |
            HTML_PARSE_NOWARNING.rawValue | HTML_PARSE_NONET.rawValue
        let doc = html.withUnsafeBytes { bytes in
            htmlReadMemory(bytes.baseAddress?.assumingMemoryBound(to: CChar.self), Int32(bytes.count),
                           nil, "UTF-8", Int32(options))
        }
        guard let doc else { throw KeepError.incompatible }
        defer { xmlFreeDoc(doc) }
        let reader = ArticleText(base: base)
        let root = xmlDocGetRootElement(doc)
        try reader.collectNotes(root, supplements: false)
        try reader.collectNotes(root, supplements: true)
        try reader.walk(root, Style())
        reader.flush(.paragraph)
        for number in reader.notes.keys.sorted(by: { $0.localizedStandardCompare($1) == .orderedAscending }) {
            guard let text = reader.notes[number] else { continue }
            reader.blocks.append(ArticleBlock(id: reader.blocks.count, kind: .note(number), text: text))
        }
        guard !reader.blocks.isEmpty else { throw KeepError.incompatible }
        return reader.blocks
    }

    private func noteKey(_ node: xmlNodePtr, _ attributeName: String) -> String? {
        guard let key = attribute(node, attributeName) else { return nil }
        let digits = key.dropFirst(key.hasPrefix("s") ? 1 : 0)
        guard digits.count <= 5, let number = Int(digits), number > 0, String(number) == digits else { return nil }
        return key
    }

    // Bind the numbered citations before reading linked explanations that use them.
    private func collectNotes(_ first: xmlNodePtr?, supplements: Bool) throws {
        var next = first
        while let node = next {
            next = node.pointee.next
            guard node.pointee.type == XML_ELEMENT_NODE else { continue }
            try Task.checkCancellation()
            if String(cString: node.pointee.name) == "div",
               let number = noteKey(node, "data-keep-note") {
                guard number.hasPrefix("s") == supplements, notes[number] == nil else { continue }
                let note = ArticleText(base: base)
                if supplements { note.notes = notes }
                try note.walk(node.pointee.children, Style())
                note.flush(.paragraph)
                var text = AttributedString()
                for block in note.blocks where !block.text.characters.isEmpty {
                    if !text.characters.isEmpty { text += AttributedString("\n\n") }
                    text += block.text
                }
                if !text.characters.isEmpty { notes[number] = text }
            } else {
                try collectNotes(node.pointee.children, supplements: supplements)
            }
        }
    }

    private func attribute(_ node: xmlNodePtr, _ name: String) -> String? {
        guard let raw = xmlGetProp(node, name) else { return nil }
        defer { xmlFree(raw) }
        return String(cString: raw)
    }

    // The photo's shape, so the reader can hold its place before it loads.
    private func size(_ node: xmlNodePtr) -> CGSize? {
        guard let width = attribute(node, "width").flatMap(Double.init),
              let height = attribute(node, "height").flatMap(Double.init), width > 0, height > 0 else { return nil }
        return CGSize(width: width, height: height)
    }

    private func address(_ value: String?) -> URL? {
        guard let value, !value.isEmpty, !value.hasPrefix("#"),
              let url = URL(string: value, relativeTo: base)?.absoluteURL else { return nil }
        return SharedPage(url)?.url
    }

    private func flush(_ kind: ArticleBlock.Kind, force: Bool = false) {
        if force || !text.characters.isEmpty {
            blocks.append(ArticleBlock(id: blocks.count, kind: kind, text: text))
        }
        text = AttributedString()
        space = false
    }

    private static let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    private func append(_ raw: String, _ style: Style) {
        guard style.kind != .code, !style.intent.contains(.code),
              raw.contains("://") || raw.localizedCaseInsensitiveContains("www."),
              let links = Self.links else { appendPart(raw, style); return }
        let line = raw as NSString
        var start = 0
        for match in links.matches(in: raw, range: NSRange(location: 0, length: line.length)) {
            guard let url = match.url, let host = url.host, SharedPage(url) != nil,
                  style.link == nil || line.substring(with: match.range) == raw.trimmingCharacters(in: .whitespacesAndNewlines)
            else { continue }
            if match.range.location > start {
                appendPart(line.substring(with: NSRange(location: start, length: match.range.location - start)), style)
            }
            var link = style
            link.link = style.link ?? url
            appendPart(host.hasPrefix("www.") ? String(host.dropFirst(4)) : host, link)
            start = NSMaxRange(match.range)
        }
        appendPart(line.substring(from: start), style)
    }

    private func appendPart(_ raw: String, _ style: Style) {
        var value = raw
        if style.kind != .code {
            let words = raw.split(whereSeparator: { $0.isWhitespace })
            guard !words.isEmpty else { space = space || !raw.isEmpty; return }
            if (space || raw.first?.isWhitespace == true), !text.characters.isEmpty,
               text.characters.last != "\n" {
                var gap = AttributedString(" ")
                if let link = style.link, text.runs.last?.link == link { gap.link = link }
                text += gap
            }
            value = words.joined(separator: " ")
            space = raw.last?.isWhitespace == true
        }
        if let marker {
            text += AttributedString(marker)
            self.marker = nil
        }
        var part = AttributedString(value)
        part.inlinePresentationIntent = style.intent
        if let url = style.link {
            part.link = url
            part.underlineStyle = .single
        }
        text += part
    }

    private func walk(_ first: xmlNodePtr?, _ parent: Style) throws {
        var next = first
        while let node = next {
            try Task.checkCancellation()
            next = node.pointee.next
            if node.pointee.type == XML_TEXT_NODE, let content = node.pointee.content {
                append(String(cString: content), parent)
                continue
            }
            guard node.pointee.type == XML_ELEMENT_NODE else { continue }
            let tag = String(cString: node.pointee.name)
            if tag == "div", let number = noteKey(node, "data-keep-note"), notes[number] != nil { continue }
            if tag == "a", let number = noteKey(node, "data-keep-ref"), notes[number] != nil {
                var reference = parent
                reference.link = URL(string: "url-keep-note:\(number)")
                if number.hasPrefix("s") {
                    try walk(node.pointee.children, reference)
                    continue
                }
                let digits = Array("⁰¹²³⁴⁵⁶⁷⁸⁹")
                appendPart(String(String(number).compactMap { $0.wholeNumberValue.map { digits[$0] } }), reference)
                continue
            }
            var style = parent
            var block = false
            switch tag {
            case "head", "script", "style", "iframe", "object", "svg", "template": continue
            case "h1", "h2", "h3", "h4", "h5", "h6":
                style.kind = .heading(Int(tag.suffix(1)) ?? 2)
                block = true
            case "p", "div", "figure", "tr", "table": block = true
            case "blockquote": block = true; style.kind = .quote
            case "pre": block = true; style.kind = .code
            case "figcaption": block = true; style.kind = .caption
            case "b", "strong": style.intent.insert(.stronglyEmphasized)
            case "i", "em": style.intent.insert(.emphasized)
            case "del": style.intent.insert(.strikethrough)
            case "code": style.intent.insert(.code)
            case "a": style.link = address(attribute(node, "href"))
            case "ul", "ol":
                block = true
                lists.append(tag == "ol" ? 1 : nil)
            case "li":
                flush(parent.kind)
                if let count = lists.last ?? nil {
                    marker = "\(count). "
                    lists[lists.count - 1] = count + 1
                } else { marker = "• " }
            case "th", "td":
                if !text.characters.isEmpty { append(" · ", style) }
                if tag == "th" { style.intent.insert(.stronglyEmphasized) }
            case "br": text += AttributedString("\n"); space = false
            case "hr": flush(parent.kind); flush(.rule, force: true)
            case "img":
                let alt = attribute(node, "alt") ?? ""
                if let url = address(attribute(node, "src")) {
                    flush(parent.kind)
                    flush(.image(url, alt, size(node)), force: true)
                } else { append(alt, style) }
            default: break
            }
            if block { flush(parent.kind) }
            try walk(node.pointee.children, style)
            if block || tag == "li" { flush(style.kind) }
            if tag == "li" { marker = nil }
            if tag == "ul" || tag == "ol" { lists.removeLast() }
        }
    }
}

struct ArticlePreview {
    let photo: ArticleBlock?
    let excerpt: ArticleBlock?
    let remaining: [ArticleBlock]

    init(_ blocks: [ArticleBlock]) {
        let image = blocks.first { if case .image = $0.kind { return true }; return false }
        let first = blocks.first { $0.kind == .paragraph }
        photo = image
        excerpt = first
        remaining = blocks.filter { $0.id != image?.id && $0.id != first?.id }
    }
}
