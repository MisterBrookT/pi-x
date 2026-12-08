// @area tools @speed pr
import assert from "node:assert/strict";
import test from "node:test";
import { BudgetExceededError, ConfirmationRequiredError, DEFAULT_BUDGET, ScriptHaltedError, labelForRef } from "../../plugins/computer/computer-api.ts";
import { createCuaRuntime } from "../../plugins/computer/computer-script.ts";
import { extractEvaluationValue, renderOutcome } from "../../plugins/computer/computer-outcome.ts";
import { isIrreversible, stateIdOf, summarizeActions } from "../../plugins/computer/computer-terms.ts";
import { ScriptCompileError, compileScript, runScript } from "../../plugins/computer/computer-runner.ts";

/** Fake backend: records calls, returns outlines with incrementing state ids. */
const createFakeOperations = (overrides = {}) => {
	const calls = [];
	let counter = 0;
	const state = (text) => {
		counter += 1;
		return { content: [{ type: "text", text }], details: { stateId: `S${counter}` } };
	};
	const record = (name) => (params) => {
		calls.push({ name, params });
		return Promise.resolve(state(`@e1 window "App"\n@e9 button "Send"`));
	};
	const operations = {
		find: record("find"),
		observe: record("observe"),
		search: record("search"),
		expand: record("expand"),
		inspect: record("inspect"),
		act: record("act"),
		readText: record("readText"),
		waitFor: record("waitFor"),
		launchBrowser: record("launchBrowser"),
		navigateBrowser: record("navigateBrowser"),
		evaluateBrowser: (params) => {
			calls.push({ name: "evaluateBrowser", params });
			return Promise.resolve({
				content: [{ type: "text", text: `@e1 page\nEvaluation value: ${JSON.stringify(["a", "b"])}` }],
				details: { stateId: "S99" },
			});
		},
		...overrides,
	};
	return { operations, calls };
};

/**
 * `options.operations` overrides individual backend methods; everything else is
 * passed to the runtime. Spreading options last would put the raw override
 * object back on the `operations` key and drop the fake, so it is removed here.
 */
const runtimeFor = ({ operations: overrides, ...rest } = {}) => {
	const { operations, calls } = createFakeOperations(overrides);
	return { runtime: createCuaRuntime({ ...rest, operations }), calls };
};

test("observe returns a state carrying the backend stateId and outline", async () => {
	const { runtime } = runtimeFor();
	const state = await runtime.cua.observe({ root: "@r1" });
	assert.equal(state.id, "S1");
	assert.match(state.text, /button "Send"/);
});

test("returned states clone safely, directly and inside result containers", async () => {
	const { runtime } = runtimeFor();
	const outcome = await runScript(`
		const observed = await cua.observe();
		await observed.search({ text: "App" });
		const acted = await observed.act({ action: "setText", ref: "@e1", text: "hi" });
		const page = await cua.launchBrowser("https://example.com");
		const navigated = await page.navigate("https://example.org");
		const rebound = await cua.state(observed.id);
		return { observed, states: [acted, page, navigated, rebound] };
	`, runtime);
	assert.equal(outcome.error, undefined);
	const states = [outcome.value.observed, ...outcome.value.states];
	for (const state of states) {
		assert.equal(typeof state.search, "function", "methods remain usable in scripts");
		assert.deepEqual(structuredClone(state), { id: state.id, text: state.text });
	}
	assert.deepEqual(structuredClone(outcome.value), {
		observed: { id: states[0].id, text: states[0].text },
		states: states.slice(1).map(({ id, text }) => ({ id, text })),
	});
	assert.doesNotThrow(() => structuredClone(outcome));
});

test("act threads the successor stateId so the script never re-observes", async () => {
	const { runtime, calls } = runtimeFor();
	const first = await runtime.cua.observe();
	const second = await first.act({ action: "setText", ref: "@e1", text: "hi" });
	assert.equal(first.id, "S1");
	assert.equal(second.id, "S2");
	const actCall = calls.find((c) => c.name === "act");
	assert.equal(actCall.params.stateId, "S1", "acts against the state it was derived from");
});

test("queries are answered against the owning state id", async () => {
	const { runtime, calls } = runtimeFor();
	const state = await runtime.cua.observe();
	await state.search({ text: "Send" });
	await state.inspect("@e9");
	assert.equal(calls.find((c) => c.name === "search").params.stateId, "S1");
	assert.equal(calls.find((c) => c.name === "inspect").params.stateId, "S1");
});

test("expect is forwarded to the backend verbatim", async () => {
	const { runtime, calls } = runtimeFor();
	const state = await runtime.cua.observe();
	const expect = { text: "Sent", until: "present", timeoutMs: 2000 };
	await state.act({ action: "press", ref: "@e1" }, expect);
	assert.deepEqual(calls.find((c) => c.name === "act").params.expect, expect);
});

test("action budget stops a runaway loop before it acts", async () => {
	const { runtime } = runtimeFor({ budget: { maxActions: 2, maxCalls: 100 } });
	let state = await runtime.cua.observe();
	state = await state.act({ action: "click", ref: "@e1" });
	state = await state.act({ action: "click", ref: "@e1" });
	await assert.rejects(
		() => state.act({ action: "click", ref: "@e1" }),
		(error) => error instanceof BudgetExceededError && /2 UI actions/.test(error.message),
	);
	assert.equal(runtime.actionCount(), 2, "the refused action is not counted");
});

test("non-mutating queries do not consume the action budget", async () => {
	const { runtime } = runtimeFor({ budget: { maxActions: 1, maxCalls: 100 } });
	const state = await runtime.cua.observe();
	await state.search({ text: "a" });
	await state.inspect("@e9");
	await state.act({ action: "click", ref: "@e1" });
	assert.equal(runtime.actionCount(), 1);
});

test("call budget bounds even a read-only runaway script", async () => {
	const { runtime } = runtimeFor({ budget: { maxActions: 50, maxCalls: 3 } });
	const state = await runtime.cua.observe();
	await state.search({ text: "a" });
	await state.search({ text: "b" });
	await assert.rejects(() => state.search({ text: "c" }), BudgetExceededError);
});

test("irreversible actions are refused when no confirmation gate is wired", async () => {
	const { runtime, calls } = runtimeFor();
	const state = await runtime.cua.observe();
	await assert.rejects(
		() => state.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } }),
		(error) => error instanceof ConfirmationRequiredError && /without a confirmation gate/.test(error.message),
	);
	assert.equal(calls.filter((c) => c.name === "act").length, 0, "nothing reached the backend");
});

test("a declined confirmation aborts without touching the backend", async () => {
	const { runtime, calls } = runtimeFor({ confirm: async () => false });
	const state = await runtime.cua.observe();
	await assert.rejects(() => state.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } }), ConfirmationRequiredError);
	assert.equal(calls.filter((c) => c.name === "act").length, 0);
});

test("an approved irreversible action is asked once, not once per loop iteration", async () => {
	const asked = [];
	const { runtime } = runtimeFor({
		confirm: async (summary) => {
			asked.push(summary);
			return true;
		},
	});
	let state = await runtime.cua.observe();
	for (let i = 0; i < 3; i += 1) state = await state.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } });
	assert.equal(asked.length, 1, "the identical summary is remembered");
	assert.equal(asked[0], "press @e9");
});

test("reversible actions never prompt", async () => {
	let asked = 0;
	const { runtime } = runtimeFor({
		confirm: async () => {
			asked += 1;
			return true;
		},
	});
	const state = await runtime.cua.observe();
	await state.act({ action: "setText", ref: "@e1", text: "draft" });
	assert.equal(asked, 0);
});

test("labelForRef resolves an element label from the outline", () => {
	const outline = `@e1 window "App"\n@e9   button "Send"\n@e10  button "Save draft"`;
	assert.equal(labelForRef(outline, "@e9"), 'button "Send"');
	assert.equal(labelForRef(outline, "@e10"), 'button "Save draft"');
	assert.equal(labelForRef(outline, "@e404"), undefined);
});

test("isIrreversible keys on the element label, not the action verb", () => {
	const outline = `@e9 button "Send"\n@e10 button "Save draft"`;
	assert.equal(isIrreversible([{ action: "press", ref: "@e9" }], outline), true);
	assert.equal(isIrreversible([{ action: "press", ref: "@e10" }], outline), false);
	assert.equal(isIrreversible([{ action: "setText", ref: "@e9", text: "x" }], outline), false);
});

test("summarizeActions produces a stable, human-readable summary", () => {
	assert.equal(
		summarizeActions([
			{ action: "setText", ref: "@e7", text: "hello" },
			{ action: "press", ref: "@e9" },
		]),
		'setText @e7 "hello"; press @e9',
	);
});

test("eval returns the parsed value, not the outline text", async () => {
	const { runtime } = runtimeFor();
	const state = await runtime.cua.observe();
	assert.deepEqual(await state.eval("[...document.links].map(a => a.href)"), ["a", "b"]);
});

test("extractEvaluationValue falls back to raw text for non-JSON", () => {
	assert.deepEqual(extractEvaluationValue("x\nEvaluation value: {\"a\":1}"), { a: 1 });
	assert.equal(extractEvaluationValue("x\nEvaluation value: undefined"), "undefined");
	assert.equal(extractEvaluationValue("no marker here"), undefined);
});

test("every backend call and log line lands in the trace in order", async () => {
	const { runtime } = runtimeFor({ confirm: async () => true });
	const state = await runtime.cua.observe();
	runtime.log("checking");
	await state.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } });
	assert.deepEqual(
		runtime.events.map((e) => `${e.kind}:${e.name}`),
		["call:observe_ui", "log:checking", "call:act_ui", "action:press @e9"],
	);
});

// --- runner ---------------------------------------------------------------

test("a script can loop and return a value in one call", async () => {
	const { runtime, calls } = runtimeFor();
	const outcome = await runScript(
		`
		const state = await cua.observe({ root: "@r1" });
		let n = 0;
		for (let i = 0; i < 3; i += 1) { await state.search({ text: "row" + i }); n += 1; }
		log("searched", n);
		return n;
		`,
		runtime,
	);
	assert.equal(outcome.error, undefined);
	assert.equal(outcome.value, 3);
	assert.equal(calls.filter((c) => c.name === "search").length, 3);
	assert.equal(outcome.events.filter((e) => e.kind === "call").length, 4, "one observe plus three searches");
});

test("a script failure returns the trace so the failing step is identifiable", async () => {
	const { runtime } = runtimeFor();
	const outcome = await runScript(
		`
		const state = await cua.observe();
		await state.search({ text: "ok" });
		throw new Error("boom at step three");
		`,
		runtime,
	);
	assert.match(outcome.error.message, /boom at step three/);
	assert.equal(outcome.events.filter((e) => e.kind === "call").length, 2, "prior steps are still visible");
});

test("budget errors surface as an outcome error rather than escaping the runner", async () => {
	const { runtime } = runtimeFor({ budget: { maxActions: 1, maxCalls: 100 } });
	const outcome = await runScript(
		`
		let state = await cua.observe();
		while (true) state = await state.act({ action: "click", ref: "@e1" });
		`,
		runtime,
	);
	assert.ok(outcome.error instanceof BudgetExceededError);
	assert.equal(outcome.actions, 1);
});

test("denied globals are shadowed inside the script", async () => {
	const { runtime } = runtimeFor();
	for (const name of ["require", "process", "fetch", "globalThis"]) {
		const outcome = await runScript(`return typeof ${name};`, runtime);
		assert.equal(outcome.error, undefined, `${name} should evaluate, not throw`);
		assert.equal(outcome.value, "undefined", `${name} must not be reachable by name`);
	}
});

test("a syntactically invalid script fails to compile with a clear message", () => {
	assert.throws(() => compileScript("this is ( not javascript"), ScriptCompileError);
	assert.throws(() => compileScript("   "), (error) => error instanceof ScriptCompileError && /non-empty/.test(error.message));
});

test("renderOutcome shows log, trace, and result", () => {
	const text = renderOutcome({
		value: 2,
		actions: 1,
		events: [
			{ kind: "call", name: "observe_ui" },
			{ kind: "log", name: "found 2 rows" },
			{ kind: "call", name: "act_ui", detail: "press @e9" },
		],
	});
	assert.match(text, /Log:\n {2}found 2 rows/);
	assert.match(text, /Trace \(2 calls, 1 actions\)/);
	assert.match(text, /Result: 2/);
});

test("renderOutcome reports the error instead of a result when the script failed", () => {
	const text = renderOutcome({ value: undefined, actions: 0, events: [], error: new Error("nope") });
	assert.match(text, /Error: nope/);
	assert.doesNotMatch(text, /Result:/);
});

test("cua.state rebinds a stateId from an earlier tool call", async () => {
	const { runtime, calls } = runtimeFor();
	const state = await runtime.cua.state("S7");
	assert.equal(state.id, "S7", "keeps the requested id rather than inventing one");
	const call = calls.find((c) => c.name === "search");
	assert.equal(call.params.stateId, "S7");
	await state.search({ text: "x" });
	assert.equal(calls.filter((c) => c.name === "search").at(-1).params.stateId, "S7");
});

test("cua.state rejects an empty id instead of guessing", async () => {
	const { runtime } = runtimeFor();
	await assert.rejects(() => runtime.cua.state(""), /requires a stateId/);
});

test("an evicted state surfaces the backend error to the script", async () => {
	const { runtime } = runtimeFor({
		operations: { search: () => Promise.reject(new Error("State 'S7' is unavailable or was evicted.")) },
	});
	const outcome = await runScript(`return (await cua.state("S7")).id;`, runtime);
	assert.match(outcome.error.message, /unavailable or was evicted/);
});

test("a batched transaction reaches the backend as one call", async () => {
	const { runtime, calls } = runtimeFor();
	const state = await runtime.cua.observe();
	await state.act([
		{ action: "setText", ref: "@e7", text: "hello" },
		{ action: "keypress", keys: ["Return"] },
	]);
	const actCalls = calls.filter((c) => c.name === "act");
	assert.equal(actCalls.length, 1, "one round trip, not two");
	assert.equal(actCalls[0].params.actions.length, 2);
	assert.equal(runtime.actionCount(), 2, "both steps count against the budget");
});

test("irreversible labels cover the policy categories, not just send", () => {
	const outline = [
		'@e1 button "Send"',
		'@e2 button "Delete forever"',
		'@e3 button "Confirm payment"',
		'@e4 button "Unsubscribe"',
		'@e5 button "Install"',
		'@e6 button "Allow location access"',
		'@e7 button "Save draft"',
		'@e8 button "Back"',
	].join("\n");
	for (const ref of ["@e1", "@e2", "@e3", "@e4", "@e5", "@e6"]) {
		assert.equal(isIrreversible([{ action: "press", ref }], outline), true, `${ref} should be gated`);
	}
	for (const ref of ["@e7", "@e8"]) {
		assert.equal(isIrreversible([{ action: "press", ref }], outline), false, `${ref} should not prompt`);
	}
});

test("desktop observations report the state id under details.capture", () => {
	assert.equal(stateIdOf({ details: { capture: { stateId: "uuid-1" } } }), "uuid-1");
});

test("browser observations report the state id at the top level", () => {
	assert.equal(stateIdOf({ details: { stateId: "S3" } }), "S3");
});

test("a result carrying no state id yields undefined rather than a stale guess", () => {
	assert.equal(stateIdOf({ details: { tool: "observe_ui" } }), undefined);
	assert.equal(stateIdOf(undefined), undefined);
});

test("a desktop-shaped observation drives the loop end to end", async () => {
	// Shapes copied from a real backend response: desktop results nest the id
	// under `capture`, which an earlier version of this module missed.
	const seen = [];
	let n = 0;
	const { runtime } = runtimeFor({
		operations: {
			observe: (params) => {
				seen.push({ name: "observe", params });
				return Promise.resolve({
					content: [{ type: "text", text: '@e1 AXWindow "Notes"\n@e9 AXButton "Save draft"' }],
					details: { tool: "observe_ui", capture: { stateId: "uuid-a" } },
				});
			},
			act: (params) => {
				seen.push({ name: "act", params });
				n += 1;
				return Promise.resolve({
					content: [{ type: "text", text: "Successor diff" }],
					details: { tool: "act_ui", capture: { stateId: `uuid-${n}` } },
				});
			},
		},
	});
	const state = await runtime.cua.observe({ root: "@r1" });
	assert.equal(state.id, "uuid-a");
	const next = await state.act({ action: "setText", ref: "@e1", text: "hi" });
	assert.equal(next.id, "uuid-1", "the successor id comes from the act result");
	assert.equal(seen.find((c) => c.name === "act").params.stateId, "uuid-a");
});

test("repeated eval on one binding follows the advancing epoch", async () => {
	// The backend advances a page's epoch on every evaluation, so a second call
	// using the original id fails with a stale-state error. The binding must
	// track the successor internally.
	const seen = [];
	let n = 0;
	const { runtime } = runtimeFor({
		operations: {
			launchBrowser: () => Promise.resolve({
				content: [{ type: "text", text: "@e1 page" }],
				details: { tool: "launch_browser", stateId: "P0" },
			}),
			evaluateBrowser: (params) => {
				seen.push(params.stateId);
				if (params.stateId !== `P${n}`) {
					return Promise.reject(new Error(`State is stale: expected epoch ${n}`));
				}
				n += 1;
				return Promise.resolve({
					content: [{ type: "text", text: `Evaluation value: ${n}` }],
					details: { tool: "evaluate_browser", stateId: `P${n}` },
				});
			},
		},
	});
	const page = await runtime.cua.launchBrowser("https://example.com");
	assert.equal(await page.eval("1"), 1);
	assert.equal(await page.eval("2"), 2, "a second eval must not reuse the original id");
	assert.equal(await page.eval("3"), 3);
	assert.deepEqual(seen, ["P0", "P1", "P2"]);
});

test("navigate also advances the binding so a following eval works", async () => {
	const seen = [];
	const { runtime } = runtimeFor({
		operations: {
			launchBrowser: () => Promise.resolve({ content: [], details: { stateId: "P0" } }),
			navigateBrowser: () => Promise.resolve({ content: [{ type: "text", text: "@e1 page" }], details: { stateId: "P1" } }),
			evaluateBrowser: (params) => {
				seen.push(params.stateId);
				return Promise.resolve({ content: [{ type: "text", text: "Evaluation value: true" }], details: { stateId: "P2" } });
			},
		},
	});
	const page = await runtime.cua.launchBrowser();
	const next = await page.navigate("https://example.org");
	assert.equal(next.id, "P1");
	await next.eval("document.title");
	assert.deepEqual(seen, ["P1"], "eval runs against the post-navigation state");
});

test("an occluded act failure is rewritten before the script sees it", async () => {
	// Payload shape taken from a real failure: a macOS permission dialog on top.
	const raw =
		'Target is occluded by ["role": "AXStaticText", ' +
		'"value": "“Otty” wants access to control “Google Chrome”.", "canPress": false]';
	const { runtime } = runtimeFor({ operations: { act: () => Promise.reject(new Error(raw)) } });
	const state = await runtime.cua.observe();
	await assert.rejects(
		() => state.act({ action: "click", ref: "@e1" }),
		(error) => {
			assert.match(error.message, /covered on screen by/);
			assert.match(error.message, /wants access to control/);
			assert.doesNotMatch(error.message, /canPress/, "the raw property dump is hidden");
			return true;
		},
	);
});

test("a non-occlusion act failure keeps its original message", async () => {
	const { runtime } = runtimeFor({
		operations: { act: () => Promise.reject(new Error("Outline ref '@e9' is stale or not available.")) },
	});
	const state = await runtime.cua.observe();
	await assert.rejects(() => state.act({ action: "click", ref: "@e1" }), /is stale or not available/);
});

test("a script may launch only one browser", async () => {
	// Each launch spawns a real Chrome with a throwaway profile, and the backend
	// only kills the most recent one, so repeats leave orphaned windows behind.
	const { runtime, calls } = runtimeFor();
	await runtime.cua.launchBrowser("https://example.com");
	await assert.rejects(
		() => runtime.cua.launchBrowser("https://other.example"),
		(error) => {
			assert.match(error.message, /already launched a browser/);
			assert.match(error.message, /state\.navigate\(url\)/, "the message names the alternative");
			return true;
		},
	);
	assert.equal(calls.filter((call) => call.name === "launchBrowser").length, 1, "the second launch never reaches the backend");
});

test("a script is stopped once it outruns its wall-clock budget", async () => {
	let now = 0;
	const { runtime } = runtimeFor({
		budget: { ...DEFAULT_BUDGET, maxDurationMs: 5_000 },
		now: () => now,
	});
	await runtime.cua.observe();
	now = 4_000;
	await runtime.cua.observe();
	now = 5_001;
	await assert.rejects(() => runtime.cua.observe(), (error) => {
		assert.ok(error instanceof ScriptHaltedError);
		assert.match(error.message, /ran longer than 5s/);
		assert.match(error.message, /hold the pointer and keyboard/);
		return true;
	});
});

test("cancelling stops the script at the next backend call", async () => {
	const controller = new AbortController();
	const { runtime, calls } = runtimeFor({ signal: controller.signal });
	await runtime.cua.observe();
	controller.abort();
	await assert.rejects(() => runtime.cua.observe(), (error) => {
		assert.ok(error instanceof ScriptHaltedError);
		assert.match(error.message, /cancelled/);
		return true;
	});
	assert.equal(calls.filter((call) => call.name === "observe").length, 1, "no further work is sent to the backend");
});

test("the default budget bounds duration as well as calls and actions", () => {
	assert.ok(DEFAULT_BUDGET.maxDurationMs > 0, "a script cannot run unbounded by default");
});

test("a backend call the script forgot to await cannot crash the host", async () => {
	let reject;
	const { operations } = createFakeOperations({
		search: () => new Promise((_resolve, fail) => { reject = fail; }),
	});
	const runtime = createCuaRuntime({ operations });
	const rejections = [];
	const onRejection = (reason) => rejections.push(reason);
	process.on("unhandledRejection", onRejection);
	try {
		// No `await` on search, so the call is still in flight when the script
		// ends. It then fails the way the real backend does between tool calls.
		const run = runScript(
			`const state = await cua.observe();\n state.search({ text: "App" });\n return "done";`,
			runtime,
		);
		await new Promise((resolve) => setTimeout(resolve, 5));
		reject(new Error("No current controlled window. Call observe_ui first to choose a target window."));
		const outcome = await run;
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(outcome.value, "done");
		assert.deepEqual(rejections, [], "a forgotten call must not reach the host as an unhandled rejection");
	} finally {
		process.off("unhandledRejection", onRejection);
	}
});

test("a call that never returns cannot hold the agent open", async () => {
	const { operations } = createFakeOperations({ search: () => new Promise(() => {}) });
	const runtime = createCuaRuntime({ operations });
	const started = Date.now();
	const outcome = await runScript(
		`const state = await cua.observe();\n state.search({ text: "App" });\n return "done";`,
		runtime,
		undefined,
		{ settleGraceMs: 20 },
	);
	assert.equal(outcome.value, "done");
	assert.ok(Date.now() - started < 1_000, "settle is bounded, not an unbounded wait");
});

test("runScript waits for calls the script left in flight", async () => {
	let finish;
	const pending = new Promise((resolve) => { finish = resolve; });
	let settled = false;
	const { operations } = createFakeOperations({
		search: async (params) => {
			await pending;
			settled = true;
			return { content: [{ type: "text", text: "@e1 window \"App\"" }], details: { stateId: "S9" }, params };
		},
	});
	const runtime = createCuaRuntime({ operations });
	const run = runScript(`const state = await cua.observe();\n state.search({ text: "App" });\n return "done";`, runtime);
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(settled, false, "the call is still in flight while the script body is done");
	finish();
	const outcome = await run;
	assert.equal(settled, true, "runScript drained the forgotten call before returning");
	assert.equal(outcome.error, undefined);
});

test("cua.state re-observes when the backend forgot its controlled window", async () => {
	let searches = 0;
	const calls = [];
	const { operations } = createFakeOperations({
		observe: (params) => {
			calls.push({ name: "observe", params });
			return Promise.resolve({ content: [{ type: "text", text: `@e1 window "App"` }], details: { stateId: "S1" } });
		},
		search: (params) => {
			calls.push({ name: "search", params });
			searches += 1;
			if (searches === 1) return Promise.reject(new Error("No current controlled window. Call observe_ui first to choose a target window."));
			return Promise.resolve({ content: [{ type: "text", text: `@e1 window "App"` }], details: { stateId: params.stateId } });
		},
	});
	const runtime = createCuaRuntime({ operations });
	const state = await runtime.cua.state("S4");
	assert.equal(state.id, "S4");
	assert.deepEqual(calls.map((call) => call.name), ["search", "observe", "search"]);
});

test("cua.state still surfaces failures it cannot recover from", async () => {
	const { operations } = createFakeOperations({
		search: () => Promise.reject(new Error("State 'S4' is unavailable or was evicted. Observe the root again.")),
	});
	const runtime = createCuaRuntime({ operations });
	await assert.rejects(() => runtime.cua.state("S4"), /unavailable or was evicted/);
});

test("regression: a script returning an un-awaited Promise leaves only plain data in tool details (session stays cloneable)", async () => {
  const { plainValue } = await import("../../plugins/computer/index.ts");
  const v = plainValue({ hits: Promise.resolve([1]), text: "ok", n: 2n, f() {} });
  assert.deepEqual(v, { hits: "[Promise: not awaited]", text: "ok", n: "2" });
  assert.doesNotThrow(() => structuredClone(v));
  assert.equal(plainValue(undefined), undefined);
  const loop = {}; loop.self = loop;
  assert.equal(typeof plainValue(loop), "string");
});

test("look is the one read call: outline, query, expand, inspect, read, wait; old names still work", async () => {
	const { runtime, calls } = runtimeFor();
	const s = await runtime.cua.look();
	assert.match(await s.look(), /button "Send"/);
	await s.look({ query: "Send" });
	await s.look({ ref: "@e1", depth: 2 });
	await s.look({ ref: "@e9", inspect: true });
	await s.look({ ref: "@e9", read: true });
	await s.look({ wait: { text: "Sent" } });
	assert.deepEqual(calls.map((c) => c.name), ["observe", "search", "expand", "inspect", "readText", "waitFor"]);
	assert.equal(calls[1].params.text, "Send");
	await s.search({ text: "x" }); // alias kept
	assert.deepEqual(structuredClone(s), { id: s.id, text: s.text }, "look stays off the cloned shape");
});

test("cua.look targets: app → first window root, url → browser, state → rebind", async () => {
	const roots = [];
	const { runtime, calls } = runtimeFor({ operations: { find: async (q) => (roots.push(q), { content: [{ type: "text", text: '@r4 window "Notes"' }] }) } });
	await runtime.cua.look({ app: "Notes" });
	assert.deepEqual(roots, [{ app: "Notes" }]);
	assert.equal(calls.find((c) => c.name === "observe").params.root, "@r4");
	await runtime.cua.look({ url: "https://example.com" });
	assert.equal(calls.find((c) => c.name === "launchBrowser").params.url, "https://example.com");
	const again = await runtime.cua.look({ state: "S7" });
	assert.equal(again.id, "S7");
});

test("after an act the state text is only what changed; look() still gives the full outline", async () => {
	const { diffOutline } = await import("../../plugins/computer/computer-outcome.ts");
	const rows = Array.from({ length: 30 }, (_, i) => `@e${i + 10} cell "row ${i}"`).join("\n");
	const before = `@e1 window "Notes"\n@e2 textfield "draft"\n${rows}\n@e9 button "Send"`;
	const after = `@e1 window "Notes"\n@e2 textfield "hello"\n${rows}\n@e9 button "Send"\n@e50 statictext "Saved"`;
	let n = 0;
	const { runtime } = runtimeFor({
		operations: {
			observe: async () => ({ content: [{ type: "text", text: before }], details: { stateId: "S1" } }),
			act: async () => ({ content: [{ type: "text", text: after }], details: { stateId: `S${(n += 2)}` } }),
		},
	});
	const s = await runtime.cua.look();
	assert.equal(s.text, before, "the first look is the full outline");
	const next = await s.act({ action: "setText", ref: "@e2", text: "hello" });
	assert.equal(next.text, 'Changes in S2 (2 of 34 lines; look() for the full outline):\n~ @e2 textfield "hello"\n+ @e50 statictext "Saved"');
	assert.equal(await next.look(), after);
	assert.match(diffOutline(after, after), /No visible change/);
	assert.equal(diffOutline(before, "@e1 window \"Other\"\n@e3 button \"x\""), "@e1 window \"Other\"\n@e3 button \"x\"", "mostly new → full outline");
	assert.match(diffOutline(before, before.replace('@e9 button "Send"\n', "").replace(/\n@e9 button "Send"$/, "")), /^- @e9 button "Send"$/m);
});

test("the diff never hides an irreversible control from the guard", async () => {
	const before = '@e1 window "Mail"\n@e9 button "Send"';
	const { runtime } = runtimeFor({
		confirm: async () => true,
		operations: {
			observe: async () => ({ content: [{ type: "text", text: before }], details: { stateId: "S1" } }),
			act: async () => ({ content: [{ type: "text", text: before + '\n@e3 statictext "x"' }], details: { stateId: "S2" } }),
		},
	});
	const s = await runtime.cua.look();
	const next = await s.act({ action: "setText", ref: "@e1", text: "x" });
	assert.doesNotMatch(next.text, /Send/, "Send is unchanged so the diff omits it");
	await assert.rejects(() => next.act({ action: "press", ref: "@e9" }), /without a target/, "still recognised as irreversible");
	await next.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "Mail" } });
});

test("screen mode diffs OCR lines too", async () => {
	const lines = [{ text: "brookzz", x: 300, y: 20, w: 80, h: 16 }, { text: "older", x: 300, y: 300, w: 80, h: 16 }];
	const screen = {
		activate: async () => {},
		capture: async () => ({ app: "WeChat", window: { x: 0, y: 0, w: 1000, h: 800 }, lines: [...lines] }),
		click: async () => {}, keys: async () => {},
		paste: async (t) => lines.push({ text: t, x: 300, y: 700, w: 80, h: 16 }),
	};
	const { cua } = createCuaRuntime({ operations: {}, screen });
	const s = await cua.look({ app: "WeChat", mode: "screen" });
	const next = await s.act({ action: "typeText", text: "hello" });
	assert.match(next.text, /^\+ @t3 "hello" \(340,708\)$/m);
	assert.doesNotMatch(next.text, /older/);
});

test("cua.look({ app }) skips an untitled backdrop root and observes the titled window", async () => {
	const { runtime, calls } = runtimeFor({
		operations: {
			find: async () => ({ content: [{ type: "text", text: "Found 2\n- @r1 window Finder pid 1 — (untitled) (z 9)\n- @r2 window Finder pid 1 — Recents (z 0, onscreen)\n- @r3 window Finder pid 1 — Downloads (z 5, main, onscreen)" }] }),
		},
	});
	await runtime.cua.look({ app: "Finder" });
	assert.equal(calls.find((c) => c.name === "observe").params.root, "@r3", "the main (front) titled window wins");
});

test("a backend that answers act with its own delta: shown as-is, and the guard still knows the Send button", async () => {
	// Real shape from @injaneity/pi-computer-use on Finder: act returns a short "Changes (N, a → b)" block.
	const before = '@e1 AXWindow "Mail"\n@e9 AXButton "Send"\n' + Array.from({ length: 50 }, (_, i) => `@e${i + 20} row "${i}"`).join("\n");
	const delta = 'Executed 1 checked UI action.\n\nChanges (1, S1 → S2):\n~ @e20 row "renamed"';
	const { runtime } = runtimeFor({
		confirm: async () => true,
		operations: {
			observe: async () => ({ content: [{ type: "text", text: before }], details: { stateId: "S1" } }),
			act: async () => ({ content: [{ type: "text", text: delta }], details: { stateId: "S2" } }),
		},
	});
	const s = await runtime.cua.look();
	const n = await s.act({ action: "setText", ref: "@e20", text: "renamed" });
	assert.equal(n.text, delta);
	assert.match(await n.look(), /@e9 AXButton "Send"/, "look() still has the unchanged controls");
	await assert.rejects(() => n.act({ action: "press", ref: "@e9" }), /without a target/, "Send is still recognised");
	await n.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "Mail" } });
});

test("a script awaiting a promise that never settles stops at the wall clock instead of hanging the agent", async () => {
	const runtime = createCuaRuntime({ operations: createFakeOperations().operations });
	const started = Date.now();
	const outcome = await runScript("await cua.observe({ app: 'Chrome' }); await new Promise(r => r); return 'never';", runtime, undefined, { wallClockMs: 150, settleGraceMs: 10 });
	assert.ok(outcome.error instanceof ScriptHaltedError);
	assert.match(outcome.error.message, /still running after/);
	assert.ok(Date.now() - started < 2000);
});

test("aborting a script stuck on a never-settling promise ends it right away", async () => {
	const runtime = createCuaRuntime({ operations: createFakeOperations().operations });
	const ac = new AbortController();
	setTimeout(() => ac.abort(), 50);
	const started = Date.now();
	const outcome = await runScript("await new Promise(r => r);", runtime, ac.signal, { wallClockMs: 60_000, settleGraceMs: 10 });
	assert.ok(outcome.error instanceof ScriptHaltedError);
	assert.match(outcome.error.message, /cancelled/);
	assert.ok(Date.now() - started < 2000, "did not wait for the wall clock");
});

test("a normal script's result is unchanged and leaves no timer behind", async () => {
	const runtime = createCuaRuntime({ operations: createFakeOperations().operations });
	const outcome = await runScript("return 7;", runtime, undefined, { wallClockMs: 60_000 });
	assert.equal(outcome.value, 7);
	assert.equal(outcome.error, undefined);
});
