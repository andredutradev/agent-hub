// Checks of mac/Link.swift, compiled and run by tests/mac-app.test.ts. Prints one line per failure.
import Foundation

var failures = 0
func check(_ name: String, _ ok: Bool) {
  if ok { return }
  failures += 1
  print("FAIL \(name)")
}

let a = String(repeating: "a", count: 43)
let b = String(repeating: "B", count: 41) + "_-"

check("finds the link", Link.last(in: "Agent Hub: http://127.0.0.1:4317/#token=\(a)\n")?.absoluteString == "http://127.0.0.1:4317/#token=\(a)")
check("the last run wins", Link.token(of: Link.last(in: "x http://127.0.0.1:4317/#token=\(a)\nerr\nx http://127.0.0.1:4500/#token=\(b)\n")!) == b)
check("a half-written line is not a link", Link.last(in: "Agent Hub: http://127.0.0.1:4317/#token=\(a)") == nil)
check("a short token is not a link", Link.last(in: "http://127.0.0.1:4317/#token=abc\n") == nil)
check("only this machine", Link.last(in: "http://192.168.0.9:4317/#token=\(a)\nhttp://127.0.0.1.evil.com:80/#token=\(a)\n") == nil)
check("an empty log", Link.last(in: "") == nil)

let link = Link.last(in: "http://127.0.0.1:4317/#token=\(a)\n")!
let one = Link.page(link, visit: 1), two = Link.page(link, visit: 2)
check("the page keeps the token", Link.token(of: one) == a)
// the same address with another fragment would not load again
check("each visit is a new address", one.absoluteString.components(separatedBy: "#")[0] != two.absoluteString.components(separatedBy: "#")[0])
check("api address has no token", Link.api(link, "ping").absoluteString == "http://127.0.0.1:4317/api/ping")

check("the page is the panel", Link.isPanel(one, link))
check("another port is not the panel", !Link.isPanel(URL(string: "http://127.0.0.1:4318/")!, link))
check("another host is not the panel", !Link.isPanel(URL(string: "http://example.com:4317/")!, link))
check("a file is not the panel", !Link.isPanel(URL(fileURLWithPath: "/etc/hosts"), link))
check("user info does not fool it", !Link.isPanel(URL(string: "http://127.0.0.1:4317@example.com/")!, link))

check("web links open outside", Link.isWeb(URL(string: "https://example.com")!))
check("other schemes do not", !Link.isWeb(URL(string: "file:///etc/hosts")!) && !Link.isWeb(URL(string: "javascript:alert(1)")!) && !Link.isWeb(URL(string: "vscode://x")!))

print(failures == 0 ? "OK" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
