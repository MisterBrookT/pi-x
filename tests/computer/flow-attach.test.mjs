// @area tools @speed fast
// brook 2026-11-11: "Why does it seem that our computer use is not stable... not very robust. I hope it can do it
// automatically, so this is a good case for testing it." (log in to gitlab.acme.dev behind Cloudflare Access with his
// real, already signed-in Chrome).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createCuaRuntime, parseRoots, pickRoot } = await jiti.import("../../plugins/computer/computer-script.ts");

// Two processes named "Google Chrome": brook's (pid 19112) and one the tool launched with a throwaway profile (82641).
const ROOTS = [
	"Found 2 matching roots; returned 2.",
	"- @r2 window Google Chrome pid 82641 — Sign in - Google Chrome (z 11, windowId 44944, frame 380,1135 1200x822, pairing high/60, main, onscreen)",
	"- @r1 window Google Chrome pid 19112 — Sign in - Google Chrome - 布 (z 53, windowId 41373, frame 0,30 1920x1050, pairing high/60, main, onscreen)",
].join("\n");
const ARGS = { 82641: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=50279 --user-data-dir=/var/folders/x/T/pi-chrome-cdp-50279", 19112: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --no-startup-window" };

const fake = () => {
	const calls = [];
	let n = 0;
	const ops = {
		find: async (p) => { calls.push(["find", p]); return { content: [{ type: "text", text: ROOTS }] }; },
		observe: async (p) => { calls.push(["observe", p]); return { content: [{ type: "text", text: `@e1 AXWindow "${p.root}"` }], details: { capture: { stateId: `S${++n}` } } }; },
	};
	for (const k of ["search", "expand", "inspect", "act", "readText", "waitFor", "launchBrowser", "navigateBrowser", "evaluateBrowser"]) ops[k] = async (p) => { calls.push([k, p]); return { content: [{ type: "text", text: "@e1 x" }], details: { stateId: `S${++n}` } }; };
	return { ops, calls };
};

test("parseRoots reads pid, windowId, main and z from a roots listing", () => {
	const roots = parseRoots(ROOTS);
	assert.deepEqual(roots.map((r) => [r.ref, r.pid, r.windowId, r.main, r.z]), [["@r2", 82641, 44944, true, 11], ["@r1", 19112, 41373, true, 53]]);
});

test("fix 1: look({ app }) with two same-named processes picks brook's Chrome, not the tool-launched one", async () => {
	const { ops, calls } = fake();
	const { cua } = createCuaRuntime({ operations: ops, processArgs: async (pid) => ARGS[pid] ?? "" });
	await cua.look({ app: "Google Chrome" });
	assert.deepEqual(calls.find(([k]) => k === "observe")[1].root, "@r1");
});

test("fix 1: look({ pid }) and look({ windowId }) pick by id, never by name", async () => {
	for (const [target, want] of [[{ pid: 82641 }, "@r2"], [{ windowId: 41373 }, "@r1"], [{ app: "Google Chrome", pid: 19112 }, "@r1"]]) {
		const { ops, calls } = fake();
		const { cua } = createCuaRuntime({ operations: ops, processArgs: async () => "" });
		await cua.look(target);
		assert.equal(calls.find(([k]) => k === "observe")[1].root, want, JSON.stringify(target));
	}
	const { ops } = fake();
	const { cua } = createCuaRuntime({ operations: ops });
	await assert.rejects(cua.look({ windowId: 1 }), /windowId 1/);
});

test("fix 1: pickRoot with no process info still prefers a window whose pid is unique to one id rule (first main)", () => {
	assert.equal(pickRoot(parseRoots(ROOTS), { preferPid: 19112 }), "@r1");
	assert.equal(pickRoot(parseRoots(ROOTS), { windowId: 44944 }), "@r2");
});

test("fix 1: a stale window is re-found by its pid and windowId, not its name", async () => {
	const { ops, calls } = fake();
	let stale = 1;
	ops.act = async (p) => { calls.push(["act", p]); if (stale-- > 0) throw new Error("Root is not owned by a running app"); return { content: [{ type: "text", text: `@e1 AXWindow "@r1"` }], details: { capture: { stateId: "S9" } } }; };
	const { cua } = createCuaRuntime({ operations: ops, processArgs: async (pid) => ARGS[pid] ?? "" });
	const s = await cua.look({ app: "Google Chrome" });
	await s.act({ action: "keypress", keys: ["cmd", "l"] });
	const refinds = calls.filter(([k]) => k === "find");
	assert.deepEqual(refinds.at(-1)[1], { pid: 19112 });
	assert.equal(calls.filter(([k]) => k === "observe").at(-1)[1].root, "@r1");
});

test("fix 2: screen mode fails loudly when OCR returns zero lines", async () => {
	const { ops } = fake();
	const screen = { activate: async () => {}, capture: async (app) => ({ app, window: { x: 0, y: 0, w: 800, h: 600 }, lines: [], image: "/tmp/x.png" }), click: async () => {}, keys: async () => {}, paste: async () => {} };
	const { cua } = createCuaRuntime({ operations: ops, screen, processArgs: async () => "" });
	await assert.rejects(cua.look({ app: "Google Chrome", mode: "screen" }), /OCR read 0 lines.*\/tmp\/x\.png/s);
});

test("fix 2: screen mode targets the chosen pid when two processes share the app name", async () => {
	const { ops } = fake();
	const seen = [];
	const screen = { pidAware: true, activate: async (app, pid) => seen.push(["activate", pid]), capture: async (app, pid) => { seen.push(["capture", pid]); return { app, window: { x: 0, y: 0, w: 800, h: 600 }, lines: [{ text: "Sign in", x: 1, y: 1, w: 10, h: 10 }] }; }, click: async () => {}, keys: async () => {}, paste: async () => {} };
	const { cua } = createCuaRuntime({ operations: ops, screen, processArgs: async (pid) => ARGS[pid] ?? "" });
	await cua.look({ app: "Google Chrome", mode: "screen" });
	assert.deepEqual(seen, [["activate", 19112], ["capture", 19112]]);
});

test("fix 3+docs: the API doc names state methods (s.eval / s.navigate), never an undefined `page`", () => {
	const index = readFileSync(new URL("../../plugins/computer/index.ts", import.meta.url), "utf8");
	const api = /const API_DOC = `([\s\S]*?)`\.trim/.exec(index)[1];
	assert.doesNotMatch(api, /\bpage\./);
	assert.match(api, /s\.eval\(/);
	assert.match(api, /\{ pid \}/);
	const script = readFileSync(new URL("../../plugins/computer/computer-script.ts", import.meta.url), "utf8");
	assert.doesNotMatch(script, /"page\.(eval|navigate)/);
});

// Backend patch: the fixes inside @injaneity/pi-computer-use live in patches/, applied by a script with tests.
const PATCH = new URL("../../patches/pi-computer-use+0.5.1.patch", import.meta.url);
test("fix 3: the backend patch exists and covers search after wait, launch load-wait, and expand on browser states", () => {
	const patch = readFileSync(PATCH, "utf8");
	assert.match(patch, /waitForPageLoad/);
	assert.match(patch, /!isBrowserContextId\(state\.contextId\) && state\.currentTarget && shouldEscalateSearchOCR/);
	assert.match(patch, /\(target\.truncated \|\| regionChanged\) && !isBrowserContextId/);
});

test("patch script: applies to a pristine tree, is idempotent, and is a no-op when the backend is absent", async (t) => {
	const { applyComputerUsePatch, backendDir, touchedFiles } = await import("../../scripts/apply-pi-computer-use-patch.mjs");
	assert.equal(applyComputerUsePatch({ dir: join(tmpdir(), "no-such-pi-computer-use") }), "absent");
	const installed = backendDir();
	if (!existsSync(join(installed, "package.json"))) return t.skip("backend not installed");
	// A copy of the installed files, un-patched: apply -> applied, again -> already-applied.
	const dir = mkdtempSync(join(tmpdir(), "pix-cu-"));
	writeFileSync(join(dir, "package.json"), readFileSync(join(installed, "package.json")));
	for (const f of touchedFiles(PATCH.pathname)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), readFileSync(join(installed, f))); }
	const { execFileSync } = await import("node:child_process");
	const git = (args) => execFileSync("git", ["apply", ...args, PATCH.pathname], { cwd: dir, stdio: "pipe", env: { ...process.env, GIT_DIR: "/nonexistent" } });
	try { git(["--reverse", "--check"]); git(["--reverse"]); } catch {}
	assert.equal(applyComputerUsePatch({ dir, check: true }), "not-applied");
	assert.equal(applyComputerUsePatch({ dir, patchFile: PATCH.pathname }), "applied");
	assert.equal(applyComputerUsePatch({ dir, patchFile: PATCH.pathname }), "already-applied");
});

test("the installed backend carries the patch (skip when not installed here)", async (t) => {
	const { applyComputerUsePatch, backendDir } = await import("../../scripts/apply-pi-computer-use-patch.mjs");
	const dir = backendDir();
	if (!existsSync(join(dir, "package.json"))) return t.skip("backend not installed");
	assert.equal(applyComputerUsePatch({ dir, check: true }), "already-applied");
});

test("fix 3 (backend): waitForPageLoad waits past about:blank and loading, then returns", async (t) => {
	const { backendDir } = await import("../../scripts/apply-pi-computer-use-patch.mjs");
	if (!existsSync(join(backendDir(), "package.json"))) return t.skip("backend not installed");
	let b;
	try { b = await jiti.import(join(backendDir(), "src/bridge.ts")); }
	catch (e) { if (e?.code === "MODULE_NOT_FOUND") return t.skip("backend needs the Pi runtime to load"); throw e; }
	const seq = ["blank", "loading", "interactive", "complete"];
	let i = 0;
	assert.equal(await b.waitForPageLoad("cdp:x", undefined, 5000, async () => ({ value: seq[Math.min(i++, 3)] })), true);
	assert.equal(i, 4);
	assert.equal(await b.waitForPageLoad("cdp:x", undefined, 300, async () => ({ value: "loading" })), false, "bounded");
});
