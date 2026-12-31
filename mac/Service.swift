import Foundation

struct Failure: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

/// The login service (launchd) that runs the panel. The app only starts, stops and finds it; all calls block.
struct Service {
  static let label = "com.andredutradev.agent-hub"

  let log: URL
  /// nil when the app follows a server started by hand (`--log`), which it never starts or stops.
  let plist: URL?

  static func installed() throws -> Service {
    let plist = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/LaunchAgents/\(label).plist")
    guard let data = try? Data(contentsOf: plist),
      let d = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
      let log = d["StandardOutPath"] as? String
    else { throw Failure("O serviço do Agent Hub não está instalado neste Mac (\(plist.path)).") }
    return Service(log: URL(fileURLWithPath: log), plist: plist)
  }

  var link: URL? {
    (try? Data(contentsOf: log)).flatMap { Link.last(in: String(decoding: $0, as: UTF8.self)) }
  }

  var isLoaded: Bool { launchctl("print", target).status == 0 }

  func start() throws {
    guard let plist, !isLoaded else { return }
    // links of earlier runs no longer open anything
    try? Data().write(to: log)
    let r = launchctl("bootstrap", domain, plist.path)
    guard r.status == 0 || isLoaded else { throw Failure("O macOS não iniciou o serviço. \(r.output)") }
  }

  /// Unregisters it until the next start or login. Also what a service stuck on an old Node build needs.
  func stop() throws {
    guard plist != nil, isLoaded else { return }
    let r = launchctl("bootout", target)
    for _ in 0..<50 {
      if !isLoaded { return }
      Thread.sleep(forTimeInterval: 0.2)
    }
    throw Failure("O serviço não parou a tempo. \(r.output)")
  }

  /// The link of the current run, once the server accepts it.
  func waitForLink(seconds: TimeInterval) throws -> URL {
    let end = Date().addingTimeInterval(seconds)
    repeat {
      if let link, accepts(link) { return link }
      Thread.sleep(forTimeInterval: 0.2)
    } while Date() < end
    throw Failure("O serviço não respondeu.")
  }

  /// The link in the log may be from a run that ended, so the token is tried before the page uses it.
  private func accepts(_ link: URL) -> Bool {
    var req = URLRequest(url: Link.api(link, "journal"), timeoutInterval: 2)
    req.setValue(Link.token(of: link), forHTTPHeaderField: "x-agent-hub-token")
    let done = DispatchSemaphore(value: 0)
    var ok = false
    URLSession(configuration: .ephemeral).dataTask(with: req) { _, res, _ in
      ok = (res as? HTTPURLResponse)?.statusCode == 200
      done.signal()
    }.resume()
    done.wait()
    return ok
  }

  private var domain: String { "gui/\(getuid())" }
  private var target: String { "\(domain)/\(Service.label)" }

  private func launchctl(_ args: String...) -> (status: Int32, output: String) {
    let p = Process(), out = Pipe()
    p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    p.arguments = args
    p.standardOutput = out
    p.standardError = out
    do { try p.run() } catch { return (-1, error.localizedDescription) }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
  }
}
