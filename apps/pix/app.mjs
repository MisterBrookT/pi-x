#!/usr/bin/env node
// Builds pix.app and puts it in ~/Applications. Starts nothing and opens nothing.
//   node apps/pix/app.mjs build <folder>            build and sign it there, install nothing
//   node apps/pix/app.mjs install [--sign <name>]   build, check, install; keeps the one before
//   node apps/pix/app.mjs back                      put the one before back
//   node apps/pix/app.mjs status                    installed, up to date, signed by what
// macOS ties a permission to the app's designated requirement: its bundle id and its certificate. So an update is signed with the
// certificate of the installed app, and one whose requirement differs is refused.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PixApp } from "./client.ts";

const here = dirname(fileURLToPath(import.meta.url)), native = join(here, "../../plugins/computer/native");
export const BUNDLE_ID = "dev.brook.pix";
/** The computer-use backend, pi-computer-use 0.5.1: its own source, unchanged. (Its npm package lacks the two cursor files.) */
const BACKEND = {
	from: "https://raw.githubusercontent.com/injaneity/pi-computer-use/4b8dbd7eaa13328ab1a8a4b55d0be0b077de7d62/",
	license: "LICENSE",
	sha256: {
		"native/macos/agent_cursor.swift": "96017adbf4b851cd034c195f2215122e1de8ad6f7454857b47706f4ba6a83687",
		"native/macos/agent_cursor_motion.swift": "bbe26e29317ecf1dc9dace61e37e2054147d3bc47f9b424dfcc76c3e5bca4b52",
		"native/macos/bridge.swift": "adb5a4eb6ada931a5cbc16761fec7dbe27a290900326a4142bd7f4097865a7ba",
		"LICENSE": "c269a9558b881ddb20c263823a393a101d2b8c7b668d51e9666e79d2614d4b2b",
	},
};

const sh = (file, args, o = {}) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...o });
const swiftFiles = () => [join(here, "desk.swift"), ...readdirSync(native).filter(f => f.endsWith(".swift")).sort().map(f => join(native, f))];

/** What the app is built from, as one hash: the installed app carries its own, so an old one is seen. */
export function sourceHash() {
	const hash = createHash("sha256").update(JSON.stringify(BACKEND));
	for (const f of [...["Info.plist", "main.swift", "client.ts", "setup.ts"].map(f => join(here, f)), ...swiftFiles()]) hash.update(`\n${basename(f)}\n`).update(readFileSync(f));
	return hash.digest("hex");
}

/** The designated requirement; undefined when not signed. */
export function requirement(app) {
	try { return /^(?:# )?designated => (.+)$/m.exec(sh("codesign", ["-d", "-r-", app]))?.[1]; } catch { return undefined; }
}

/** The certificate in a requirement; undefined for an ad hoc signature, which has none. */
const leafOf = req => /certificate leaf = H"([0-9a-f]{40})"/.exec(req ?? "")?.[1];

/** Throws unless `app` keeps the permissions given to `installed` (a requirement, or undefined for a first install). */
export function checkSignature(app, installed) {
	sh("codesign", ["--verify", "--strict", "--deep", app]);
	const req = requirement(app);
	if (!leafOf(req)) throw new Error("the app has no certificate (ad hoc): macOS would drop its permissions at every update");
	if (!req.startsWith(`identifier "${BUNDLE_ID}" and `)) throw new Error(`the bundle id is not ${BUNDLE_ID}: ${req}`);
	if (installed && req !== installed) throw new Error(`the signature differs from the installed app, so macOS would drop its permissions.\n  installed: ${installed}\n  new:       ${req}`);
	return req;
}

/** Which certificate to sign with: the installed app's; for a first install the one named, or the only one there is. */
export function pickIdentity(identities, { installed, name } = {}) {
	const leaf = leafOf(installed);
	if (leaf) {
		if (!identities.some(i => i.sha1 === leaf)) throw new Error(`the certificate of the installed app (${leaf}) is not in the keychain; another one would drop its permissions`);
		return leaf;
	}
	const fit = name ? identities.filter(i => i.name === name || i.sha1 === name.toLowerCase()) : identities;
	if (fit.length !== 1) throw new Error(`${name ? `no single certificate called ${name}` : "choose a certificate with --sign <name>"}; there are: ${identities.map(i => i.name).join(", ") || "none"}`);
	return fit[0].sha1;
}

const identities = () => [...sh("security", ["find-identity", "-v", "-p", "codesigning"]).matchAll(/([0-9A-F]{40}) "(.+)"/g)].map(([, sha1, name]) => ({ sha1: sha1.toLowerCase(), name }));

async function fetchBackend(folder) {
	const sources = [];
	for (const [path, want] of Object.entries(BACKEND.sha256)) {
		const reply = await fetch(BACKEND.from + path);
		if (!reply.ok) throw new Error(`${BACKEND.from}${path}: ${reply.status}`);
		const data = Buffer.from(await reply.arrayBuffer()), got = createHash("sha256").update(data).digest("hex"), file = join(folder, basename(path));
		if (got !== want) throw new Error(`${path} is not the checked file: ${got}`);
		writeFileSync(file, data);
		if (path.endsWith(".swift")) sources.push(file);
	}
	return { sources, license: join(folder, BACKEND.license) };
}

export const compile = (sources, out, ...more) => sh("swiftc", ["-O", ...more, "-o", out, ...sources], { stdio: ["ignore", "ignore", "pipe"] });

/** Build and sign pix.app inside `folder`. -> its path */
export async function build(folder, identity) {
	const app = join(folder, "pix.app"), contents = join(app, "Contents"), work = mkdtempSync(join(tmpdir(), "pix-app-"));
	try {
		rmSync(app, { recursive: true, force: true });
		for (const d of ["MacOS", "Helpers", "Resources"]) mkdirSync(join(contents, d), { recursive: true });
		const backend = await fetchBackend(work);
		compile([join(here, "main.swift")], join(contents, "MacOS/pix"));
		compile(backend.sources, join(contents, "Helpers/bridge"), "-parse-as-library");
		for (const f of swiftFiles()) compile([f], join(contents, "Helpers", basename(f, ".swift")));
		cpSync(join(here, "Info.plist"), join(contents, "Info.plist"));
		for (const f of ["client.ts", "setup.ts"]) cpSync(join(here, f), join(contents, "Resources", f));
		cpSync(backend.license, join(contents, "Resources/pi-computer-use-LICENSE"));
		writeFileSync(join(contents, "Resources/source"), `${sourceHash()}\n`);
		const sign = (path, id) => sh("codesign", ["--force", "--sign", identity, "--identifier", id, path]);
		for (const f of readdirSync(join(contents, "Helpers"))) sign(join(contents, "Helpers", f), `${BUNDLE_ID}.${f}`);
		sign(app, BUNDLE_ID);
		return app;
	} finally { rmSync(work, { recursive: true, force: true }); }
}

export const places = (home = homedir()) => ({ app: join(home, "Applications/pix.app"), previous: join(home, "Library/Application Support/pix/app.previous") });

/** Put `next` in place of the installed app and keep that one. Both moves are renames; a failed second one is undone. */
export function swap(next, { app, previous }) {
	const old = `${previous}.old`;
	for (const d of [dirname(app), dirname(previous)]) mkdirSync(d, { recursive: true });
	rmSync(old, { recursive: true, force: true });
	if (existsSync(app)) renameSync(app, old);
	try { renameSync(next, app); } catch (e) { if (existsSync(old)) renameSync(old, app); throw e; }
	if (existsSync(old)) { rmSync(previous, { recursive: true, force: true }); renameSync(old, previous); }
}

async function main([command, ...args]) {
	const at = places(), installed = existsSync(at.app) ? requirement(at.app) : undefined, option = k => args.includes(k) ? args[args.indexOf(k) + 1] : undefined;
	const changed = async () => { await new PixApp().quit(); console.log("Background jobs that run under it keep the old build until they restart."); };
	if (command === "build" && args[0]) {
		const app = await build(args[0], pickIdentity(identities(), { installed, name: option("--sign") }));
		console.log(`${app}\n${checkSignature(app, installed)}`);
	} else if (command === "install") {
		// Beside the final place, so the last step is a rename; not called .app, so nothing takes it for one.
		mkdirSync(dirname(at.previous), { recursive: true });
		const folder = mkdtempSync(join(dirname(at.previous), "build-"));
		try {
			const app = await build(folder, pickIdentity(identities(), { installed, name: option("--sign") }));
			const req = checkSignature(app, installed);
			swap(app, at);
			console.log(`installed ${at.app}\n${req}`);
			await changed();
		} finally { rmSync(folder, { recursive: true, force: true }); }
	} else if (command === "back") {
		if (!existsSync(at.previous)) throw new Error("there is no build before this one");
		checkSignature(at.previous, installed);
		const next = `${at.previous}.next`;
		renameSync(at.previous, next);
		try { swap(next, at); } catch (e) { renameSync(next, at.previous); throw e; }
		console.log(`the build before is back at ${at.app}`);
		await changed();
	} else if (command === "status") {
		if (!existsSync(at.app)) { console.log(`not installed at ${at.app}`); return 1; }
		const same = readFileSync(join(at.app, "Contents/Resources/source"), "utf8").trim() === sourceHash();
		console.log(`${at.app}\n${checkSignature(at.app)}\n${same ? "up to date" : "built from other source: node apps/pix/app.mjs install"}`);
	} else { console.log("usage: app.mjs build <folder> | install [--sign <certificate>] | back | status"); return 2; }
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(`[pix.app] ${e.message}${e.stderr ? `\n${e.stderr}` : ""}`); process.exitCode = 1; }
}
