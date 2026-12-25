// brook 2026-12-21 (via tools): "`npm test` on the Mac takes <= 10 s for a normal change (<= 5 s better), in phi and
// phi-personal. Local = fast unit tests for the changed files only; anything that starts a browser, a hub, a Pi or tmux is
// CI-only. Mark tests by what they start (detect it from imports/helpers, not a hand list that drifts)."
// starts(file) reads the test and every helper or script it imports (through chains) for what it launches; localPick
// keeps the files that start nothing and ran <= FAST_S at their median (~/.phi/timings.jsonl). Shared by phi-personal.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { importsOf } from "./test-select.mjs";

/** What a file launches, by the call that launches it (not by a helper's name, so a new helper is caught too). */
export const STARTS = {
	browser: /from ["']playwright["']|import\(["']playwright["']\)|\bchromium\.launch|\bwebkit\.launch|\bnewPage\(/,
	pi: /\bcreateAgentSession(Runtime|FromServices)?\(|\bnew InteractiveMode\(|pi-coding-agent\/dist\/cli/,
	hub: /\bstartRemoteHub\(|hub-service\.ts["'`]/,
	tmux: /["'`]tmux["'`]|\btmux -L\b|\btermHostBinary\(/,
};
/** A file whose median run is over this many seconds is slow: CI's, or `npm run test:slow`. */
export const FAST_S = 2;

/** -> Set of what `file` starts: its own text plus the tests/helpers and scripts it imports, through chains. */
export function startsOf(root, { imports = {} } = {}) {
	const memo = new Map();
	const starts = (f, seen = new Set()) => {
		if (memo.has(f)) return memo.get(f);
		if (seen.has(f)) return new Set();
		seen.add(f);
		let t = ""; try { t = readFileSync(join(root, f), "utf8"); } catch {}
		const out = new Set(Object.keys(STARTS).filter(k => STARTS[k].test(t)));
		for (const d of importsOf(f, t, { root, imports })) if (/^(tests\/helpers|scripts)\//.test(d)) for (const k of starts(d, seen)) out.add(k);
		memo.set(f, out);
		return out;
	};
	return starts;
}

/** test file -> median seconds of its passing runs in the timing log (the last 20). */
export function medians(log) {
	const by = new Map();
	let text = ""; try { text = readFileSync(log, "utf8"); } catch {}
	for (const l of text.split("\n")) {
		if (!l.includes('"tests/')) continue;
		let r; try { r = JSON.parse(l); } catch { continue; }
		if (r.ok && /\.test\.(mjs|ts|js)$/.test(r.name ?? "")) (by.get(r.name) ?? by.set(r.name, []).get(r.name)).push(r.ms / 1000);
	}
	return new Map([...by].map(([f, v]) => { const s = v.slice(-20).sort((a, b) => a - b); return [f, s[(s.length - 1) >> 1]]; }));
}

/** -> {fast, left: Map(file -> why)}: the files a local run keeps, and the rest with what makes each CI's. */
export function localPick(files, { root, log, imports } = {}) {
	if (!imports) { try { imports = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).imports ?? {}; } catch { imports = {}; } }
	const starts = startsOf(root, { imports }), med = medians(log), fast = [], left = new Map();
	for (const f of files) {
		const s = [...starts(f)];
		if (s.length) left.set(f, `starts ${s.join("+")}`);
		else if ((med.get(f) ?? 0) > FAST_S) left.set(f, `${med.get(f).toFixed(1)} s`);
		else fast.push(f);
	}
	return { fast, left };
}

/** The one line naming what a local run left to CI, grouped by why. */
export function leftLine(left) {
	if (!left.size) return "";
	const n = {}; for (const w of left.values()) { const k = w.startsWith("starts") ? w : "slow (> 2 s)"; n[k] = (n[k] ?? 0) + 1; }
	return `left to CI: ${left.size} files (${Object.entries(n).map(([k, v]) => `${v} ${k}`).join(", ")}); npm run test:slow runs them here`;
}
