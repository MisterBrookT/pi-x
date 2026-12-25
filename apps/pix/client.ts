// Talks to pix.app, the one app that holds pix's macOS permissions. Node's own modules only: the app carries a copy of this
// file and setup.ts, so both work without any pix version folder.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export type Permission = "accessibility" | "screen" | "files";
export type Permissions = Record<Permission, boolean>;
export type Tool = "ocr" | "click" | "keys" | "clip" | "appshot" | "desk";
export interface Readable { path: string; ok: boolean; why?: string; entries?: number; openedFile?: boolean }

const ANSWER_MS = 40_000, FIRST_ANSWER_MS = 10_000, POLL_MS = 100, OPEN_MS = 15_000;

/** The app is not running (as opposed to: it answered with an error). */
class NotRunning extends Error {}

const open = (app: string, folder: string) => new Promise<void>((resolve, reject) => {
	// By path, in the background, hidden. LaunchServices starts it, so macOS counts it as itself and not under this process.
	const child = spawn("/usr/bin/open", ["-n", "-g", "-j", app, "--args", "serve", folder], { stdio: "ignore", timeout: OPEN_MS });
	child.on("error", reject);
	child.on("close", (code) => { if (code === 0) resolve(); else reject(new Error(`pix.app did not start (open: ${code})`)); });
});

export class PixApp {
	readonly path: string;
	private readonly folder: string;
	private readonly launch: (app: string, folder: string) => Promise<void>;

	constructor(o: { path?: string; folder?: string; launch?: (app: string, folder: string) => Promise<void> } = {}) {
		this.path = o.path ?? join(homedir(), "Applications", "pix.app");
		this.folder = o.folder ?? join(homedir(), "Library", "Caches", "pix");
		this.launch = o.launch ?? open;
	}

	get installed(): boolean { return existsSync(join(this.path, "Contents", "MacOS", "pix")); }

	/** What brook runs once, at the Mac. */
	get setupCommand(): string { return `node ${JSON.stringify(join(this.path, "Contents", "Resources", "setup.ts"))} setup`; }

	private send(request: Record<string, unknown>): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const socket = createConnection(join(this.folder, "app.sock"));
			let text = "";
			socket.setEncoding("utf8");
			socket.setTimeout(ANSWER_MS, () => socket.destroy(new Error(`pix.app did not answer '${String(request.cmd)}'`)));
			socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
			socket.on("data", (chunk) => { text += String(chunk); });
			socket.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOENT" || e.code === "ECONNREFUSED" ? new NotRunning(e.message) : e));
			socket.on("close", () => {
				try {
					const reply = JSON.parse(text) as { ok: boolean; result?: unknown; error?: { message: string } };
					if (reply.ok) resolve(reply.result); else reject(new Error(`pix.app: ${reply.error?.message ?? "failed"}`));
				} catch { reject(new Error(`pix.app closed the connection on '${String(request.cmd)}'`)); }
			});
		});
	}

	/** Ask the app; start it when it is not running. */
	private async call(request: Record<string, unknown>): Promise<unknown> {
		try { return await this.send(request); } catch (e) { if (!(e instanceof NotRunning)) throw e; }
		if (!this.installed) throw new Error(`pix.app is not installed at ${this.path}`);
		await this.launch(this.path, this.folder);
		for (const until = Date.now() + FIRST_ANSWER_MS; ;) {
			try { return await this.send(request); } catch (e) { if (!(e instanceof NotRunning) || Date.now() > until) throw e; }
			await new Promise((r) => setTimeout(r, POLL_MS));
		}
	}

	async permissions(): Promise<Permissions> { return await this.call({ cmd: "permissions" }) as Permissions; }
	/** Shows macOS's own prompt: only for setup. */
	async ask(permission: Permission): Promise<void> { await this.call({ cmd: "ask", args: [permission] }); }
	async read(paths: string[]): Promise<Readable[]> { return await this.call({ cmd: "read", args: paths }) as Readable[]; }
	async backend(): Promise<{ socket: string; program: string }> { return await this.call({ cmd: "backend" }) as { socket: string; program: string }; }

	/** Run one of the helpers inside the app, with the app's permissions. */
	async tool(name: Tool, args: string[]): Promise<string> {
		const r = await this.call({ cmd: "tool", name, args }) as { code: number; stdout: string; stderr: string };
		if (r.code !== 0) throw new Error(`${name} failed: ${r.stderr.trim() || `exit ${r.code}`}`);
		return r.stdout;
	}

	/** Stop it if it runs; the next use starts it again. */
	async quit(): Promise<void> {
		try { await this.send({ cmd: "quit" }); } catch (e) { if (!(e instanceof NotRunning)) throw e; }
	}
}
