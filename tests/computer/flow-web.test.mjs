// @area tools @speed fast
// brook 11-10: "Make the computer and web tool fixes" (audit ~/Desktop/pix-computer-web-audit.md, approved "okay").
// 1. delete the never-called recipe layer, keep WeChat find in wechat.ts
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("recipe layer is gone: no recipes dir, no cua.recipe, no doc line; WeChat find lives in wechat.ts", async () => {
	assert.ok(!existsSync("plugins/computer/recipes"), "plugins/computer/recipes removed");
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
	const { cua } = createCuaRuntime({ operations: {}, confirm: async () => false });
	assert.equal(typeof cua.recipe, "undefined");
	for (const f of ["plugins/computer/index.ts", "plugins/computer/computer-script.ts", "plugins/computer/wechat.ts"]) assert.doesNotMatch(readFileSync(f, "utf8"), /recipe/i, f);
	const w = await import("../../plugins/computer/wechat.ts");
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
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
	const { ops, calls } = fakeBackend();
	const { cua } = createCuaRuntime({ operations: ops });
	const s = await cua.look({ app: "Notes" });
	assert.match(s.text, /button "OK"/);
	assert.equal(calls.filter(([k]) => k === "find").length, 2);
});

test("act on a stale window re-finds it by app and retries once", async () => {
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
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
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
	const { ops, hook } = fakeBackend({ staleTimes: 0 });
	const { cua } = createCuaRuntime({ operations: ops });
	const s = await cua.look({ app: "Notes" });
	hook.act = async () => { throw new Error("Root is not owned by a running app"); };
	await assert.rejects(s.act({ action: "click", ref: "@e2" }, { text: "x" }), (e) => /Notes/.test(e.message) && /cua\.look/.test(e.message) && !/find_roots|observe_ui/.test(e.message));
});

test("browser eval on a stale page re-finds the window by url and retries", async () => {
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
	const { ops, calls, hook } = fakeBackend({ staleTimes: 0 });
	const { cua } = createCuaRuntime({ operations: ops });
	const page = await cua.look({ url: "https://example.com/" });
	let fail = 1;
	hook.eval = async (p) => { calls.push(["eval", p]); if (fail-- > 0) throw new Error("Browser root 'b1' is no longer available. Call find_roots and observe_ui again."); return { content: [{ type: "text", text: "Evaluation value: \"t\"" }], details: { stateId: "S50" } }; };
	assert.equal(await page.eval("document.title"), "t");
	assert.deepEqual(calls.find(([k, p]) => k === "find" && p.text)?.[1], { text: "https://example.com/" });
	assert.equal(calls.filter(([k]) => k === "launch").length, 1, "no second browser");
});

// 3. one name set: doc names only look/act/eval/navigate; old names are hidden shims; mixing works; errors name cua calls
test("tool text documents only look/act/eval/navigate", () => {
	const src = readFileSync("plugins/computer/index.ts", "utf8");
	const doc = /const API_DOC = `([\s\S]*?)`\.trim\(\)/.exec(src)[1];
	for (const old of ["roots", "observe", "launchBrowser", "cua.state", "Old names"]) assert.doesNotMatch(doc, new RegExp(`\\b${old.replace(".", "\\.")}\\b`), old);
	for (const method of ["search", "expand", "inspect", "read", "waitFor", "state"]) assert.doesNotMatch(doc, new RegExp(`\\.${method}\\(`), method);
	for (const name of ["cua.look", ".act(", ".eval(", ".navigate("]) assert.ok(doc.includes(name), name);
});

test("old and new calls mix: an old-style state accepts look/act, and old shims still run", async () => {
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
	const { ops } = fakeBackend({ staleTimes: 0 });
	const { cua } = createCuaRuntime({ operations: ops });
	const roots = await cua.roots({ app: "Notes" });
	const old = await cua.observe({ root: /@r\d+/.exec(roots)[0] });
	assert.equal(typeof (await old.look()), "string");
	assert.equal(typeof (await old.look({ query: "OK" })), "string");
	const next = await old.act({ action: "click", ref: "@e2" }, { text: "done" });
	assert.equal(typeof next.look, "function");
	const again = await cua.state(next.id);
	assert.equal(typeof (await again.look({ ref: "@e1" })), "string");
	assert.equal(typeof (await (await cua.look({ state: next.id })).search({ text: "x" })), "string");
	assert.ok(!Object.keys(cua).some((k) => ["roots", "observe", "state", "launchBrowser"].includes(k)), "shims are hidden");
});

test("backend errors and hints name cua calls, never observe_ui/find_roots", async () => {
	const { createCuaRuntime } = await import("../../plugins/computer/computer-script.ts");
	const { ops } = fakeBackend({ staleTimes: 0 });
	ops.search = async () => { throw new Error("No current controlled window. Call observe_ui first to choose a target window."); };
	ops.observe = async () => { throw new Error("Root query 'x' did not match any current root. Call find_roots to inspect roots."); };
	ops.find = async () => ({ content: [{ type: "text", text: 'Found 1 matching root; returned 1. Use @r refs with observe_ui({ root: "@rN" }).\n@r1 window "A"' }] });
	const { cua } = createCuaRuntime({ operations: ops });
	const check = (m) => { assert.doesNotMatch(m, /observe_ui|find_roots|search_ui|expand_ui|inspect_ui|read_text|wait_for|navigate_browser|evaluate_browser|launch_browser/, m); assert.match(m, /cua\.look|look\(/, m); return true; };
	await assert.rejects(cua.observe({ root: "x" }), (e) => check(e.message));
	await assert.rejects(cua.state("S1"), (e) => check(e.message));
	check(await cua.roots({}));
});

// 4. web: get_search_content has ~5 fields, old calls still validate; one settings module; one render helper
test("get_search_content has 5 fields and old-style calls are mapped onto them", async () => {
	const { getSearchContentTool } = await import("../../plugins/web/tools.ts");
	const { clearRecords, store } = await import("../../plugins/web/storage.ts");
	const { validateToolArguments } = await import("@earendil-works/pi-ai");
	const tool = getSearchContentTool(() => ({}));
	assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ["find", "item", "limit", "offset", "responseId"]);
	clearRecords();
	const responseId = store({ type: "search", queries: [
		{ query: "q0", answer: "Zero.", sources: [] },
		{ query: "q1", answer: "One has a needle.", sources: [] },
	] });
	const call = async (args) => {
		const prepared = tool.prepareArguments(args);
		const valid = validateToolArguments(tool, { type: "toolCall", id: "c", name: tool.name, arguments: prepared });
		const r = await tool.execute("c", valid, new AbortController().signal, undefined, {});
		return r.content.map((c) => c.text).join("");
	};
	assert.match(await call({ responseId, query: "q1" }), /One/);
	assert.match(await call({ responseId, queryIndex: 1 }), /One/);
	assert.match(await call({ responseId, item: 1 }), /One/);
	assert.match(await call({ responseId, item: "q1" }), /One/);
	assert.match(await call({ responseId, queryIndex: 1, findText: "needle", findMode: "exact" }), /needle/);
	assert.match(await call({ responseId, item: "q1", find: ["needle"] }), /needle/);
	const fid = store({ type: "fetch", urls: [{ url: "https://a.test", content: "A body" }, { url: "https://b.test", content: "B body" }] });
	assert.match(await call({ responseId: fid, url: "https://b.test" }), /B body/);
	assert.match(await call({ responseId: fid, urlIndex: 1 }), /B body/);
});

test("web settings live in config.ts; one renderCall helper", async () => {
	assert.ok(!existsSync("plugins/web/web-settings.ts"));
	const cfg = await import("../../plugins/web/config.ts");
	for (const k of ["readWebConfig", "updateWebSettings", "setAllowRanges", "setMaxInlineChars", "configureWeb"]) assert.equal(typeof cfg[k], "function", k);
	const src = readFileSync("plugins/web/tools.ts", "utf8");
	assert.equal(src.match(/new Text\(/g)?.length, 1, "one shared render line");
});

// 5. Codex-style tool texts: general, short, each rule once; old web args (query, url) still validate
const allText = (t) => [t.description, t.promptSnippet, ...(t.promptGuidelines ?? []), JSON.stringify(t.parameters)].join("\n");
const registered = async () => {
	const tools = [];
	const host = { registerTool: (t) => tools.push(t), on() {}, events: { on: () => () => {}, emit() {} } };
	(await import("../../plugins/web/tools.ts")).registerWebTools(host, () => ({}));
	(await import("../../plugins/computer/index.ts")).default(host, { backend: {} });
	return Object.fromEntries(tools.map((t) => [t.name, t]));
};

test("tool texts are short, general, and say each rule once", async () => {
	const tools = await registered();
	const budget = { web_search: 320, fetch_content: 230, get_search_content: 330, computer: 1700 };
	for (const [name, max] of Object.entries(budget)) {
		const text = allText(tools[name]);
		assert.doesNotMatch(text, /brook/i, name);
		let fields = 0;
		const walk = (o) => { if (!o || typeof o !== "object") return; if (typeof o.description === "string") fields += o.description.length; Object.values(o).forEach(walk); };
		walk(tools[name].parameters.properties);
		const n = tools[name].description.length + (tools[name].promptSnippet ?? "").length + (tools[name].promptGuidelines ?? []).join("").length + fields;
		assert.ok(n <= max, `${name}: ${n} > ${max}`);
	}
	assert.equal((allText(tools.web_search).match(/angle/gi) ?? []).length, 1, "the varied-queries rule once");
	assert.equal((allText(tools.computer).match(/CLI/g) ?? []).length, 1, "the prefer-a-CLI rule once");
	assert.deepEqual(Object.keys(tools.web_search.parameters.properties).sort(), ["domainFilter", "numResults", "queries", "recencyFilter"]);
	assert.deepEqual(Object.keys(tools.fetch_content.parameters.properties).sort(), ["mode", "urls"]);
});

test("old web_search/fetch_content calls (query, url, string) still validate", async () => {
	const tools = await registered();
	const { validateToolArguments } = await import("@earendil-works/pi-ai");
	const v = (t, args) => validateToolArguments(t, { type: "toolCall", id: "c", name: t.name, arguments: t.prepareArguments(args) });
	assert.deepEqual(v(tools.web_search, { query: "a", queries: ["b"] }).queries, ["a", "b"]);
	assert.deepEqual(v(tools.web_search, { queries: "a" }).queries, ["a"]);
	assert.deepEqual(v(tools.fetch_content, { url: "https://a.test", mode: "raw" }).urls, ["https://a.test"]);
	assert.deepEqual(v(tools.fetch_content, { urls: "https://a.test" }).urls, ["https://a.test"]);
});
