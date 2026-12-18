import Foundation
import Security
import WebKit

/// The reader's sign-ins to other sites, carried from the app to the share sheet.
///
/// Each of the two has its own WebKit sandbox, so a site the reader signed in to in the app's
/// publisher view is a stranger in the sheet. What a visit there left behind goes through the
/// Keychain group both targets declare: the cookies the pages on screen were sent or given, and
/// the local storage of the last one. No site is named and nothing leaves the iPhone. The sheet
/// takes up only what has been added since it last looked. It never shows a page, so nobody signs
/// in there, and it hands nothing back.
@MainActor
final class SiteSignIns {
    struct Cookie: Codable {
        let name: String
        let value: String
        let domain: String
        let path: String
        let secure: Bool
        let httpOnly: Bool
        // Nil lasts until the process that holds it ends, as it would in a browser.
        let expires: Date?
        let sameSite: String?
        var serial = 0

        init(_ cookie: HTTPCookie) {
            (name, value, domain, path) = (cookie.name, cookie.value, cookie.domain, cookie.path)
            (secure, httpOnly, expires) = (cookie.isSecure, cookie.isHTTPOnly, cookie.expiresDate)
            sameSite = cookie.sameSitePolicy?.rawValue
        }

        var place: String { [name, domain, path].joined(separator: "\n") }

        var made: HTTPCookie? {
            var fields: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: domain, .path: path]
            if secure { fields[.secure] = "TRUE" }
            if httpOnly { fields[HTTPCookiePropertyKey("HttpOnly")] = "TRUE" }
            if let expires { fields[.expires] = expires }
            if let sameSite { fields[.sameSitePolicy] = sameSite }
            return HTTPCookie(properties: fields)
        }

        // Whether a browser would send it to a page on this host.
        func sent(to host: String) -> Bool {
            let domain = (domain.hasPrefix(".") ? String(domain.dropFirst()) : domain).lowercased()
            return host == domain || host.hasSuffix("." + domain)
        }
    }

    struct Carried: Codable {
        // Another sign-in to URL Keep never receives it.
        var library: UUID
        // Counts each addition. A side that has seen this many has nothing to take up.
        var serial = 0
        var cookies = [Cookie]()
        // Local storage by origin, with the addition that brought it.
        var storage = [String: Stored]()
        struct Stored: Codable {
            var values: [String: String]
            var serial: Int
        }
    }

    /// Where the sign-ins wait for the other side.
    struct Place {
        let read: () -> Data?
        let write: (Data?) -> Void

        static let keychain: Place = {
            let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                        kSecAttrAccount as String: "carried",
                                        kSecAttrService as String: "url-keep.site-sign-ins"]
            return Place(read: {
                var search = query
                search[kSecReturnData as String] = true
                var value: CFTypeRef?
                return SecItemCopyMatching(search as CFDictionary, &value) == errSecSuccess ? value as? Data : nil
            }, write: { data in
                guard let data else { SecItemDelete(query as CFDictionary); return }
                let fields: [String: Any] = [kSecValueData as String: data,
                                             kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
                if SecItemUpdate(query as CFDictionary, fields as CFDictionary) == errSecItemNotFound {
                    SecItemAdd(query.merging(fields) { _, value in value } as CFDictionary, nil)
                }
            })
        }()
    }

    // What one page may bring with it. A sign-in is a few short values, never a page's whole cache.
    static let storageLimit = 65_536
    static let valueLimit = 8_192

    private let library: UUID
    private let place: Place
    // How much of what is carried this side already holds. Each process keeps its own count.
    private let seen: UserDefaults
    private var key: String { "siteSignIns." + library.uuidString }
    // The store's cookies when the reader was shown a page, to tell what their visit changed.
    private var before: [String: String]?

    init(for library: UUID, place: Place = .keychain, seen: UserDefaults = .standard) {
        (self.library, self.place, self.seen) = (library, place, seen)
    }

    private func carried() -> Carried {
        guard let data = place.read(), let carried = try? PropertyListDecoder().decode(Carried.self, from: data),
              carried.library == library else { return Carried(library: library) }
        return carried
    }

    /// Takes up what the other side has added since this side last looked. Called before a page
    /// opens, and with `watching` where the reader is about to be shown it and may sign in.
    func adopt(into sites: WKWebsiteDataStore, watching: Bool = false) async {
        let carried = carried()
        // A count behind this side's means what was carried is gone. Whatever comes next is new.
        let last = min(seen.integer(forKey: key), carried.serial)
        for cookie in carried.cookies where cookie.serial > last && (cookie.expires ?? .distantFuture) > .now {
            if let made = cookie.made { await sites.httpCookieStore.setCookie(made) }
        }
        for (origin, stored) in carried.storage where stored.serial > last {
            await Self.keep(stored.values, at: origin, in: sites)
        }
        seen.set(carried.serial, forKey: key)
        guard watching else { return }
        before = Dictionary(await sites.httpCookieStore.allCookies().map { (Cookie($0).place, $0.value) }) { $1 }
    }

    /// Gives the other side what this visit left: the cookies its pages were sent, any cookie that
    /// changed while they were open, and the local storage of the page on screen. What another
    /// service keeps, after the page handed a sign-in to it in a window, stays here.
    func publish(from capture: PageCapture) async {
        let sites = capture.web.configuration.websiteDataStore
        var next = carried()
        // False when the other side added something during this visit. This side takes that up next time.
        let current = seen.integer(forKey: key) == next.serial
        next.serial += 1
        var changed = false
        for var cookie in await sites.httpCookieStore.allCookies().map(Cookie.init)
        where capture.visited.contains(where: cookie.sent) || before.map({ $0[cookie.place] != cookie.value }) == true {
            if capture.apart.contains(where: cookie.sent), !capture.visited.contains(where: cookie.sent) { continue }
            if let index = next.cookies.firstIndex(where: { $0.place == cookie.place }) {
                if next.cookies[index].value == cookie.value && next.cookies[index].expires == cookie.expires { continue }
                next.cookies.remove(at: index)
            }
            cookie.serial = next.serial
            next.cookies.append(cookie)
            changed = true
        }
        if let (origin, values) = await Self.storage(of: capture.web), !values.isEmpty,
           next.storage[origin]?.values != values {
            next.storage[origin] = .init(values: values, serial: next.serial)
            changed = true
        }
        guard changed else { return }
        next.cookies.removeAll { ($0.expires ?? .distantFuture) <= .now }
        guard let data = try? PropertyListEncoder().encode(next) else { return }
        place.write(data)
        if current { seen.set(next.serial, forKey: key) }
    }

    /// The reader asked to forget website sign-ins. The count stays, so later additions still count as new.
    func forget() {
        var carried = carried()
        guard !carried.cookies.isEmpty || !carried.storage.isEmpty else { return }
        (carried.cookies, carried.storage) = ([], [:])
        if let data = try? PropertyListEncoder().encode(carried) { place.write(data) }
    }

    /// The reader signed out of URL Keep.
    func end() {
        place.write(nil)
        seen.removeObject(forKey: key)
    }

    // The page's own short values. Long ones are caches, and are left behind.
    private static func storage(of web: WKWebView) async -> (String, [String: String])? {
        guard let found = try? await web.callAsyncJavaScript("""
            if (!/^https?:$/.test(location.protocol)) return null;
            const kept = {};
            let room = total;
            for (const [key, value] of Object.entries(localStorage).sort((a, b) => a[1].length - b[1].length)) {
                const size = key.length + value.length;
                if (size > each || size > room) break;
                kept[key] = value;
                room -= size;
            }
            return [location.origin, kept];
            """, arguments: ["total": storageLimit, "each": valueLimit], in: nil, contentWorld: .defaultClient) as? [Any],
              let origin = found.first as? String, let values = found.last as? [String: String] else { return nil }
        return (origin, values)
    }

    // Local storage can only be written by a page of its own origin. An empty one, never sent for,
    // stands in for the site.
    private static func keep(_ values: [String: String], at origin: String, in sites: WKWebsiteDataStore) async {
        guard let base = URL(string: origin) else { return }
        let options = WKWebViewConfiguration()
        options.websiteDataStore = sites
        let page = WKWebView(frame: .zero, configuration: options)
        page.loadHTMLString("<!doctype html><title></title>", baseURL: base)
        // On iOS 26 isLoading can turn false before WebKit commits the base URL.
        // Wait for the intended page, then check the full origin inside it.
        for _ in 0..<100 where page.isLoading || page.url?.host != base.host {
            try? await Task.sleep(for: .milliseconds(20))
        }
        _ = try? await page.callAsyncJavaScript("""
            if (location.origin !== origin) return false;
            for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
            return true;
            """, arguments: ["origin": origin, "values": values], in: nil, contentWorld: .defaultClient)
    }
}
