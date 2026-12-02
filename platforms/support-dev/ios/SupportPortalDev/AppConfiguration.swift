import Foundation
import CryptoKit

struct AppConfiguration: Decodable {
    let schemaVersion: Int
    let environment: String
    let reviewed: Bool
    let applicationId: String
    let origin: String
    let startPath: String
    let externalOrigins: [String]
    let reviewId: String?
    let reviewedBy: String?
    let expiresAt: String?

    enum ConfigurationError: Error { case unreviewed, invalidOrigin, invalidPath, invalidIdentity }
    static let productionHosts: Set<String> = ["support.abit.ai", "abitask.abit.ai", "devpulse.abit.ai", "erp.abit.ai"]

    static func load(bundle: Bundle = .main) throws -> AppConfiguration {
        guard let resource = bundle.url(forResource: "configuration", withExtension: "json"),
              bundle.bundleIdentifier == SupportBuildProfile.applicationId else {
            throw ConfigurationError.invalidIdentity
        }
        let data = try Data(contentsOf: resource)
        guard data.count <= 32768,
              SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == SupportBuildProfile.configurationSha256 else {
            throw ConfigurationError.unreviewed
        }
        let decoded = try JSONDecoder().decode(AppConfiguration.self, from: data)
        return try decoded.validated()
    }
    func validated() throws -> AppConfiguration {
        let production = SupportBuildProfile.environment == "PRODUCTION"
        guard (production || SupportBuildProfile.environment == "DEV"),
              schemaVersion == 1, environment == SupportBuildProfile.environment, reviewed else {
            throw ConfigurationError.unreviewed
        }
        guard applicationId == SupportBuildProfile.applicationId,
              (production ? applicationId != "ai.abit.supportportal.dev" : applicationId == "ai.abit.supportportal.dev") else {
            throw ConfigurationError.invalidIdentity
        }
        if production {
            guard let reviewId, let reviewedBy, let expiresAt,
                  [reviewId, reviewedBy].allSatisfy({ !$0.isEmpty && $0.count <= 180 &&
                    $0 == $0.trimmingCharacters(in: .whitespacesAndNewlines) &&
                    !$0.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) }),
                  let expiry = Self.expiryDate(expiresAt), expiry > Date() else { throw ConfigurationError.unreviewed }
        } else if reviewId != nil || reviewedBy != nil || expiresAt != nil { throw ConfigurationError.unreviewed }
        guard origin == SupportBuildProfile.origin, Self.validOrigin(origin, production: production) else {
            throw ConfigurationError.invalidOrigin
        }
        guard startPath.count <= 2048, startPath.hasPrefix("/"), !startPath.hasPrefix("//"), !startPath.contains("\\"),
              !startPath.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
              let url = URL(string: startPath, relativeTo: URL(string: origin)),
              isTrusted(url.absoluteURL) else { throw ConfigurationError.invalidPath }
        guard externalOrigins.count <= 20, Set(externalOrigins).count == externalOrigins.count,
              externalOrigins.allSatisfy({ Self.validOrigin($0, production: production) }), !externalOrigins.contains(origin) else {
            throw ConfigurationError.invalidOrigin
        }
        return self
    }
    static func expiryDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
    static func validOrigin(_ value: String, production: Bool = false) -> Bool {
        guard value.count <= 2048, value == value.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.contains("\\"), !value.unicodeScalars.contains(where: { $0.value < 33 || $0.value == 127 }),
              let c = URLComponents(string: value), c.scheme == "https", let host = c.host, !host.isEmpty,
              !host.hasSuffix("."), (production || !productionHosts.contains(host.lowercased())),
              c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
              c.path.isEmpty || c.path == "/", c.port == nil || (c.port! > 0 && c.port! < 65536) else { return false }
        return true
    }
    static func originKey(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased(),
              url.user == nil, url.password == nil else { return nil }
        return "https://" + host + ":" + String(url.port ?? 443)
    }
    var startURL: URL { URL(string: startPath, relativeTo: URL(string: origin))!.absoluteURL }
    var displayName: String { environment == "PRODUCTION" ? "Support" : "Support DEV" }
    func isTrusted(_ url: URL) -> Bool {
        guard let approved = URL(string: origin), let key = Self.originKey(url) else { return false }
        return key == Self.originKey(approved)
    }
    func isAllowedExternal(_ url: URL) -> Bool {
        guard let key = Self.originKey(url) else { return false }
        return externalOrigins.contains { URL(string: $0).flatMap(Self.originKey) == key }
    }
}
