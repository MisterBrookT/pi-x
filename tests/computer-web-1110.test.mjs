// @area tools @speed fast
// brook 11-10: "Make the computer and web tool fixes" (audit ~/Desktop/pix-computer-web-audit.md, approved "okay").
// 1. delete the never-called recipe layer, keep WeChat find in wechat.ts
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("recipe layer is gone: no recipes dir, no cua.recipe, no doc line; WeChat find lives in wechat.ts", async () => {
	assert.ok(!existsSync("plugins/computer/recipes"), "plugins/computer/recipes removed");
	const { createCuaRuntime } = await import("../plugins/computer/computer-script.ts");
	const { cua } = createCuaRuntime({ operations: {}, confirm: async () => false });
	assert.equal(typeof cua.recipe, "undefined");
	for (const f of ["plugins/computer/index.ts", "plugins/computer/computer-script.ts", "plugins/computer/wechat.ts"]) assert.doesNotMatch(readFileSync(f, "utf8"), /recipe/i, f);
	const w = await import("../plugins/computer/wechat.ts");
	assert.equal(typeof w.findChat, "function");
	assert.equal(typeof w.Refused, "function");
});

// 2. stale-window recovery: re-find the window once by app (or url), retry, else a clear error
const fakeBackend = ({ staleTimes = 1 } = {}) => {
	const calls = [];
	let n = 0, stale = staleTimes, rootN = 0;
	const st = (text) => ({ content: [{ type: "text", text }], details: { stateId: `S${++n}` } });
	const STALE = "Root is not owned by a running app";
	const hook = {};
	const ops = {
		find: async (p) => { calls.push(["find", p]); rootN++; return { content: [{ type: "text", text: `@r${rootN} window "Notes" main` }] }; },
		observe: async (p) => { calls.push(["observe", p]); if (p.root === "@r1" && stale-- > 0) throw new Error(STALE); return st(`@e1 window "Notes"\n@e2 button "OK"`); },
		act: async (p) => { if (hook.act) return hook.act(p); calls.push(["act", p]); if (p.stateId === "S1" && stale-- > 0) throw new Error(`Root ref '@r1' is stale. Call find_roots again and choose a current window.`); return st(`@e1 window "Notes"\n@e2 button "OK"\n@e3 text "done"`); },
		evaluateBrowser: async (p) => { if (hook.eval) return hook.eval(p); calls.push(["eval", p]); if (stale-- > 0) throw new Error("Browser root 'b1' is no longer available. Call find_roots and observe_ui again."); return { content: [{ type: "text", text: "Evaluation value: \"t\"" }], details: { stateId: `S${++n}` } }; },
		launchBrowser: async (p) => { calls.push(["launch", p]); return st(`@e1 webarea "Page"`); },
	};
	for (const k of ["search", "expand", "inspect", "readText", "waitFor", "navigateBrowser"]) ops[k] = async (p) => { calls.push([k, p]); return st("@e1 x"); };
	return { ops, calls, hook };
};

test("look({ app }) re-finds the window once when its root went stale", async () => {
	const { createCuaRuntime } = await import("../plugins/computer/computer-script.ts");
	const { ops, calls } = fakeBackend();
	const { cua } = createCuaRuntime({ operations: ops });
	const s = await cua.look({ app: "Notes" });
	assert.match(s.text, /button "OK"/);
	assert.equal(calls.filter(([k]) => k === "find").length, 2);
});

test("act on a stale window re-finds it by app and retries once", async () => {
	const { createCuaRuntime } = await import("../plugins/computer/computer-script.ts");
	const { ops, calls, hook } = fakeBackend({ staleTimes: 0 });
	const { cua } = createCuaRuntime({ operations: ops });
	const s = await cua.look({ app: "Notes" });
	hook.act = async (p) => { calls.push(["act", p]); if (p.stateId === "S1") throw new Error("Root is not owned by a running app"); return { content: [{ type: "text", text: `@e1 window "Notes"\n@e2 button "OK"\n@e3 text "done"` }], details: { stateId: "S9" } }; };
	const next = await s.act({ action: "click", ref: "@e2" }, { text: "done" });
	assert.match(next.text, /done/);
	const acts = calls.filter(([k]) => k === "act");
	assert.equal(acts[0][1].stateId, "S1");
	assert.notEqual(acts[1][1].stateId, "S1", "retried against the fresh state");
});

test("still stale after one re-find: a clear error in cua terms", async () => {
	const { createCuaRuntime } = await import("../plugins/computer/computer-script.ts");
	const { ops, hook } = fakeBackend({ staleTimes: 0 });
	const { cua } = createCuaRuntime({ operations: ops });
	const s = await cua.look({ app: "Notes" });
	hook.act = async () => { throw new Error("Root is not owned by a running app"); };
	await assert.rejects(s.act({ action: "click", ref: "@e2" }, { text: "x" }), (e) => /Notes/.test(e.message) && /cua\.look/.test(e.message) && !/find_roots|observe_ui/.test(e.message));
});

test("browser eval on a stale page re-finds the window by url and retries", async () => {
	const { createCuaRuntime } = await import("../plugins/computer/computer-script.ts");
	const { ops, calls, hook } = fakeBackend({ staleTimes: 0 });
	const { cua } = createCuaRuntime({ operations: ops });
	const page = await cua.look({ url: "https://example.com/" });
	let fail = 1;
	hook.eval = async (p) => { calls.push(["eval", p]); if (fail-- > 0) throw new Error("Browser root 'b1' is no longer available. Call find_roots and observe_ui again."); return { content: [{ type: "text", text: "Evaluation value: \"t\"" }], details: { stateId: "S50" } }; };
	assert.equal(await page.eval("document.title"), "t");
	assert.deepEqual(calls.find(([k, p]) => k === "find" && p.text)?.[1], { text: "https://example.com/" });
	assert.equal(calls.filter(([k]) => k === "launch").length, 1, "no second browser");
});
