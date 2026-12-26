import SwiftUI
import UIKit
import WebKit

struct PlayerScreen: View {
    @EnvironmentObject private var store: ServerStore
    let url: String

    var body: some View {
        WebPlayerView(
            urlString: url,
            onOpenSettings: {
                store.openSetup()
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
    let onOpenSettings: () -> Void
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
            WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        )
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.backgroundColor = UIColor(red: 11.0 / 255.0, green: 8.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0)
        webView.isOpaque = false
        context.coordinator.webView = webView
        context.coordinator.load(urlString)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.loadIfNeeded(urlString)
    }

    static let bridgeScript = """
    (function () {
      window.VeenaNative = window.VeenaNative || {
        openServerSettings: function () {
          try { window.webkit.messageHandlers.veena.postMessage('server'); } catch (e) {}
        },
        refreshWidgets: function () {}
      };

      function addServerItem() {
        var sharedServer = document.getElementById('more-server');
        if (sharedServer) sharedServer.hidden = true;
        var install = document.getElementById('more-install');
        if (install) install.hidden = true;
        var list = document.querySelector('#more-dialog .more-list');
        if (!list || document.getElementById('ios-server')) return;
        var button = document.createElement('button');
        button.className = 'more-item';
        button.id = 'ios-server';
        button.type = 'button';

        var icon = document.createElement('span');
        icon.className = 'more-item-ico';
        icon.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

        var text = document.createElement('span');
        text.className = 'more-item-text';
        var title = document.createElement('span');
        title.className = 'more-item-title';
        title.textContent = 'Server settings';
        var sub = document.createElement('span');
        sub.className = 'more-item-sub';
        sub.textContent = 'Change the Veena server';
        text.appendChild(title);
        text.appendChild(sub);
        button.appendChild(icon);
        button.appendChild(text);

        button.addEventListener('click', function () {
          try { window.VeenaNative.openServerSettings(); } catch (e) {}
          try {
            var dialog = document.getElementById('more-dialog');
            if (dialog && dialog.close) dialog.close();
          } catch (e) {}
        });

        var before = list.querySelector('#more-settings');
        if (before) list.insertBefore(button, before);
        else list.appendChild(button);
      }

      var observer = new MutationObserver(addServerItem);
      observer.observe(document.documentElement, { childList: true, subtree: true });
      addServerItem();
    })();
    """

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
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

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "veena", let command = message.body as? String, command == "server" else { return }
            DispatchQueue.main.async {
                self.parent.onOpenSettings()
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
