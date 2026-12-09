// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10 (via 4u): "remove autonomy rules … everything added to skill or memory should be approved first, and you
// can automatically suggest." And the generated "Cards" list should be called "People".
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { coordinatorContext } from "../../plugins/foryou/proactive-store.ts";

const fixture = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-noauto-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak (mentor)\n- runs Kestrel\n\n## Noel\n- data sources\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
		return d;
};
function fakePi() {
	const handlers = {}, tools = new Map();
	return { handlers, tools, registerShortcut() {}, registerCommand() {}, registerMarkdownTransformer() {}, registerMessageRenderer() {}, sendMessage() {}, appendEntry() {},
		events: { on() { return () => {}; }, emit() {} }, registerTool: t => tools.set(t.name, t), getActiveTools: () => [], setActiveTools() {}, getAllTools: () => [...tools.values()], on: (e, h) => { (handlers[e] ??= []).push(h); } };
}
const text = r => r.content[0].text;




// brook 11-11: memory changes are questions in a session; the daemon never writes or queues memory.
test("daemon: judge memory suggestions are only logged; no tidy, no proposals, no writes", () => {
	const src = readFileSync(new URL("../../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /\bremember\(|writeCard\(|applyCardEdits|saveMemoryEdit|propos\w*\(|tidyPrompt/);
});
