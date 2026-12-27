import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

struct PlayerScreen: View {
    @EnvironmentObject private var store: ServerStore
    let url: String

    var body: some View {
        WebPlayerView(
            urlString: url,
            recentServers: store.recentServers,
            onOpenSettings: {
                store.openSetup()
            },
            onSaveServer: { raw in
                Task {
                    await store.connect(raw: raw)
                    if let message = store.setupError {
                        store.openSetup(error: message)
                    }
                }
            },
            onLoadError: { message in
                store.openSetup(error: message)
            }
        )
        .background(Color(hex: "#0B0814"))
    }
}

struct WebPlayerView: UIViewRepresentable {
    let urlString: String
    let recentServers: [String]
    let onOpenSettings: () -> Void
    let onSaveServer: (String) -> Void
    let onLoadError: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.websiteDataStore = .default()
        configuration.userContentController.add(context.coordinator, name: "veena")
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.bridgeInfoScript(urlString, recentServers), injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        )
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.backgroundColor = UIColor(red: 11.0 / 255.0, green: 8.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0)
        webView.isOpaque = false
        webView.addInteraction(UIDropInteraction(delegate: context.coordinator))
        context.coordinator.webView = webView
        context.coordinator.load(urlString)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.loadIfNeeded(urlString)
    }

    static func bridgeInfoScript(_ urlString: String, _ recentServers: [String]) -> String {
        let info: [String: Any] = [
            "platform": "ios",
            "canChange": true,
            "localAvailable": false,
            "enabled": true,
            "url": urlString,
            "servers": recentServers,
        ]
        let payload: [String: Any] = ["serverInfo": info]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return "" }
        return "window.__VEENA_BRIDGE__ = \(json);"
    }

    static let bridgeScript = """
    (function () {
      var pendingTests = {};
      var testSeq = 0;

      window.__veenaNativeTestResult = function (id, result) {
        var pending = pendingTests[id];
        if (!pending) return;
        delete pendingTests[id];
        if (result && result.ok) pending.resolve({ ok: true, url: result.url || '' });
        else pending.reject(new Error((result && result.error) || 'Could not connect to the server.'));
      };

      window.VeenaNative = window.VeenaNative || {
        openServerSettings: function () {
          try { window.webkit.messageHandlers.veena.postMessage('server'); } catch (e) {}
        },
        refreshWidgets: function () {},
        getServerInfo: function () {
          var info = (window.__VEENA_BRIDGE__ && window.__VEENA_BRIDGE__.serverInfo) || null;
          if (info) return Promise.resolve(info);
          return Promise.resolve({
            platform: 'ios', canChange: true, localAvailable: false, enabled: true,
            url: window.location.origin, servers: []
          });
        },
        testServer: function (url) {
          return new Promise(function (resolve, reject) {
            var id = String(++testSeq);
            pendingTests[id] = { resolve: resolve, reject: reject };
            try {
              window.webkit.messageHandlers.veena.postMessage({ type: 'testServer', id: id, url: String(url || '') });
            } catch (e) {
              delete pendingTests[id];
              reject(new Error('Could not check the server.'));
            }
          });
        },
        saveServerConfig: function (config) {
          var url = String((config && config.url) || '');
          var info = (window.__VEENA_BRIDGE__ && window.__VEENA_BRIDGE__.serverInfo) || {};
          try {
            window.webkit.messageHandlers.veena.postMessage({ type: 'saveServer', url: url });
          } catch (e) {}
          return Promise.resolve({ ok: true, url: url, servers: info.servers || [] });
        }
      };

      function hideInstall() {
        var install = document.getElementById('more-install');
        if (install) install.hidden = true;
      }
      var observer = new MutationObserver(hideInstall);
      observer.observe(document.documentElement, { childList: true, subtree: true });
      hideInstall();
    })();
    """

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UIDropInteractionDelegate {
        var parent: WebPlayerView
        weak var webView: WKWebView?
        private var lastLoaded: String?

        init(_ parent: WebPlayerView) {
            self.parent = parent
        }

        func load(_ urlString: String) {
            guard let url = URL(string: urlString + "/") else { return }
            lastLoaded = urlString
            webView?.load(URLRequest(url: url))
        }

        func loadIfNeeded(_ urlString: String) {
            if urlString != lastLoaded {
                load(urlString)
            }
        }

        func injectBridgeInfo(_ webView: WKWebView) {
            let script = WebPlayerView.bridgeInfoScript(parent.urlString, parent.recentServers)
            guard !script.isEmpty else { return }
            DispatchQueue.main.async {
                webView.evaluateJavaScript(script)
            }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "veena" else { return }
            if let command = message.body as? String, command == "server" {
                DispatchQueue.main.async {
                    self.parent.onOpenSettings()
                }
                return
            }
            guard let dict = message.body as? [String: Any], let type = dict["type"] as? String else { return }
            if type == "testServer" {
                let id = dict["id"] as? String ?? ""
                let url = dict["url"] as? String ?? ""
                let web = self.webView
                Task {
                    var result: [String: Any]
                    do {
                        let resolved = try await ServerResolver.resolve(url)
                        result = ["ok": true, "url": resolved]
                    } catch {
                        result = ["ok": false, "error": error.localizedDescription]
                    }
                    let data = try? JSONSerialization.data(withJSONObject: result)
                    let json = data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                    var idJson = "\"\""
                    if let idData = try? JSONSerialization.data(withJSONObject: [id]),
                       let arr = String(data: idData, encoding: .utf8), arr.count >= 2 {
                        idJson = String(arr.dropFirst().dropLast())
                    }
                    DispatchQueue.main.async {
                        web?.evaluateJavaScript("window.__veenaNativeTestResult(\(idJson), \(json));")
                    }
                }
            } else if type == "saveServer" {
                let url = dict["url"] as? String ?? ""
                DispatchQueue.main.async {
                    self.parent.onSaveServer(url)
                }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            injectBridgeInfo(webView)
        }

        // Drag JSON exports or audio/video files from Files or another app (iPad).
        func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
            session.hasItemsConforming(toTypeIdentifiers: [UTType.fileURL.identifier, UTType.data.identifier, UTType.json.identifier])
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
            UIDropProposal(operation: .copy)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession) {
            webView?.evaluateJavaScript("window.__veenaNativeDrag && window.__veenaNativeDrag(true)", completionHandler: nil)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) {
            webView?.evaluateJavaScript("window.__veenaNativeDrag && window.__veenaNativeDrag(false)", completionHandler: nil)
        }

        func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) {
            webView?.evaluateJavaScript("window.__veenaNativeDrag && window.__veenaNativeDrag(false)", completionHandler: nil)
        }

        func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
            let group = DispatchGroup()
            let lock = NSLock()
            var files: [[String: String]] = []
            func append(_ name: String, _ type: String, _ data: Data) {
                lock.lock()
                files.append(["name": name, "type": type, "data": data.base64EncodedString()])
                lock.unlock()
            }
            for item in session.items {
                let provider = item.itemProvider
                let fallbackName = provider.suggestedName ?? "dropped-file"
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                    group.enter()
                    provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { value, _ in
                        defer { group.leave() }
                        var url: URL?
                        if let data = value as? Data {
                            url = URL(dataRepresentation: data, relativeTo: nil)
                        } else if let direct = value as? URL {
                            url = direct
                        } else if let text = value as? String {
                            url = URL(string: text)
                        }
                        guard let fileURL = url else { return }
                        let scoped = fileURL.startAccessingSecurityScopedResource()
                        defer { if scoped { fileURL.stopAccessingSecurityScopedResource() } }
                        guard let data = try? Data(contentsOf: fileURL) else { return }
                        let name = fileURL.lastPathComponent.isEmpty ? fallbackName : fileURL.lastPathComponent
                        let type = UTType(filenameExtension: fileURL.pathExtension)?.preferredMIMEType ?? ""
                        append(name, type, data)
                    }
                } else {
                    let typeId = provider.registeredTypeIdentifiers.first ?? UTType.data.identifier
                    group.enter()
                    provider.loadDataRepresentation(forTypeIdentifier: typeId) { data, _ in
                        defer { group.leave() }
                        guard let data = data else { return }
                        let type = UTType(typeId)?.preferredMIMEType ?? ""
                        append(fallbackName, type, data)
                    }
                }
            }
            group.notify(queue: .main) { [weak self] in
                guard let self = self, let web = self.webView else { return }
                guard let jsonData = try? JSONSerialization.data(withJSONObject: files),
                      let json = String(data: jsonData, encoding: .utf8) else { return }
                web.evaluateJavaScript("window.__veenaNativeDropFiles && window.__veenaNativeDropFiles(\(json))", completionHandler: nil)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        private func report(_ error: Error) {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            let base = parent.urlString
            var message = "Can't load Veena at \(base). Check the address and that the server is running."
            if nsError.domain == NSURLErrorDomain {
                switch nsError.code {
                case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
                    message = "Can't find the server at \(base). Check the address."
                case NSURLErrorCannotConnectToHost, NSURLErrorTimedOut:
                    message = "Can't connect to Veena at \(base). Check that the server is running and the address is correct."
                case NSURLErrorServerCertificateUntrusted, NSURLErrorSecureConnectionFailed:
                    message = "Secure connection failed for \(base). Check the HTTPS address."
                default:
                    break
                }
            }
            DispatchQueue.main.async {
                self.parent.onLoadError(message)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            if navigationAction.targetFrame == nil {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            let base = parent.urlString.lowercased()
            let lower = url.absoluteString.lowercased()
            if lower.hasPrefix("http:") || lower.hasPrefix("https:") {
                if lower == base || lower.hasPrefix(base + "/") || lower.hasPrefix(base + "?") || lower.hasPrefix(base + "#") {
                    decisionHandler(.allow)
                } else {
                    UIApplication.shared.open(url)
                    decisionHandler(.cancel)
                }
            } else {
                decisionHandler(.allow)
            }
        }
    }
}
