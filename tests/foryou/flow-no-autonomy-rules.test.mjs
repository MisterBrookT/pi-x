// @area 4u @speed commit
// brook 11-10 (via 4u): "remove autonomy rules … everything added to skill or memory should be approved first, and you
// can automatically suggest." 11-11: memory changes are questions in a session; the daemon never writes or queues memory.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { memoryDir } from "../../plugins/foryou/proactive-memory.ts";
import { fyDaemon, saying } from "../helpers/fy-daemon.mjs";

delete process.env.PHI_ABOUT_ME; // the scratch folder's own memory, never an installed one

test("a round whose model suggests memory changes writes no memory", () => {
	const edits = { add: ["- likes tea"], remove: ["- PhD student"] };
	const s = fyDaemon([saying("chat", "hello")], JSON.stringify({ memory: edits, cards: [{ card: "index", ...edits }, { card: "people/Oak", add: ["- likes tea"] }], remember: edits }));
	const dir = memoryDir(s.data); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	const all = () => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => [f.name, readFileSync(join(f.parentPath, f.name), "utf8")]));
	const before = all();
	assert.match(s.run(), /PhD student[\s\S]*hello/, "the round read the memory and the message");
	assert.deepEqual(all(), before);
	assert.equal(existsSync(join(s.data, "memory.log")), false);
});
