// macOS rekordbox 只读 UI Automation 探针（Accessibility API / AXUIElement）。
// 用法：rekordbox-probe <pid> [maxNodes] [maxMs]
// 输出：一行 JSON，结构与 tools/rekordbox-probe.ps1 保持一致，供 src/rekordbox.js 解析。
// 说明：只读取界面元素的文本与坐标，不点击、不注入、不修改 rekordbox。
import Foundation
import ApplicationServices
import AppKit
import Darwin

func nowMs() -> Int {
  return Int(Date().timeIntervalSince1970 * 1000.0)
}

func emit(_ input: [String: Any]) {
  var dict = input
  if dict["source"] == nil { dict["source"] = "uia" }
  if dict["at"] == nil { dict["at"] = nowMs() }
  if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
     let text = String(data: data, encoding: .utf8) {
    print(text)
  } else {
    print("{\"status\":\"read_error\",\"source\":\"uia\",\"running\":true,\"nodes\":[],\"texts\":[],\"error\":\"json_encode_failed\"}")
  }
  fflush(stdout)
}

func fail(_ status: String, _ pid: Int, _ message: String, permission: Bool?, running: Bool = true) {
  var d: [String: Any] = [
    "status": status,
    "source": "uia",
    "running": running,
    "pid": pid,
    "windowTitle": "",
    "nodes": [],
    "texts": [],
    "nodesScanned": 0,
    "totalNodes": 0,
    "truncated": false,
    "elapsedMs": 0,
    "error": message
  ]
  if let p = permission { d["permission"] = p }
  emit(d)
}

let args = CommandLine.arguments
var wantedPid: pid_t = 0
var maxNodes = 900
var maxMs = 5000
if args.count > 1, let v = Int32(args[1]) { wantedPid = v }
if args.count > 2, let v = Int(args[2]) { maxNodes = max(50, v) }
if args.count > 3, let v = Int(args[3]) { maxMs = max(500, v) }

func findRekordboxPid() -> pid_t {
  var fallback: pid_t = 0
  for app in NSWorkspace.shared.runningApplications {
    if app.isTerminated { continue }
    let exe = (app.executableURL?.lastPathComponent ?? "").lowercased()
    let bundle = (app.bundleIdentifier ?? "").lowercased()
    // 跳过 Chromium/Electron Helper 子进程，避免把主程序存在误判为多个实例。
    if exe.contains("helper") || bundle.contains("helper") { continue }
    if exe == "rekordbox" { return app.processIdentifier }
    if fallback == 0 && (exe.contains("rekordbox") || bundle.contains("rekordbox")) {
      fallback = app.processIdentifier
    }
  }
  return fallback
}

var pid = wantedPid
if pid <= 0 { pid = findRekordboxPid() }
if pid <= 0 {
  fail("not_running", 0, "", permission: nil, running: false)
  exit(0)
}

// 辅助功能权限：未授权时触发一次系统引导，并把 permission=false 返回给主程序展示中文提示。
let trustOptions: NSDictionary = ["AXTrustedCheckOptionPrompt": true]
let trusted = AXIsProcessTrustedWithOptions(trustOptions as CFDictionary)
if !trusted {
  fail("read_error", Int(pid), "accessibility_not_trusted", permission: false)
  exit(0)
}

func attrValue(_ el: AXUIElement, _ attr: CFString) -> AnyObject? {
  var value: AnyObject?
  let err = AXUIElementCopyAttributeValue(el, attr, &value)
  if err == .success { return value }
  return nil
}

func stringAttr(_ el: AXUIElement, _ attr: CFString) -> String {
  guard let value = attrValue(el, attr) else { return "" }
  if let s = value as? String { return s }
  if let n = value as? NSNumber { return n.stringValue }
  return ""
}

func childrenOf(_ el: AXUIElement) -> [AXUIElement] {
  guard let value = attrValue(el, kAXChildrenAttribute as CFString) else { return [] }
  if let arr = value as? [AXUIElement] { return arr }
  return []
}

func pointAttr(_ el: AXUIElement, _ attr: CFString) -> CGPoint? {
  guard let value = attrValue(el, attr) else { return nil }
  if CFGetTypeID(value) != AXValueGetTypeID() { return nil }
  let axv = value as! AXValue
  var point = CGPoint.zero
  if AXValueGetValue(axv, .cgPoint, &point) { return point }
  return nil
}

func sizeAttr(_ el: AXUIElement, _ attr: CFString) -> CGSize? {
  guard let value = attrValue(el, attr) else { return nil }
  if CFGetTypeID(value) != AXValueGetTypeID() { return nil }
  let axv = value as! AXValue
  var size = CGSize.zero
  if AXValueGetValue(axv, .cgSize, &size) { return size }
  return nil
}

func textOf(_ el: AXUIElement) -> String {
  let attrs: [CFString] = [
    kAXTitleAttribute as CFString,
    kAXValueAttribute as CFString,
    kAXDescriptionAttribute as CFString
  ]
  for attr in attrs {
    let raw = stringAttr(el, attr).trimmingCharacters(in: .whitespacesAndNewlines)
    if !raw.isEmpty { return raw }
  }
  return ""
}

func areaOf(_ el: AXUIElement) -> Double {
  guard let sz = sizeAttr(el, kAXSizeAttribute as CFString) else { return 0 }
  return Double(max(0, sz.width)) * Double(max(0, sz.height))
}

let start = nowMs()
let appEl = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(appEl, 1.5)

var windows: [AXUIElement] = []
if let value = attrValue(appEl, kAXWindowsAttribute as CFString), let arr = value as? [AXUIElement] {
  windows = arr
}
if windows.isEmpty, let value = attrValue(appEl, kAXFocusedWindowAttribute as CFString) {
  windows = [value as! AXUIElement]
}
if windows.isEmpty {
  fail("window_unavailable", Int(pid), "no_window", permission: true)
  exit(0)
}

// 选择面积最大的窗口作为主窗口（避免误选弹窗/菜单）。
var root = windows[0]
var bestArea = areaOf(root)
if windows.count > 1 {
  for w in windows.dropFirst() {
    let a = areaOf(w)
    if a > bestArea { root = w; bestArea = a }
  }
}

var windowTitle = stringAttr(root, kAXTitleAttribute as CFString)
if windowTitle.isEmpty { windowTitle = stringAttr(appEl, kAXTitleAttribute as CFString) }

var nodes: [[String: Any]] = []
var texts: [String] = []
var seen = Set<String>()
var stack: [AXUIElement] = [root]
var scanned = 0
var truncated = false
let maxTexts = 240

while let el = stack.popLast() {
  if scanned >= maxNodes || (nowMs() - start) > maxMs || texts.count >= maxTexts {
    truncated = true
    break
  }
  scanned += 1
  let kids = childrenOf(el)
  let raw = textOf(el)
  if !raw.isEmpty && raw.count <= 160 && !seen.contains(raw) {
    seen.insert(raw)
    var x = 0, y = 0, w = 0, h = 0
    if let p = pointAttr(el, kAXPositionAttribute as CFString), let sz = sizeAttr(el, kAXSizeAttribute as CFString) {
      x = Int(p.x.rounded())
      y = Int(p.y.rounded())
      w = Int(sz.width.rounded())
      h = Int(sz.height.rounded())
    }
    texts.append(raw)
    nodes.append(["t": raw, "x": x, "y": y, "w": w, "h": h, "off": false])
  }
  if !kids.isEmpty {
    for k in kids.reversed() { stack.append(k) }
  }
}

emit([
  "status": "ok",
  "source": "uia",
  "running": true,
  "pid": Int(pid),
  "windowTitle": windowTitle,
  "nodes": nodes,
  "texts": texts,
  "nodesScanned": scanned,
  "totalNodes": scanned,
  "truncated": truncated,
  "elapsedMs": max(0, nowMs() - start),
  "permission": true
])