import AppKit
import WebKit

/// One window with the panel. The server keeps running as a login service: closing the window only quits the app.
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  private var service: Service?
  private var window: NSWindow!
  private var web: WKWebView!
  private let status = StatusView()
  private var link: URL?
  private var visit = 0
  private var busy = false
  private var stopped = false
  private var logSeen: Date?
  private var watcher: Timer?

  // ---------- life of the app ----------

  func applicationDidFinishLaunching(_: Notification) {
    NSApp.mainMenu = menu()
    makeWindow()
    let args = ProcessInfo.processInfo.arguments
    do {
      if let i = args.firstIndex(of: "--log"), i + 1 < args.count {
        service = Service(log: URL(fileURLWithPath: args[i + 1]), plist: nil)
      } else {
        service = try Service.installed()
      }
      connect()
    } catch { status.fail(error.localizedDescription, action: nil) }
    watcher = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.followLog() }
    NSApp.activate()
  }

  func applicationSupportsSecureRestorableState(_: NSApplication) -> Bool { true }
  func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }

  func windowShouldClose(_: NSWindow) -> Bool {
    NSApp.terminate(nil)
    return false
  }

  func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
    mayLeave("Encerrar") { NSApp.reply(toApplicationShouldTerminate: $0) }
    return .terminateLater
  }

  // ---------- connection ----------

  private func connect(restart: Bool = false) {
    guard let service, !busy else { return }
    busy = true
    stopped = false
    status.wait(restart ? "Reiniciando o Agent Hub…" : "Abrindo o Agent Hub…")
    DispatchQueue.global(qos: .userInitiated).async {
      let result = Result {
        if restart { try service.stop() }
        try service.start()
        return try service.waitForLink(seconds: 15)
      }
      DispatchQueue.main.async {
        self.busy = false
        self.logSeen = nil
        switch result {
        case .success(let link): self.load(link)
        case .failure(let e):
          self.link = nil
          self.status.fail(e.localizedDescription, action: ("Tentar de novo", { self.connect(restart: service.plist != nil) }))
        }
      }
    }
  }

  private func load(_ link: URL) {
    self.link = link
    visit += 1
    web.load(URLRequest(url: Link.page(link, visit: visit), cachePolicy: .reloadIgnoringLocalCacheData))
  }

  private func logDate() -> Date? {
    guard let service else { return nil }
    return try? FileManager.default.attributesOfItem(atPath: service.log.path)[.modificationDate] as? Date
  }

  /// A server that restarted by itself has another token: the open page can no longer do anything.
  private func followLog() {
    guard !busy, !stopped, let service, let now = logDate(), now != logSeen else { return }
    logSeen = now
    guard let new = service.link, new != link else { return }
    mayLeave("Recarregar") { if $0 { self.connect() } }
  }

  // ---------- unsaved edits ----------

  /// Asks before dropping edits. The page answers through its own `beforeunload`, as it does in a browser tab.
  private func mayLeave(_ verb: String, then: @escaping (Bool) -> Void) {
    var answered = false
    let answer = { (dirty: Bool) in
      if answered { return }
      answered = true
      guard dirty else { return then(true) }
      let a = NSAlert()
      a.messageText = "Há alterações não salvas."
      a.informativeText = "Se continuar, elas serão perdidas."
      a.addButton(withTitle: "Cancelar")
      a.addButton(withTitle: "\(verb) sem salvar").hasDestructiveAction = true
      then(a.runModal() == .alertSecondButtonReturn)
    }
    guard link != nil else { return answer(false) }
    web.evaluateJavaScript("!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))") { value, _ in
      answer(value as? Bool ?? false)
    }
    // a page that hangs must not keep the app open
    let late = Timer(timeInterval: 3, repeats: false) { _ in answer(false) }
    RunLoop.main.add(late, forMode: .common)
  }

  // ---------- menu ----------

  @objc private func reload(_: Any?) { mayLeave("Recarregar") { if $0 { self.connect() } } }

  @objc private func restartService(_: Any?) { mayLeave("Reiniciar") { if $0 { self.connect(restart: true) } } }

  @objc private func stopService(_: Any?) {
    mayLeave("Parar") { ok in
      guard ok, let service = self.service, !self.busy else { return }
      self.busy = true
      self.status.wait("Parando o Agent Hub…")
      DispatchQueue.global(qos: .userInitiated).async {
        let result = Result { try service.stop() }
        DispatchQueue.main.async {
          self.busy = false
          self.link = nil
          self.stopped = true
          let again = ("Iniciar", { self.connect() } as () -> Void)
          switch result {
          case .success: self.status.fail("O Agent Hub está parado. Ele volta ao iniciar aqui ou ao entrar de novo no Mac.", action: again)
          case .failure(let e): self.status.fail(e.localizedDescription, action: again)
          }
        }
      }
    }
  }

  @objc private func zoomIn(_: Any?) { zoom(web.pageZoom + 0.1) }
  @objc private func zoomOut(_: Any?) { zoom(web.pageZoom - 0.1) }
  @objc private func zoomReset(_: Any?) { zoom(1) }
  private func zoom(_ z: CGFloat) {
    web.pageZoom = min(2, max(0.5, (z * 10).rounded() / 10))
    UserDefaults.standard.set(Double(web.pageZoom), forKey: "zoom")
  }

  @objc func validateMenuItem(_ item: NSMenuItem) -> Bool {
    switch item.action {
    case #selector(restartService), #selector(stopService): return !busy && service?.plist != nil && (item.action != #selector(stopService) || !stopped)
    case #selector(reload): return !busy && service != nil
    default: return true
    }
  }

  private func menu() -> NSMenu {
    let bar = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let m = NSMenu(title: title)
      items.forEach(m.addItem)
      let top = NSMenuItem()
      top.submenu = m
      bar.addItem(top)
      return m
    }
    func item(_ title: String, _ action: Selector, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, own: Bool = false) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      if own { i.target = self }
      return i
    }
    _ = add("Agent Hub", [
      item("Sobre o Agent Hub", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
      .separator(),
      item("Reiniciar Serviço", #selector(restartService), own: true),
      item("Parar Serviço", #selector(stopService), own: true),
      .separator(),
      item("Ocultar Agent Hub", #selector(NSApplication.hide(_:)), "h"),
      item("Ocultar Outros", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      item("Mostrar Tudo", #selector(NSApplication.unhideAllApplications(_:))),
      .separator(),
      item("Encerrar Agent Hub", #selector(NSApplication.terminate(_:)), "q"),
    ])
    _ = add("Editar", [
      item("Desfazer", Selector(("undo:")), "z"),
      item("Refazer", Selector(("redo:")), "z", [.command, .shift]),
      .separator(),
      item("Recortar", #selector(NSText.cut(_:)), "x"),
      item("Copiar", #selector(NSText.copy(_:)), "c"),
      item("Colar", #selector(NSText.paste(_:)), "v"),
      item("Selecionar Tudo", #selector(NSText.selectAll(_:)), "a"),
    ])
    _ = add("Visualizar", [
      item("Recarregar", #selector(reload), "r", own: true),
      .separator(),
      item("Tamanho Real", #selector(zoomReset), "0", own: true),
      item("Aumentar", #selector(zoomIn), "+", own: true),
      item("Diminuir", #selector(zoomOut), "-", own: true),
      .separator(),
      item("Usar Tela Cheia", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    NSApp.windowsMenu = add("Janela", [
      item("Fechar", #selector(NSWindow.performClose(_:)), "w"),
      item("Minimizar", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Zoom", #selector(NSWindow.performZoom(_:))),
    ])
    return bar
  }

  // ---------- window ----------

  private func makeWindow() {
    let config = WKWebViewConfiguration()
    // the window frame follows the theme picked in the page
    let theme = """
      const send = () => webkit.messageHandlers.theme.postMessage(document.documentElement.dataset.theme ?? '');
      new MutationObserver(send).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      send();
      """
    config.userContentController.addUserScript(WKUserScript(source: theme, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
    config.userContentController.add(self, contentWorld: .defaultClient, name: "theme")

    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    let z = UserDefaults.standard.double(forKey: "zoom")
    if z > 0 { web.pageZoom = z }

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Agent Hub"
    window.minSize = NSSize(width: 760, height: 520)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.tabbingMode = .disallowed
    window.collectionBehavior = .fullScreenPrimary
    paint(UserDefaults.standard.string(forKey: "theme") ?? "dark")

    let root = NSView()
    for v in [web!, status] as [NSView] {
      v.translatesAutoresizingMaskIntoConstraints = false
      root.addSubview(v)
      NSLayoutConstraint.activate([
        v.topAnchor.constraint(equalTo: root.topAnchor), v.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        v.leadingAnchor.constraint(equalTo: root.leadingAnchor), v.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      ])
    }
    window.contentView = root
    window.center()
    window.setFrameAutosaveName("main")
    window.makeKeyAndOrderFront(nil)
  }

  private func paint(_ theme: String) {
    window.appearance = NSAppearance(named: theme == "light" ? .aqua : .darkAqua)
  }

  func userContentController(_: WKUserContentController, didReceive m: WKScriptMessage) {
    guard let theme = m.body as? String, theme == "light" || theme == "dark" else { return }
    UserDefaults.standard.set(theme, forKey: "theme")
    paint(theme)
  }

  // ---------- page ----------

  func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url, let link, Link.isPanel(url, link) else {
      if action.navigationType == .linkActivated { openOutside(action.request.url) }
      return decisionHandler(.cancel)
    }
    // "Recarregar" of the page's own context menu: the token is gone from the address
    if action.navigationType == .reload {
      decisionHandler(.cancel)
      return reload(nil)
    }
    decisionHandler(.allow)
  }

  func webView(_: WKWebView, createWebViewWith _: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures _: WKWindowFeatures) -> WKWebView? {
    openOutside(action.request.url)
    return nil
  }

  private func openOutside(_ url: URL?) {
    if let url, Link.isWeb(url) { NSWorkspace.shared.open(url) }
  }

  func webView(_ web: WKWebView, didFinish _: WKNavigation!) {
    guard !busy, link != nil else { return }
    status.isHidden = true
    window.makeFirstResponder(web)
  }

  func webView(_: WKWebView, didFail _: WKNavigation!, withError e: Error) { loadFailed(e) }
  func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError e: Error) { loadFailed(e) }
  private func loadFailed(_ e: Error) {
    // -999: replaced by another load; 102: cancelled above
    if [NSURLErrorCancelled, 102].contains((e as NSError).code) { return }
    status.fail(e.localizedDescription, action: ("Tentar de novo", { self.connect() }))
  }

  func webViewWebContentProcessDidTerminate(_: WKWebView) { connect() }

  func webView(_: WKWebView, runJavaScriptAlertPanelWithMessage text: String, initiatedByFrame _: WKFrameInfo, completionHandler: @escaping () -> Void) {
    ask(text, cancel: false) { _ in completionHandler() }
  }

  func webView(_: WKWebView, runJavaScriptConfirmPanelWithMessage text: String, initiatedByFrame _: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    ask(text, cancel: true, completionHandler)
  }

  private func ask(_ text: String, cancel: Bool, _ then: @escaping (Bool) -> Void) {
    let a = NSAlert()
    a.messageText = text
    a.addButton(withTitle: "OK")
    if cancel { a.addButton(withTitle: "Cancelar") }
    a.beginSheetModal(for: window) { then($0 == .alertFirstButtonReturn) }
  }
}

/// What shows over the page while there is none: a wait or a problem with its way out.
final class StatusView: NSVisualEffectView {
  private let text = NSTextField(wrappingLabelWithString: "")
  private let spinner = NSProgressIndicator()
  private let button = NSButton(title: "", target: nil, action: nil)
  private var run: (() -> Void)?

  init() {
    super.init(frame: .zero)
    material = .windowBackground
    text.alignment = .center
    text.font = .systemFont(ofSize: 14)
    text.preferredMaxLayoutWidth = 420
    spinner.style = .spinning
    spinner.controlSize = .small
    button.target = self
    button.action = #selector(press)
    button.keyEquivalent = "\r"
    let stack = NSStackView(views: [spinner, text, button])
    stack.orientation = .vertical
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: centerXAnchor), stack.centerYAnchor.constraint(equalTo: centerYAnchor),
      text.widthAnchor.constraint(lessThanOrEqualToConstant: 420),
    ])
  }

  @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

  func wait(_ s: String) {
    text.stringValue = s
    button.isHidden = true
    spinner.isHidden = false
    spinner.startAnimation(nil)
    isHidden = false
  }

  func fail(_ s: String, action: (String, () -> Void)?) {
    text.stringValue = s
    spinner.stopAnimation(nil)
    spinner.isHidden = true
    button.title = action?.0 ?? ""
    button.isHidden = action == nil
    run = action?.1
    isHidden = false
    NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [.announcement: s, .priority: NSAccessibilityPriorityLevel.high.rawValue])
  }

  @objc private func press() { run?() }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
