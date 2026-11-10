// @area 4u @speed fast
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
const items = await jiti.import("../plugins/foryou/items.ts");
const { parseInbox } = await jiti.import("../plugins/foryou/proactive.ts");

test("an append that lands during the flat migration is not lost", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-1w-")), f = join(d, "inbox.jsonl");
	writeFileSync(f, JSON.stringify({ id: "a", at: "2026-11-01T00:00:00Z", title: "Old", why: "", source: "Pi", status: "pending", autonomy: "x" }) + "\n");
	// The daemon appends right after the migration has read the file (before any write it makes to the inbox).
	const late = JSON.stringify({ id: "late", at: "2026-11-10T00:00:00Z", title: "From the daemon", why: "", source: "Gmail", status: "pending" }) + "\n";
	const realRead = fs.readFileSync; let fired = false;
	fs.readFileSync = function (p, ...r) { const out = realRead.call(this, p, ...r); if (!fired && String(p) === f) { fired = true; fs.appendFileSync(f, late); } return out; };
	syncBuiltinESMExports();
	try { items.migrateFlat(d, new Date("2026-11-10T08:00:00Z")); } finally { fs.readFileSync = realRead; syncBuiltinESMExports(); }
	assert.ok(fired);
	const ids = parseInbox(readFileSync(f, "utf8")).map(i => i.id);
	assert.ok(ids.includes("late"), `lost line: ${ids}`);
	assert.deepEqual(items.listItems(d).map(i => i.text).sort(), ["From the daemon", "Old"]);
});

// Allowlist: who may write these files. Any other writer must go through the owner.
const OWNERS = {
	"inbox.jsonl": ["plugins/foryou/inbox-log.ts", "scripts/verify-e2e-talk.mjs" /* seeds a temp dir */],
	"me.json": ["plugins/chat/chat.ts"],
	"registered.json": ["plugins/core/launch-guard.ts"],
};
const root = new URL("..", import.meta.url).pathname;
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
