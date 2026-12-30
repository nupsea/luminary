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
// Accurate first, then fast: on the macOS 27 runner image `.accurate` raised a bare
// nilError. A failure exits 3 with the reason, so screen_check.sh can fall back.
for level in [VNRequestTextRecognitionLevel.accurate, .fast] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = level
    do {
        try VNImageRequestHandler(cgImage: cg).perform([request])
    } catch {
        FileHandle.standardError.write("ocr: \(error)\n".data(using: .utf8)!)
        continue
    }
    for observation in request.results ?? [] {
        if let line = observation.topCandidates(1).first?.string { print(line) }
    }
    exit(0)
}
exit(3)
