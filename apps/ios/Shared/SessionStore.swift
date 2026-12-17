import Foundation
import Security

enum SessionStore {
    // Both targets declare the same first Keychain group, so the session needs no
    // App Group files, cookies, or pasteboard handoff. Only saves made offline use the App Group.
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrAccount as String: "session",
         kSecAttrService as String: "url-keep.connection"]
    }

    private static func data() throws -> Data? {
        var search = query
        search[kSecReturnData as String] = true
        var value: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        // The sign-in opens with the device. Behind the lock screen it is closed, not gone.
        if status == errSecInteractionNotAllowed { throw KeepError.locked }
        guard status == errSecSuccess, let data = value as? Data else { throw KeepError.storage }
        return data
    }

    static func read() throws -> Session? {
        guard let data = try data() else { return nil }
        return try? JSONDecoder().decode(Session.self, from: data)
    }

    // An unusable session must never grant access. Its credential is only for logout.
    static func revokeUnusable(_ data: Data, send: @escaping KeepClient.Transport = {
        try await KeepClient.session.data(for: $0)
    }) async throws {
        struct Credential: Decodable { let origin: String; let token: String }
        let credential = try JSONDecoder().decode(Credential.self, from: data)
        let origin = try KeepClient.server(credential.origin)
        do { try await KeepClient(origin: origin, send: send).logout(credential.token) }
        catch KeepError.signIn { return }
    }

    static func retireUnusable() async throws -> Bool {
        guard let value = try data(), (try? JSONDecoder().decode(Session.self, from: value)) == nil else {
            return false
        }
        try await revokeUnusable(value)
        if try data() == value { try clear() }
        return true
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
