import SwiftUI
import WebKit
import UIKit

struct SupportWebView: UIViewRepresentable {
    let configuration: AppConfiguration
    let reloadToken: Int
    let resumeToken: Int
    @Binding var errorMessage: String?

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }
    func makeUIView(context: Context) -> WKWebView {
        let options = WKWebViewConfiguration()
        options.websiteDataStore = .default()
        options.preferences.javaScriptCanOpenWindowsAutomatically = false
        options.defaultWebpagePreferences.allowsContentJavaScript = true
        options.allowsInlineMediaPlayback = true
        options.mediaTypesRequiringUserActionForPlayback = .all
        options.limitsNavigationsToAppBoundDomains = true
        let view = WKWebView(frame: .zero, configuration: options)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = true
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        context.coordinator.webView = view
        let gesture = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.userTapped(_:)))
        gesture.cancelsTouchesInView = false
        gesture.delegate = context.coordinator
        view.addGestureRecognizer(gesture)
        view.load(URLRequest(url: configuration.startURL))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.lastReload != reloadToken {
            context.coordinator.lastReload = reloadToken
            view.reload()
        }
        if context.coordinator.lastResume != resumeToken {
            context.coordinator.lastResume = resumeToken
            if let url = view.url, configuration.isTrusted(url) {
                view.evaluateJavaScript("window.dispatchEvent(new Event('focus'));", completionHandler: nil)
            }
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate, WKDownloadDelegate {
        var parent: SupportWebView
        weak var webView: WKWebView?
        var lastReload = 0
        var lastResume = 0
        var lastInteraction = Date.distantPast
        var downloads: [ObjectIdentifier: URL] = [:]
        init(parent: SupportWebView) { self.parent = parent }
        @objc func userTapped(_ gesture: UITapGestureRecognizer) {
            if gesture.state == .ended { lastInteraction = Date() }
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
        var recentInteraction: Bool { Date().timeIntervalSince(lastInteraction) < 15 }
        func presenter() -> UIViewController? {
            var controller = webView?.window?.rootViewController
            while let presented = controller?.presentedViewController { controller = presented }
            return controller
        }
        func confirmExternal(_ url: URL) {
            guard parent.configuration.isAllowedExternal(url), recentInteraction, let presenter = presenter() else { return }
            let alert = UIAlertController(title: "Open external site",
                message: "Open this approved site in your browser?", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            alert.addAction(UIAlertAction(title: "Open browser", style: .default) { _ in
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
            if parent.configuration.isTrusted(url) {
                if navigationAction.shouldPerformDownload { decisionHandler(recentInteraction ? .download : .cancel) }
                else { decisionHandler(.allow) }
                return
            }
            if navigationAction.navigationType == .linkActivated, navigationAction.sourceFrame.isMainFrame {
                confirmExternal(url)
            }
            decisionHandler(.cancel)
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            guard let url = navigationResponse.response.url, parent.configuration.isTrusted(url) else {
                decisionHandler(.cancel); return
            }
            if !navigationResponse.canShowMIMEType {
                decisionHandler(recentInteraction ? .download : .cancel); return
            }
            decisionHandler(.allow)
        }
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            guard let url = navigationAction.request.url, recentInteraction else { return nil }
            if parent.configuration.isTrusted(url) { webView.load(navigationAction.request) }
            else { confirmExternal(url) }
            return nil
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { parent.errorMessage = nil }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            parent.errorMessage = "Support could not connect. Check your connection and retry."
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            parent.errorMessage = "Support could not finish loading. Your server records remain unchanged."
        }
        func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                     completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            // No trust bypass, copied credentials or custom certificate acceptance.
            completionHandler(.performDefaultHandling, nil)
        }
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            let port = origin.port == 0 ? 443 : origin.port
            let key = origin.`protocol` + "://" + origin.host.lowercased() + ":" + String(port)
            let approved = URL(string: parent.configuration.origin).flatMap(AppConfiguration.originKey)
            guard type == .microphone, frame.isMainFrame, key == approved, recentInteraction,
                  let current = webView.url, parent.configuration.isTrusted(current) else {
                decisionHandler(.deny); return
            }
            decisionHandler(.prompt)
        }
        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }
        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }
        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            guard let source = response.url, parent.configuration.isTrusted(source), recentInteraction else {
                completionHandler(nil); return
            }
            let safeName = URL(fileURLWithPath: suggestedFilename).lastPathComponent
            let destination = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "-" + safeName)
            downloads[ObjectIdentifier(download)] = destination
            completionHandler(destination)
        }
        func downloadDidFinish(_ download: WKDownload) {
            guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)), let presenter = presenter() else { return }
            try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: file.path)
            let controller = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            if let popover = controller.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            }
            controller.completionWithItemsHandler = { _, _, _, _ in _ = try? FileManager.default.removeItem(at: file) }
            presenter.present(controller, animated: true)
        }
        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) {
                try? FileManager.default.removeItem(at: file)
            }
            parent.errorMessage = "Attachment download failed. Retry from the existing task."
        }
    }
}
