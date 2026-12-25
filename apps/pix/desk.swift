// What screen mode asks about apps and windows, without AppleScript (which would need one more permission, Automation).
//   desk pid <app>        process id of a running app, by the name people or the system use for it
//   desk front            "<name>, <pid>" of the app in front
//   desk open <app>       open it, or bring its window back
//   desk raise <pid>      bring this process to the front
//   desk windows <pid>    "x,y,w,h" in points, one window per line
// Exit 1: not found. raise and windows need Accessibility.
import AppKit
import ApplicationServices

let a = CommandLine.arguments
let missing: Int32 = 1, badUsage: Int32 = 2
func fail(_ why: String, _ code: Int32 = missing) -> Never { FileHandle.standardError.write(Data("\(why)\n".utf8)); exit(code) }

func names(_ app: NSRunningApplication) -> [String] {
	// The shown name can be translated; the bundle's and the program's names are not.
	[app.localizedName, app.bundleURL?.deletingPathExtension().lastPathComponent, app.executableURL?.lastPathComponent].compactMap { $0 }
}
func running(_ name: String) -> NSRunningApplication? {
	let found = NSWorkspace.shared.runningApplications.filter { names($0).contains(name) }
	return found.first { $0.activationPolicy == .regular } ?? found.first
}
func pidArgument() -> pid_t { guard a.count == 3, let pid = pid_t(a[2]) else { fail("a process id is needed", badUsage) }; return pid }
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
	var value: CFTypeRef?
	return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

switch a.count > 1 ? a[1] : "" {
case "pid" where a.count == 3:
	guard let app = running(a[2]) else { fail("\(a[2]) is not running") }
	print(app.processIdentifier)
case "front":
	guard let app = NSWorkspace.shared.frontmostApplication else { fail("no app is in front") }
	print("\(app.localizedName ?? ""), \(app.processIdentifier)")
case "open" where a.count == 3:
	let p = Process()
	p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
	p.arguments = ["-a", running(a[2])?.bundleURL?.path ?? a[2]]
	try p.run()
	p.waitUntilExit()
	exit(p.terminationStatus)
case "raise":
	let r = AXUIElementSetAttributeValue(AXUIElementCreateApplication(pidArgument()), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
	if r != .success { fail("could not bring it to the front (\(r.rawValue))") }
case "windows":
	guard let windows = attribute(AXUIElementCreateApplication(pidArgument()), kAXWindowsAttribute) as? [AXUIElement] else { fail("its windows cannot be read") }
	for window in windows {
		var at = CGPoint.zero, size = CGSize.zero
		guard let p = attribute(window, kAXPositionAttribute), let s = attribute(window, kAXSizeAttribute),
			AXValueGetValue(p as! AXValue, .cgPoint, &at), AXValueGetValue(s as! AXValue, .cgSize, &size) else { continue }
		print([at.x, at.y, size.width, size.height].map { String(Int($0.rounded())) }.joined(separator: ","))
	}
default: fail("usage: desk pid <app> | front | open <app> | raise <pid> | windows <pid>", badUsage)
}
