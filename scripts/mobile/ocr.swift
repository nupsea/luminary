// Prints the text in an image, one line per region, using macOS's Vision framework:
//   swiftc -O ocr.swift -o ocr && ./ocr <image.png>
// macOS ships it, so the iOS check needs no OCR install (Homebrew builds tesseract from
// source on Intel runners, which outlasts the job).
import AppKit
import Vision

guard CommandLine.arguments.count == 2,
      let image = NSImage(contentsOfFile: CommandLine.arguments[1]),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("usage: ocr <image>\n".data(using: .utf8)!)
    exit(2)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try VNImageRequestHandler(cgImage: cg).perform([request])
for observation in request.results ?? [] {
    if let line = observation.topCandidates(1).first?.string { print(line) }
}
