// 把一段字（多半是个网址）画成二维码，存成 PNG。手机相机一扫就能打开，省得在两台机器之间抄网址。
// 用法：swift door/qr.swift <要画的字> <存到哪儿.png>
// 只用系统自带的本事（CoreImage），不装别的东西。带钥匙的网址画出来的图也带钥匙：看完就删，别往外发。
import AppKit
import CoreImage

let arguments = CommandLine.arguments
guard arguments.count == 3, let message = arguments[1].data(using: .utf8) else {
    FileHandle.standardError.write("用法：swift qr.swift <要画的字> <存到哪儿.png>\n".data(using: .utf8)!)
    exit(2)
}
guard let filter = CIFilter(name: "CIQRCodeGenerator") else { exit(1) }
filter.setValue(message, forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
guard let code = filter.outputImage else { exit(1) }
// 原图一格只有一个像素：放大十二倍，四周留一圈白边，相机才好认。
let scaled = code.transformed(by: CGAffineTransform(scaleX: 12, y: 12))
let margin: CGFloat = 48
let size = NSSize(width: scaled.extent.width + margin * 2, height: scaled.extent.height + margin * 2)
let image = NSImage(size: size)
image.lockFocus()
NSColor.white.setFill()
NSRect(origin: .zero, size: size).fill()
NSGraphicsContext.current?.imageInterpolation = .none
NSBitmapImageRep(ciImage: scaled).draw(in: NSRect(x: margin, y: margin, width: scaled.extent.width, height: scaled.extent.height))
image.unlockFocus()
guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
do {
    try png.write(to: URL(fileURLWithPath: arguments[2]))
} catch {
    FileHandle.standardError.write("没存成：\(error.localizedDescription)\n".data(using: .utf8)!)
    exit(1)
}
