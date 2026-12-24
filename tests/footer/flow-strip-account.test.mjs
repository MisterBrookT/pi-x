// @area ui-mac @speed commit
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 2026-11-22: "/footer -> /strip (the whole area around the input box). One registry: every piece around the input
// registers into it, each with a knob. Groups by meaning: Work (todo: off/now/3/all, default now = ONE line
// `todo 3/9 now: <item>`; subagents: off/one line/each, default one line `2 workers  <task>, <task>  9m`), Attention
// (4u: off/when new/always), Session (folder, model, thinking, the metrics). A preset row: lean / full.
// The status row ('2 agents running') is removed; its waits/jobs go into the same work line.
// Live preview at the top of /strip that re-renders on every change. Remove ai slop like dot: no · • ▸ ● ⎿, no '…'."
// brook 2026-11-22 (screenshot): "the subagent line is cut with '…' and the model name never shows": a max width knob
// (40/60/80/full) for subagents, todo now and 4u; cuts drop the task text first at a word boundary, never the model or time.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-strip-"));
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const R = await jiti.import("../../plugins/shared/strip-registry.ts");
const { workLine, wordCut } = await jiti.import("../../plugins/shared/strip-render.ts");
const { stripPage, stripPreview, STRIP_HINT } = await jiti.import("../../plugins/footer/strip-page.ts");
const { todoStripLines } = await jiti.import("../../plugins/todo/todo-list.ts");
await jiti.import("../../plugins/subagents/subagent-widget.ts"); // registers its /strip preview
const { kvGet, kvSet } = await jiti.import("../../plugins/shared/phidb.ts");

const plain = { fg: (_c, s) => s, bold: s => s };
const SLOP = /[·•▸●⎿…]/;
const fresh = () => { R.resetStripCache(); R.applyStripPreset("lean"); };


// brook 2026-12-10 (repo split, PR 2): "the 4u live strip, keymap, widget ... become registrations from the personal
// plugins". The base registry has no 4u piece; foryou registers its pieces and their preview, and /strip shows them.
test("a plugin registers its own strip pieces and preview; the base has none of 4u's", async () => {
	const base = (await import("node:fs")).readFileSync(new URL("../../plugins/shared/strip-registry.ts", import.meta.url), "utf8");
	assert.doesNotMatch(base, /id: "foryou"/);
	await jiti.import("../../plugins/foryou/registrations.ts");
	assert.ok(R.STRIP_PIECES.some(p => p.id === "foryou" && p.group === "attention"));
	fresh(); R.setStripValue("foryou", "always");
	assert.match(stripPreview(100, plain).join("\n"), /Kestrel review draft/);
	R.setStripValue("foryou", "off");
	assert.doesNotMatch(stripPreview(100, plain).join("\n"), /Kestrel/);
	fresh();
});
