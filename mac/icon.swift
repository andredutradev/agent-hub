// Draws the app icon (the four squares of web/public/favicon.svg on a dark tile): swift mac/icon.swift out.png
import AppKit

let size = 1024.0
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

func color(_ hex: Int) -> NSColor {
  NSColor(srgbRed: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255, alpha: 1)
}
// the grid of macOS icons: an 824 pt tile centered in 1024
let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 186, yRadius: 186)
NSGradient(starting: color(0x24262C), ending: color(0x131418))!.draw(in: tile, angle: -90)

let side = 208.0, gap = 70.0
let start = (size - side * 2 - gap) / 2
for (col, row, hex) in [(0, 1, 0xD97757), (1, 1, 0x10A37F), (0, 0, 0x4285F4), (1, 0, 0x8957E5)] {
  color(hex).setFill()
  NSBezierPath(roundedRect: NSRect(x: start + Double(col) * (side + gap), y: start + Double(row) * (side + gap), width: side, height: side), xRadius: 56, yRadius: 56).fill()
}
try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
