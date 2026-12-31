import Foundation

/// The address of the panel. The server prints it at each run, with a new token, and that is the only way in.
enum Link {
  /// The link of the last run in the service's log. A line still being written does not count.
  static func last(in log: String) -> URL? {
    let pattern = #/http://127\.0\.0\.1:[0-9]{1,5}/\#token=[A-Za-z0-9_-]{43}(?=\s)/#
    return log.matches(of: pattern).last.flatMap { URL(string: String($0.output)) }
  }

  static func token(of link: URL) -> String? {
    guard let f = link.fragment, f.hasPrefix("token=") else { return nil }
    return String(f.dropFirst("token=".count))
  }

  /// The address to load. The page drops the token once it is read, so loading the link again would only change
  /// the fragment and not load anything: each visit gets its own query.
  static func page(_ link: URL, visit: Int) -> URL {
    var c = URLComponents(url: link, resolvingAgainstBaseURL: false)!
    c.queryItems = [URLQueryItem(name: "visit", value: String(visit))]
    return c.url!
  }

  static func api(_ link: URL, _ name: String) -> URL {
    var c = URLComponents(url: link, resolvingAgainstBaseURL: false)!
    c.fragment = nil
    c.path = "/api/\(name)"
    return c.url!
  }

  static func isPanel(_ url: URL, _ link: URL) -> Bool {
    url.scheme == "http" && url.host() == link.host() && url.port == link.port && url.user() == nil
  }

  static func isWeb(_ url: URL) -> Bool {
    url.scheme == "https" || url.scheme == "http"
  }
}
