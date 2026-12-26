import Foundation
import Combine

enum ServerError: LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        }
    }
}

struct ServerResolver {
    static func candidates(_ raw: String) -> [String] {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let hasScheme = trimmed.contains("://")

        func normalize(with scheme: String?) -> String? {
            var text = trimmed
            if let scheme, !hasScheme {
                text = scheme + "://" + text
            }
            if !text.contains("://") {
                text = "http://" + text
            }
            guard var parts = URLComponents(string: text),
                  let schemeName = parts.scheme?.lowercased(),
                  schemeName == "http" || schemeName == "https",
                  let host = parts.host,
                  !host.isEmpty else {
                return nil
            }
            parts.query = nil
            parts.fragment = nil
            var result = parts.string ?? text
            while result.hasSuffix("/") {
                result.removeLast()
            }
            return result.isEmpty ? nil : result
        }

        if hasScheme {
            guard let value = normalize(with: nil) else { return [] }
            return [value]
        }

        let prefersHttps = trimmed.lowercased().contains(".ts.net")
        let primaryScheme = prefersHttps ? "https" : "http"
        guard let primary = normalize(with: primaryScheme) else { return [] }
        var out = [primary]
        let alternateScheme = prefersHttps ? "http" : "https"
        if let alternate = normalize(with: alternateScheme), alternate != primary {
            out.append(alternate)
        }
        return out
    }

    static func resolve(_ raw: String) async throws -> String {
        let list = candidates(raw)
        guard !list.isEmpty else {
            throw ServerError.message("Enter a valid server address. Example: https://veena.example.ts.net or http://192.168.1.50:8899")
        }
        var firstError: Error?
        var notVeenaError: String?
        for base in list {
            do {
                try await verify(base)
                return base
            } catch let error as ServerError {
                if case .message(let text) = error, text.hasPrefix("The server at ") {
                    notVeenaError = text
                }
                if firstError == nil {
                    firstError = error
                }
            } catch {
                if firstError == nil {
                    firstError = error
                }
            }
        }
        if let notVeenaError {
            throw ServerError.message(notVeenaError)
        }
        if list.count > 1 {
            throw ServerError.message("Could not connect to \(raw.trimmingCharacters(in: .whitespacesAndNewlines)). Check the address and that the server is running.")
        }
        if let firstError {
            throw firstError
        }
        throw ServerError.message("Could not reach the Veena server.")
    }

    private static func verify(_ base: String) async throws {
        guard let url = URL(string: base + "/api/health") else {
            throw ServerError.message("Enter a valid server address. Example: https://veena.example.ts.net or http://192.168.1.50:8899")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 6)
        request.setValue("Veena-iOS/0.1", forHTTPHeaderField: "User-Agent")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw ServerError.message("The server at \(base) did not answer. Check the address.")
            }
            guard (200..<300).contains(http.statusCode) else {
                throw ServerError.message("The server at \(base) answered with HTTP \(http.statusCode). Check the address.")
            }
            let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            guard (payload?["ok"] as? Bool) == true, (payload?["app"] as? String) == "veena" else {
                throw ServerError.message("The server at \(base) answered, but it is not a Veena server.")
            }
        } catch let error as ServerError {
            throw error
        } catch {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain {
                switch nsError.code {
                case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
                    throw ServerError.message("Can't find the server at \(base). Check the address.")
                case NSURLErrorCannotConnectToHost, NSURLErrorTimedOut:
                    throw ServerError.message("Can't connect to Veena at \(base). Check that the server is running and the address is correct.")
                case NSURLErrorServerCertificateUntrusted, NSURLErrorSecureConnectionFailed:
                    throw ServerError.message("Secure connection failed for \(base). Check the HTTPS address.")
                default:
                    break
                }
            }
            throw ServerError.message("Can't load Veena at \(base). Check the address and that the server is running.")
        }
    }
}

@MainActor
final class ServerStore: ObservableObject {
    @Published var serverURL: String
    @Published var recentServers: [String]
    @Published var showingSetup: Bool
    @Published var setupError: String?
    @Published var connecting = false
    @Published var reloadToken = 0

    private let defaults = UserDefaults.standard
    private let urlKey = "veena_server_url"
    private let recentsKey = "veena_recent_servers"

    init() {
        let prefs = UserDefaults.standard
        let saved = prefs.string(forKey: "veena_server_url") ?? ""
        serverURL = saved
        recentServers = prefs.stringArray(forKey: "veena_recent_servers") ?? []
        showingSetup = saved.isEmpty
    }

    func openSetup(error: String? = nil) {
        setupError = error
        showingSetup = true
    }

    func cancelSetup() {
        setupError = nil
        connecting = false
        showingSetup = false
        reloadToken += 1
    }

    func connect(raw: String) async {
        guard !connecting else { return }
        let input = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty else {
            setupError = "Enter your Veena server URL."
            return
        }
        connecting = true
        setupError = nil
        defer { connecting = false }
        do {
            let resolved = try await ServerResolver.resolve(input)
            serverURL = resolved
            defaults.set(resolved, forKey: urlKey)
            recentServers.removeAll { $0 == resolved }
            recentServers.insert(resolved, at: 0)
            if recentServers.count > 8 {
                recentServers = Array(recentServers.prefix(8))
            }
            defaults.set(recentServers, forKey: recentsKey)
            reloadToken += 1
            showingSetup = false
        } catch {
            setupError = error.localizedDescription
        }
    }
}
