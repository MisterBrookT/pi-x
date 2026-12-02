// @area 4u @speed commit
// brook 11-10, on pix-architecture-review item 1: "one writer, i agree. this ensures cleaner code."
// inbox.jsonl had three writers (plugin, 4u daemon, migrateFlat's whole-file rewrite); an append landing between
// the rewrite's read and write was lost. Now the inbox is append-only through plugins/foryou/inbox-log.ts.
import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);

// Allowlist: who may write these files. Any other writer must go through the owner.
const OWNERS = {
	"inbox.jsonl": ["scripts/verify-e2e-talk.mjs" /* seeds a temp dir */], // brook 11-20: nothing writes it any more
	"me.json": ["plugins/chat/chat.ts"],
	"registered.json": ["plugins/core/launch-guard.ts"],
};
const root = new URL("../..", import.meta.url).pathname;
/* Tracked files only: untracked dot-folders (worktrees, caches) are not the code. */
const walk = d => execFileSync("git", ["ls-files", "-z"], { cwd: d, encoding: "utf8" }).split("\0").filter(n => n && /\.(ts|mjs|js)$/.test(n) && !n.endsWith(".test.mjs") && !n.split("/").some(x => ["node_modules", "tests"].includes(x))).map(n => join(d, n)).filter(p => { try { return statSync(p).isFile(); } catch { return false; } });
test("only the owner module writes inbox.jsonl, me.json, registered.json", () => {
	const bad = [];
	for (const p of walk(root)) {
		const rel = relative(root, p);
		for (const line of readFileSync(p, "utf8").split("\n")) {
			if (!/(writeFileSync|appendFileSync|renameSync|writeAtomic|createWriteStream|copyFileSync)\(/.test(line)) continue;
			for (const [file, ok] of Object.entries(OWNERS)) {
				const hit = file === "inbox.jsonl" ? /inbox\.jsonl|\.inbox\b/.test(line) : file === "me.json" ? /me\.json/.test(line) : /registered\.json|liveFile\(/.test(line);
				if (hit && !ok.includes(rel)) bad.push(`${rel} → ${file}: ${line.trim().slice(0, 80)}`);
			}
		}
	}
	assert.deepEqual(bad, []);
});
