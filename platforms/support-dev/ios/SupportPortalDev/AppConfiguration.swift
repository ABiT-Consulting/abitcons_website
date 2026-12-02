import Foundation

struct AppConfiguration: Decodable {
    let schemaVersion: Int
    let environment: String
    let reviewed: Bool
    let applicationId: String
    let origin: String
    let startPath: String
    let externalOrigins: [String]

    enum ConfigurationError: Error { case unreviewed, invalidOrigin, invalidPath, invalidIdentity }
    static let productionHosts: Set<String> = ["support.abit.ai", "abitask.abit.ai", "devpulse.abit.ai", "erp.abit.ai"]

    static func load(bundle: Bundle = .main) throws -> AppConfiguration {
        guard let resource = bundle.url(forResource: "configuration", withExtension: "json") else {
            throw ConfigurationError.unreviewed
        }
        let decoded = try JSONDecoder().decode(AppConfiguration.self, from: Data(contentsOf: resource))
        return try decoded.validated()
    }
    func validated() throws -> AppConfiguration {
        guard schemaVersion == 1, environment == "DEV", reviewed else { throw ConfigurationError.unreviewed }
        guard applicationId == "ai.abit.supportportal.dev" else { throw ConfigurationError.invalidIdentity }
        guard Self.validOrigin(origin) else { throw ConfigurationError.invalidOrigin }
        guard startPath.hasPrefix("/"), !startPath.hasPrefix("//"), !startPath.contains("\\"),
              !startPath.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
              let url = URL(string: startPath, relativeTo: URL(string: origin)),
              isTrusted(url.absoluteURL) else { throw ConfigurationError.invalidPath }
        guard externalOrigins.count <= 20, Set(externalOrigins).count == externalOrigins.count,
              externalOrigins.allSatisfy(Self.validOrigin), !externalOrigins.contains(origin) else {
            throw ConfigurationError.invalidOrigin
        }
        return self
    }
    static func validOrigin(_ value: String) -> Bool {
        guard value == value.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.contains("\\"), !value.unicodeScalars.contains(where: { $0.value < 33 || $0.value == 127 }),
              let c = URLComponents(string: value), c.scheme == "https", let host = c.host, !host.isEmpty,
              !host.hasSuffix("."), !productionHosts.contains(host.lowercased()),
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
    func isTrusted(_ url: URL) -> Bool {
        guard let approved = URL(string: origin), let key = Self.originKey(url) else { return false }
        return key == Self.originKey(approved)
    }
    func isAllowedExternal(_ url: URL) -> Bool {
        guard let key = Self.originKey(url) else { return false }
        return externalOrigins.contains { URL(string: $0).flatMap(Self.originKey) == key }
    }
}
