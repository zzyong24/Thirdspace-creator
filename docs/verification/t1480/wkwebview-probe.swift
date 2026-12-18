import AppKit
import WebKit

@MainActor
final class WebViewProbe: NSObject, WKNavigationDelegate {
    private let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))

    func run() {
        webView.navigationDelegate = self
        webView.loadHTMLString("""
            <!doctype html><html><head><style>
            #legacy { color: rgb(21, 41, 61); color: color-mix(in oklch, red 50%, blue 50%); }
            </style></head><body><button id="legacy">probe</button></body></html>
            """, baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript("""
            (() => {
                const button = document.getElementById('legacy');
                let clicks = 0;
                button.addEventListener('click', () => { clicks += 1; });
                button.click();
                return {
                    userAgent: navigator.userAgent,
                    domClick: clicks === 1,
                    colorMix: CSS.supports('color', 'color-mix(in oklch, red 50%, blue 50%)'),
                    computedColor: getComputedStyle(button).color,
                    findLast: typeof Array.prototype.findLast === 'function',
                    promiseWithResolvers: typeof Promise.withResolvers === 'function'
                };
            })()
            """) { result, error in
                guard var receipt = result as? [String: Any], error == nil else {
                    Self.fail(error?.localizedDescription ?? "未取得 WKWebView 结果")
                }
                receipt["os"] = ProcessInfo.processInfo.operatingSystemVersionString
                guard let data = try? JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys]),
                      let output = String(data: data, encoding: .utf8) else {
                    Self.fail("无法序列化 WKWebView 结果")
                }
                print(output)
                exit((receipt["domClick"] as? Bool) == true ? 0 : 1)
        }
    }

    static func fail(_ message: String) -> Never {
        FileHandle.standardError.write(Data("\(message)\n".utf8))
        exit(1)
    }
}

@main
@MainActor
enum ProbeMain {
    static func main() {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        let probe = WebViewProbe()
        probe.run()
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
            WebViewProbe.fail("WKWebView 探针超时")
        }
        withExtendedLifetime(probe) {
            application.run()
        }
    }
}
