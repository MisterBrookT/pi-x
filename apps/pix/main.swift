// pix.app's program. macOS counts a child process under the app that started it, so what runs from here uses the permissions
// granted to pix.app.
//   pix --run <command> [args]   a background job (launchd): passes signals on, returns the job's exit code
//   pix serve <folder>           answers on <folder>/app.sock; the computer plugin starts it with `open`
//   pix permissions | ask <permission> | read <path...>   run by the server, each in a new process (macOS keeps old answers
//                                                         in a running one)
// Opened by hand it does nothing.
import AppKit
import ApplicationServices
import ScreenCaptureKit

let args = Array(CommandLine.arguments.dropFirst())
let toolSeconds = 30.0, probeSeconds = 5.0
let notFound: Int32 = 127, badUsage: Int32 = 2

func printJSON(_ value: Any) {
	let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
	FileHandle.standardOutput.write(data + Data("\n".utf8))
}

// ---- --run

nonisolated(unsafe) var job: pid_t = 0

func runJob(_ command: [String]) -> Int32 {
	guard let program = command.first else { return badUsage }
	let forwarded = [SIGTERM, SIGINT, SIGHUP]
	var held = sigset_t(), before = sigset_t(), attr: posix_spawnattr_t?
	sigemptyset(&held)
	for s in forwarded { sigaddset(&held, s) }
	// Held until the job exists, so a signal sent during the start is not lost. The job itself starts with the usual handling.
	sigprocmask(SIG_BLOCK, &held, &before)
	for s in forwarded { signal(s) { if job > 0 { kill(job, $0) } } }
	posix_spawnattr_init(&attr)
	posix_spawnattr_setsigmask(&attr, &before)
	posix_spawnattr_setsigdefault(&attr, &held)
	posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF))
	var argv = command.map { strdup($0) } + [nil]
	let failed = posix_spawn(&job, program, nil, &attr, &argv, environ)
	sigprocmask(SIG_SETMASK, &before, nil)
	guard failed == 0 else {
		FileHandle.standardError.write(Data("pix --run: \(program): \(String(cString: strerror(failed)))\n".utf8))
		return notFound
	}
	var status: Int32 = 0
	while waitpid(job, &status, 0) < 0 && errno == EINTR {}
	let killedBy = status & 0x7f
	return killedBy == 0 ? (status >> 8) & 0xff : 128 + killedBy
}

// ---- permissions

/// Opening this file is the usual Full Disk Access check: it shows no prompt, unlike the folders of other apps.
func canReadProtectedFiles() -> Bool {
	let fd = open(NSHomeDirectory() + "/Library/Application Support/com.apple.TCC/TCC.db", O_RDONLY)
	if fd >= 0 { close(fd) }
	return fd >= 0
}

func permissions() -> [String: Bool] {
	["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(), "files": canReadProtectedFiles()]
}

/// Makes macOS list pix in the settings page. Shows macOS's own prompts: only `app.mjs setup` asks for it.
func ask(_ permission: String) -> Int32 {
	switch permission {
	case "accessibility":
		_ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
	case "screen":
		_ = CGRequestScreenCaptureAccess()
		// Newer macOS lists an app only after it really tried to capture.
		let tried = DispatchSemaphore(value: 0)
		SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { _, _ in tried.signal() }
		_ = tried.wait(timeout: .now() + probeSeconds)
	case "files": _ = canReadProtectedFiles()
	default: return badUsage
	}
	return 0
}

/// Can these files or folders really be read? Says only yes or why not, never what is in them.
func readable(_ paths: [String]) -> [[String: Any]] {
	// Without the permission, touching another app's folder raises a prompt.
	guard canReadProtectedFiles() else { return paths.map { ["path": $0, "ok": false, "why": "Full Disk Access is missing"] } }
	return paths.map { path in
		do {
			var isFolder: ObjCBool = false
			guard FileManager.default.fileExists(atPath: path, isDirectory: &isFolder) else { return ["path": path, "ok": false, "why": "not there"] }
			var file: String? = path, entries = 1
			if isFolder.boolValue {
				entries = try FileManager.default.contentsOfDirectory(atPath: path).count
				file = FileManager.default.enumerator(atPath: path)?.lazy.compactMap { $0 as? String }.map { path + "/" + $0 }.first {
					var folder: ObjCBool = false
					return FileManager.default.fileExists(atPath: $0, isDirectory: &folder) && !folder.boolValue
				}
			}
			if let file { let h = try FileHandle(forReadingFrom: URL(fileURLWithPath: file)); _ = try h.read(upToCount: 1); try h.close() }
			return ["path": path, "ok": true, "entries": entries, "openedFile": file != nil]
		} catch { return ["path": path, "ok": false, "why": error.localizedDescription] }
	}
}

// ---- serve

struct Refused: Error { let message: String }

final class Server: @unchecked Sendable {
	let folder: String
	let helpers = Bundle.main.bundlePath + "/Contents/Helpers"
	/// The only programs a client can start.
	let tools = ["ocr", "click", "keys", "clip", "appshot", "desk"]
	let backendLock = NSLock()
	var backend: Process?
	var backendSocket: String { folder + "/backend.sock" }

	init(folder: String) { self.folder = folder }

	func listenForever() {
		signal(SIGPIPE, SIG_IGN)
		try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
		chmod(folder, S_IRWXU)
		let path = folder + "/app.sock"
		// Two starts at once: the second one leaves the first one's socket alone.
		let lock = open(path + ".lock", O_CREAT | O_RDWR | O_CLOEXEC, S_IRUSR | S_IWUSR)
		guard lock >= 0, flock(lock, LOCK_EX | LOCK_NB) == 0 else { exit(0) }
		guard let server = Self.connectTo(path, listening: true) else { exit(1) }
		// A backend left by a server that was killed no longer counts as pix.app's.
		if let old = Self.connectTo(backendSocket, listening: false) {
			let bye = Data("{\"id\":\"old\",\"cmd\":\"shutdown\"}\n".utf8)
			_ = bye.withUnsafeBytes { write(old, $0.baseAddress, $0.count) }
			close(old)
			usleep(600_000)  // it answers before it quits
		}
		while true {
			let client = accept(server, nil, nil)
			guard client >= 0 else { continue }
			_ = fcntl(client, F_SETFD, FD_CLOEXEC)
			Thread.detachNewThread { self.answer(FileHandle(fileDescriptor: client, closeOnDealloc: true)) }
		}
	}

	static func connectTo(_ path: String, listening: Bool) -> Int32? {
		let fd = socket(AF_UNIX, SOCK_STREAM, 0)
		_ = fcntl(fd, F_SETFD, FD_CLOEXEC)
		var address = sockaddr_un()
		address.sun_family = sa_family_t(AF_UNIX)
		guard fd >= 0, path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
		withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
		if listening { unlink(path) }
		let failed = withUnsafePointer(to: &address) {
			$0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
				let size = socklen_t(MemoryLayout<sockaddr_un>.size)
				return listening ? bind(fd, $0, size) : connect(fd, $0, size)
			}
		}
		if failed != 0 || (listening && (chmod(path, S_IRUSR | S_IWUSR) != 0 || listen(fd, 8) != 0)) { close(fd); return nil }
		return fd
	}

	/// One JSON line in, one JSON line out.
	func answer(_ client: FileHandle) {
		var line = Data()
		while !line.contains(0x0A) {
			let more = client.availableData
			if more.isEmpty { return }
			line.append(more)
		}
		var reply: [String: Any]
		var quit = false
		do {
			guard let request = try JSONSerialization.jsonObject(with: line) as? [String: Any], let cmd = request["cmd"] as? String else { throw Refused(message: "not a request") }
			quit = cmd == "quit"
			reply = ["ok": true, "result": try handle(cmd, request)]
		} catch { reply = ["ok": false, "error": ["message": (error as? Refused)?.message ?? error.localizedDescription]] }
		if let data = try? JSONSerialization.data(withJSONObject: reply) { try? client.write(contentsOf: data + Data("\n".utf8)) }
		if quit { stopBackend(); exit(0) }
	}

	func handle(_ cmd: String, _ request: [String: Any]) throws -> Any {
		let list = request["args"] as? [String] ?? []
		switch cmd {
		case "permissions": return try own(["permissions"])
		case "read": return try own(["read"] + list)
		case "ask":
			guard let r = try? run(Bundle.main.executablePath!, ["ask"] + list), r.code == 0 else { throw Refused(message: "unknown permission") }
			return [String: Any]()
		case "tool":
			guard let name = request["name"] as? String, tools.contains(name) else { throw Refused(message: "pix.app has no such helper") }
			let r = try run(helpers + "/" + name, list)
			return ["code": Int(r.code), "stdout": r.out, "stderr": r.err]
		case "backend": return try startBackend()
		case "quit": return [String: Any]()
		default: throw Refused(message: "unknown command \(cmd)")
		}
	}

	func own(_ list: [String]) throws -> Any {
		let r = try run(Bundle.main.executablePath!, list)
		guard r.code == 0 else { throw Refused(message: "pix \(list[0]) failed (\(r.code)) \(r.err)") }
		return try JSONSerialization.jsonObject(with: Data(r.out.utf8))
	}

	func run(_ program: String, _ list: [String]) throws -> (code: Int32, out: String, err: String) {
		let p = Process(), out = Pipe(), err = Pipe(), reading = DispatchGroup()
		p.executableURL = URL(fileURLWithPath: program)
		p.arguments = list
		p.standardInput = FileHandle.nullDevice
		p.standardOutput = out
		p.standardError = err
		nonisolated(unsafe) var texts = [Data(), Data()]
		try p.run()
		for (i, pipe) in [out, err].enumerated() {
			reading.enter()
			Thread.detachNewThread { let d = pipe.fileHandleForReading.readDataToEndOfFile(); DispatchQueue.main.async { texts[i] = d; reading.leave() } }
		}
		guard reading.wait(timeout: .now() + toolSeconds) == .success else {
			p.terminate()
			throw Refused(message: "\(list.first ?? program) took longer than \(Int(toolSeconds)) s")
		}
		p.waitUntilExit()
		return (p.terminationStatus, String(decoding: texts[0], as: UTF8.self), String(decoding: texts[1], as: UTF8.self))
	}

	/// The pi-computer-use backend, on its own socket. Its program runs unchanged.
	func startBackend() throws -> [String: Any] {
		backendLock.lock()
		defer { backendLock.unlock() }
		let program = helpers + "/bridge"
		if backend?.isRunning != true {
			let p = Process()
			p.executableURL = URL(fileURLWithPath: program)
			p.arguments = ["serve", "--socket", backendSocket]
			try p.run()
			backend = p
		}
		return ["socket": backendSocket, "program": program]
	}

	func stopBackend() {
		backendLock.lock()
		defer { backendLock.unlock() }
		if let backend, backend.isRunning { backend.terminate(); backend.waitUntilExit() }
	}
}

switch args.first {
case "--run": exit(runJob(Array(args.dropFirst())))
case "permissions": printJSON(permissions())
case "ask": exit(ask(args.count > 1 ? args[1] : ""))
case "read": printJSON(readable(Array(args.dropFirst())))
case "serve" where args.count == 2:
	let server = Server(folder: args[1])
	NSApplication.shared.setActivationPolicy(.prohibited)
	signal(SIGTERM, SIG_IGN)
	let stop = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
	stop.setEventHandler { server.stopBackend(); exit(0) }
	stop.resume()
	Thread.detachNewThread { server.listenForever() }
	NSApplication.shared.run()
case nil: exit(0)
default:
	FileHandle.standardError.write(Data("usage: pix --run <command> [args]\n".utf8))
	exit(badUsage)
}
