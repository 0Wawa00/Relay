import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let width = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: width,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let factor = CGFloat(width) / 1024
        NSGraphicsContext.current!.cgContext.scaleBy(x: factor, y: factor)
        let shape = NSBezierPath(roundedRect: NSRect(x: 92, y: 92, width: 840, height: 840),
            xRadius: 192, yRadius: 192)
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.24)
        shadow.shadowBlurRadius = 32
        shadow.shadowOffset = NSSize(width: 0, height: -14)
        NSGraphicsContext.saveGraphicsState()
        shadow.set()
        NSColor.white.setFill()
        shape.fill()
        NSGraphicsContext.restoreGraphicsState()
        NSGradient(starting: NSColor(srgbRed:0.30,green:0.15,blue:0.81,alpha:1),
                   ending: NSColor(srgbRed:0.59,green:0.46,blue:1,alpha:1))!.draw(in: shape,angle: 72)
        func segment(_ x:Int,_ y:Int,_ opacity:CGFloat) {
            let path=NSBezierPath()
            path.move(to:NSPoint(x:x,y:y))
            path.line(to:NSPoint(x:x+234,y:y))
            path.line(to:NSPoint(x:x+434,y:y+244))
            path.line(to:NSPoint(x:x+200,y:y+244))
            path.close()
            NSColor.white.withAlphaComponent(opacity).setFill()
            path.fill()
        }
        segment(224,530,0.78)
        segment(353,250,1)
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let dest = folder.appendingPathComponent("icon_\(size)x\(size)\(suffix).png")
        try bitmap.representation(using:.png,properties:[:])!.write(to:dest)
    }
}
