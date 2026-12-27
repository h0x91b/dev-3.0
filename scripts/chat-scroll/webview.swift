// A WKWebView in a window nobody sees, driven by JSON lines on stdin. Playwright's WebKit has no trackpad: only the
// system's own web view takes scroll events with gesture and momentum phases, as the desktop app does.
import AppKit
import WebKit

setbuf(stdout, nil)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

func reply(_ value: [String: Any]) {
	let data = try! JSONSerialization.data(withJSONObject: value)
	print(String(data: data, encoding: .utf8)!)
}

final class QuietWindow: NSWindow {
	override var canBecomeKey: Bool { true }
	override var isKeyWindow: Bool { true }
	override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

let arguments = CommandLine.arguments
let width = Double(arguments.count > 1 ? arguments[1] : "1280")!
let height = Double(arguments.count > 2 ? arguments[2] : "860")!
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: height), configuration: config)
let window = QuietWindow(contentRect: NSRect(x: -20000, y: -20000, width: width, height: height), styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web
let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
if web.responds(to: occlusion) {
	typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
	unsafeBitCast(web.method(for: occlusion), to: Setter.self)(web, occlusion, false)
}
window.orderBack(nil)
window.makeFirstResponder(web)

/// kCGScrollWheelEventScrollPhase and ...MomentumPhase take these values.
let phases = ["none": 0, "began": 1, "changed": 2, "ended": 4]
let momentums = ["none": 0, "began": 1, "changed": 2, "ended": 3]

func wheel(_ dy: Double, phase: String, momentum: String, x: Double, y: Double) {
	guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(dy.rounded()), wheel2: 0, wheel3: 0) else { return }
	event.setIntegerValueField(CGEventField(rawValue: 99)!, value: Int64(phases[phase]!))
	event.setIntegerValueField(CGEventField(rawValue: 123)!, value: Int64(momentums[momentum]!))
	event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
	event.setDoubleValueField(.scrollWheelEventPointDeltaAxis1, value: dy)
	// An event made this way has no window, so AppKit hands its screen place on as the place in the window.
	event.location = CGPoint(x: x, y: (NSScreen.screens.first?.frame.maxY ?? 0) - (height - y))
	guard let ns = NSEvent(cgEvent: event) else { return }
	web.scrollWheel(with: ns)
}

func mouse(_ type: NSEvent.EventType, x: Double, y: Double) {
	guard let event = NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: height - y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1) else { return }
	switch type {
	case .leftMouseDown: web.mouseDown(with: event)
	case .leftMouseUp: web.mouseUp(with: event)
	case .leftMouseDragged: web.mouseDragged(with: event)
	default: web.mouseMoved(with: event)
	}
}

/// Steps at the display's rate; each is `[dy, phase, momentum]`.
var timer: Timer?
func play(_ steps: [[Any]], x: Double, y: Double, id: Int) {
	var at = 0
	timer = Timer(timeInterval: 1.0 / 120.0, repeats: true) { timer in
		guard at < steps.count else {
			timer.invalidate()
			return reply(["id": id, "ok": true])
		}
		let step = steps[at]
		at += 1
		wheel((step[0] as! NSNumber).doubleValue, phase: step[1] as! String, momentum: step[2] as! String, x: x, y: y)
	}
	RunLoop.main.add(timer!, forMode: .common)
}

/// One picture after another for as long as it is on, each named by its time in ms.
var filming: String?
var filmStart = 0.0
func film() {
	guard let folder = filming else { return }
	let at = Int((ProcessInfo.processInfo.systemUptime - filmStart) * 1000)
	let config = WKSnapshotConfiguration()
	config.afterScreenUpdates = false
	config.snapshotWidth = 640
	web.takeSnapshot(with: config) { image, _ in
		if let image, let tiff = image.tiffRepresentation, let jpeg = NSBitmapImageRep(data: tiff)?.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) {
			DispatchQueue.global().async { try? jpeg.write(to: URL(fileURLWithPath: String(format: "%@/%06d.jpg", folder, at))) }
		}
		film()
	}
}

func handle(_ message: [String: Any]) {
	let id = message["id"] as? Int ?? 0
	switch message["do"] as? String {
	case "open":
		web.load(URLRequest(url: URL(string: message["url"] as! String)!))
		reply(["id": id, "ok": true])
	case "eval":
		web.callAsyncJavaScript(message["js"] as! String, arguments: [:], in: nil, in: .page) { result in
			switch result {
			case .success(let value): reply(["id": id, "ok": true, "value": value is NSNull ? NSNull() : value])
			case .failure(let error): reply(["id": id, "ok": false, "error": "\(error)"])
			}
		}
	case "wheel":
		play(message["steps"] as! [[Any]], x: message["x"] as! Double, y: message["y"] as! Double, id: id)
	case "mouse":
		let types: [String: NSEvent.EventType] = ["down": .leftMouseDown, "up": .leftMouseUp, "drag": .leftMouseDragged, "move": .mouseMoved]
		mouse(types[message["type"] as! String]!, x: message["x"] as! Double, y: message["y"] as! Double)
		reply(["id": id, "ok": true])
	case "film":
		let was = filming
		filming = message["folder"] as? String
		if was == nil {
			filmStart = ProcessInfo.processInfo.systemUptime
			film()
		}
		reply(["id": id, "ok": true])
	case "shot":
		web.takeSnapshot(with: nil) { image, error in
			if let image, let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
				try? png.write(to: URL(fileURLWithPath: message["path"] as! String))
			}
			reply(["id": id, "ok": error == nil])
		}
	default: reply(["id": id, "ok": false, "error": "unknown command"])
	}
}

DispatchQueue.global().async {
	while let line = readLine() {
		guard let data = line.data(using: .utf8), let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
		DispatchQueue.main.async { handle(message) }
	}
	exit(0)
}
app.run()
