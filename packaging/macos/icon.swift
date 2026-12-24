import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let sourcePath = CommandLine.arguments.count > 2 ? CommandLine.arguments[2] : "packaging/macos/relay-icon.png"
guard let source = NSImage(contentsOfFile: sourcePath) else {
    fputs("Failed to load icon image: \(sourcePath)\n", stderr)
    exit(1)
}

for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let width = size * scale
        let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: width,
            pixelsHigh: width,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        )!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let factor = CGFloat(width) / 1024
        NSGraphicsContext.current!.cgContext.scaleBy(x: factor, y: factor)
        let rect = NSRect(x: 92, y: 92, width: 840, height: 840)
        let shape = NSBezierPath(roundedRect: rect, xRadius: 192, yRadius: 192)
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.22)
        shadow.shadowBlurRadius = 32
        shadow.shadowOffset = NSSize(width: 0, height: -14)
        NSGraphicsContext.saveGraphicsState()
        shadow.set()
        NSColor.white.setFill()
        shape.fill()
        NSGraphicsContext.restoreGraphicsState()
        NSGraphicsContext.saveGraphicsState()
        shape.addClip()
        source.draw(
            in: rect,
            from: NSRect(origin: .zero, size: source.size),
            operation: .sourceOver,
            fraction: 1.0
        )
        NSGraphicsContext.restoreGraphicsState()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let dest = folder.appendingPathComponent("icon_\(size)x\(size)\(suffix).png")
        try bitmap.representation(using: .png, properties: [:])!.write(to: dest)
    }
}
