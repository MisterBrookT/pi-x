// pix.app's permissions, on the command line.
//   node setup.ts                  what is granted and what is missing; opens nothing
//   node setup.ts setup            at the Mac: opens the settings page of each missing permission, one after the other
//   node setup.ts files <path...>  can pix.app read these files or folders? prints yes or why not, never their content
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { type Permission, PixApp, type Readable } from "./client.ts";

const PAGE = "x-apple.systempreferences:com.apple.preference.security?";
const NEEDED: { key: Permission; label: string; use: string; page: string }[] = [
	{ key: "accessibility", label: "Accessibility", use: "read windows, click and type", page: `${PAGE}Privacy_Accessibility` },
	{ key: "screen", label: "Screen & System Audio Recording", use: "see windows", page: `${PAGE}Privacy_ScreenCapture` },
	{ key: "files", label: "Full Disk Access", use: "background jobs that read other apps' files", page: `${PAGE}Privacy_AllFiles` },
];
const LOOK_MS = 2_000, WAIT_MS = 10 * 60_000;

export interface World {
	app: Pick<PixApp, "path" | "installed" | "permissions" | "ask" | "read" | "quit" | "setupCommand">;
	say(line: string): void;
	openPage(url: string): void;
	/** A person is at this terminal. */
	attended: boolean;
	sleep(ms: number): Promise<void>;
}

const readLine = (r: Readable) => `${r.ok ? "yes" : "NO "} ${r.path}${r.ok ? r.openedFile ? "" : " (listed; no file in it to open)" : `: ${r.why ?? "unknown"}`}`;

/** -> exit code: 0 all there, 1 something is missing, 2 not possible now. */
export async function main(argv: string[], w: World): Promise<number> {
	const [command = "status", ...rest] = argv;
	if (!["status", "setup", "files"].includes(command) || (command === "files" && !rest.length)) { w.say("usage: setup.ts [status | setup | files <path...>]"); return 2; }
	if (!w.app.installed) { w.say(`pix.app is not installed at ${w.app.path}`); return 2; }
	if (command === "files") {
		const results = await w.app.read(rest);
		for (const r of results) w.say(readLine(r));
		return results.every((r) => r.ok) ? 0 : 1;
	}
	let have = await w.app.permissions();
	for (const p of NEEDED) w.say(`${have[p.key] ? "granted" : "MISSING"}  ${p.label} (${p.use})`);
	const missing = NEEDED.filter((p) => !have[p.key]);
	if (!missing.length) { w.say("pix.app has everything it needs."); return 0; }
	if (command === "status") { w.say(`To grant them, at the Mac: ${w.app.setupCommand}`); return 1; }
	if (!w.attended) { w.say("setup opens windows on the screen: run it yourself, in a terminal at the Mac."); return 2; }
	for (const [i, p] of missing.entries()) {
		w.say(`\n${i + 1} of ${missing.length}: turn on "pix" under ${p.label}. Not in the list? Press + and choose ${w.app.path}`);
		await w.app.ask(p.key);
		w.openPage(p.page);
		for (let waited = 0; !have[p.key]; waited += LOOK_MS) {
			if (waited >= WAIT_MS) { w.say(`Still missing: ${p.label}. Run this again when you are ready.`); return 1; }
			await w.sleep(LOOK_MS);
			// A running app can keep its old answer for this one; the next question starts it again.
			if (p.key === "screen") await w.app.quit();
			have = await w.app.permissions();
		}
		w.say("done");
	}
	w.say("\npix.app has everything it needs.");
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	process.exitCode = await main(process.argv.slice(2), {
		app: new PixApp(),
		say: (line) => console.log(line),
		openPage: (url) => { spawnSync("/usr/bin/open", [url]); },
		attended: process.stdin.isTTY && process.stdout.isTTY,
		sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
	});
}
