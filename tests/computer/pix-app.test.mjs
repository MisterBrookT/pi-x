// @area tools @speed commit
// The way to pix.app: which app does the work, how it is asked, what setup says. No Mac and no real app needed.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PixApp } from "../../apps/pix/client.ts";
import { main } from "../../apps/pix/setup.ts";
import { pickIdentity, sourceHash, swap } from "../../apps/pix/app.mjs";
import { mainWindow, pixDesk } from "../../plugins/computer/computer-screen.ts";
import { macosHelper, HELPER_APP_PATH } from "../../plugins/computer/macos-helper.ts";
import { choosePix } from "../../plugins/computer/pix-app.ts";

const ALL = { accessibility: true, screen: true, files: true };

/** An app folder and a stand-in for the program: a server that answers like it, started by `launch`. */
function fakeApp(t, answer) {
	const dir = mkdtempSync(join(tmpdir(), "p-")), path = join(dir, "pix.app"), seen = [];
	mkdirSync(join(path, "Contents/MacOS"), { recursive: true });
	writeFileSync(join(path, "Contents/MacOS/pix"), "");
	let starts = 0;
	const launch = async () => {
		starts += 1;
		const server = createServer((socket) => socket.on("data", (d) => { const request = JSON.parse(d); seen.push(request); socket.end(`${JSON.stringify(answer(request))}\n`); }));
		await new Promise((r) => server.listen(join(dir, "app.sock"), r));
		t.after(() => server.close());
	};
	return { app: new PixApp({ path, folder: dir, launch }), seen, starts: () => starts };
}

test("the app is started once, by the first question; its errors come back as errors", async (t) => {
	const f = fakeApp(t, (r) => r.cmd === "permissions" ? { ok: true, result: ALL } : { ok: true, result: { code: 1, stdout: "", stderr: "no window\n" } });
	assert.deepEqual(await f.app.permissions(), ALL);
	await assert.rejects(f.app.tool("desk", ["windows", "1"]), /desk failed: no window/);
	assert.equal(f.starts(), 1);
	assert.deepEqual(f.seen.at(-1), { cmd: "tool", name: "desk", args: ["windows", "1"] });
});

test("computer use takes pix.app only with both of its permissions; else it says what is missing and how to grant it", async (t) => {
	const cases = [[ALL, undefined], [{ ...ALL, files: false }, undefined], [{ ...ALL, screen: false }, /missing Screen Recording\. .*setup/], [{ ...ALL, accessibility: false, screen: false }, /Accessibility and Screen Recording/]];
	for (const [have, why] of cases) {
		const { app } = fakeApp(t, () => ({ ok: true, result: have })), choice = await choosePix(app);
		if (why) { assert.equal(choice.app, undefined); assert.match(choice.why, why); } else assert.equal(choice.app, app);
	}
	assert.match((await choosePix(new PixApp({ path: "/nowhere/pix.app" }))).why, /not installed/);
	const { app: broken } = fakeApp(t, () => ({ ok: false, error: { message: "boom" } }));
	assert.match((await choosePix(broken)).why, /does not answer: .*boom/);
});

test("the backend's client asks pix.app's backend, and goes back to the older app's", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "p-")), socket = join(dir, "b.sock");
	const server = createServer((s) => s.on("data", (d) => s.write(`${JSON.stringify({ id: JSON.parse(d).id, ok: true, result: { from: "pix" } })}\n`)));
	await new Promise((r) => server.listen(socket, r));
	t.after(() => server.close());
	t.after(() => macosHelper.use(undefined));
	const { app } = fakeApp(t, () => ({ ok: true, result: { socket, program: "/x/bridge" } }));
	await macosHelper.use(app);
	assert.equal(macosHelper.appPath, app.path);
	assert.deepEqual(await macosHelper.command("listApps"), { from: "pix" });
	await macosHelper.use(undefined);
	assert.equal(macosHelper.appPath, HELPER_APP_PATH);
});

test("screen mode through pix.app: windows as the flat list, keys to the app in front, only the app's helpers", async () => {
	const calls = [], answers = { "windows 42": "523,809,84,77\n259,131,1164,866\n", "windows 7": "", "pid WeChat": "42\n", front: "Notes, 9\n" };
	const desk = pixDesk({ tool: async (name, args) => { calls.push([name, ...args]); return name === "desk" ? answers[args.join(" ")] ?? "" : ""; } });
	assert.deepEqual(mainWindow(await desk.windows("WeChat")), [259, 131, 1164, 866]);
	await assert.rejects(desk.windows("Empty", 7), /Empty has no window/);
	await desk.chord(["cmd", "f"]);
	assert.deepEqual(calls.at(-1), ["keys", "9", "code", "3", "cmd"]);
	assert.equal(desk.region, undefined);
});

/** setup.ts in a made-up world: each opened page grants its permission, or nothing does. */
function world(have, { attended = true, grants = true } = {}) {
	const did = [], said = [], state = { ...have };
	return { did, said, w: {
		app: { path: "/A/pix.app", installed: true, setupCommand: "node setup.ts setup", permissions: async () => ({ ...state }), quit: async () => {}, read: async (paths) => paths.map((path, i) => i ? { path, ok: false, why: "not there" } : { path, ok: true, openedFile: true }),
			ask: async (p) => { did.push(`ask ${p}`); if (grants) state[p] = true; } },
		say: (l) => said.push(l), openPage: (url) => did.push(url.split("?")[1]), attended, sleep: async () => {},
	} };
}

test("setup opens only the pages of what is missing, one after the other", async () => {
	const { w, did } = world({ accessibility: false, screen: true, files: false });
	assert.equal(await main(["setup"], w), 0);
	assert.deepEqual(did, ["ask accessibility", "Privacy_Accessibility", "ask files", "Privacy_AllFiles"]);
});

test("setup waits on a page until it is granted, and gives up in the end", async () => {
	const { w, did, said } = world({ accessibility: false, screen: false, files: false }, { grants: false });
	assert.equal(await main(["setup"], w), 1);
	assert.deepEqual(did, ["ask accessibility", "Privacy_Accessibility"], "the next page waits for this one");
	assert.match(said.at(-1), /Still missing: Accessibility/);
});

test("status and an unattended setup open nothing", async () => {
	for (const [argv, o, code] of [[[], {}, 1], [["setup"], { attended: false }, 2]]) {
		const { w, did, said } = world({ accessibility: false, screen: true, files: true }, o);
		assert.equal(await main(argv, w), code);
		assert.deepEqual(did, []);
		assert.match(said.join("\n"), /MISSING {2}Accessibility/);
	}
});

test("files says for each path if it can be read", async () => {
	const { w, said } = world(ALL);
	assert.equal(await main(["files", "/a", "/b"], w), 1);
	assert.deepEqual(said, ["yes /a", "NO  /b: not there"]);
});

test("an update is signed with the installed app's certificate, or refused", () => {
	const a = { sha1: "a".repeat(40), name: "One" }, b = { sha1: "b".repeat(40), name: "Two" };
	const installed = `identifier "dev.brook.pix" and certificate leaf = H"${b.sha1}"`;
	assert.equal(pickIdentity([a, b], { installed, name: "One" }), b.sha1);
	assert.throws(() => pickIdentity([a], { installed }), /not in the keychain/);
	assert.equal(pickIdentity([a]), a.sha1);
	assert.equal(pickIdentity([a, b], { name: "Two" }), b.sha1);
	assert.throws(() => pickIdentity([a, b]), /--sign <name>.*One, Two/);
	assert.throws(() => pickIdentity([]), /none/);
});

test("a swap keeps the build before, and a failed one leaves the app in place", () => {
	const dir = mkdtempSync(join(tmpdir(), "p-")), at = { app: join(dir, "a/pix.app"), previous: join(dir, "s/previous") };
	const make = (n) => { const d = join(dir, n); mkdirSync(d); writeFileSync(join(d, "n"), n); return d; }, read = (d) => readFileSync(join(d, "n"), "utf8");
	swap(make("one"), at); swap(make("two"), at);
	assert.deepEqual([read(at.app), read(at.previous)], ["two", "one"]);
	assert.throws(() => swap(join(dir, "missing"), at));
	assert.deepEqual([read(at.app), read(at.previous)], ["two", "one"]);
	assert.match(sourceHash(), /^[0-9a-f]{64}$/);
});
