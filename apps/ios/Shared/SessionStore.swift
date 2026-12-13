import Foundation
import Security

enum SessionStore {
    // Both targets declare the same first Keychain group. No App Group files,
    // cookies, or pasteboard handoff are needed.
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrAccount as String: "session",
         kSecAttrService as String: "url-keep.connection"]
    }

    static func read() throws -> Session? {
        var search = query
        search[kSecReturnData as String] = true
        var value: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else { throw KeepError.storage }
        return try? JSONDecoder().decode(Session.self, from: data)
    }

    static func write(_ session: Session) throws {
        let fields: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(session),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(fields) { _, value in value }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw KeepError.storage }
        } else if status != errSecSuccess {
            throw KeepError.storage
        }
    }

    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeepError.storage }
    }
}
