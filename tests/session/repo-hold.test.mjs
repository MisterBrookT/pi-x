// @area tools @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyForCwd, holderOf, parsePane, SESSION_ARG, shouldCheckStartup } from "../../plugins/session/repo-hold.ts";

test("parses only Pi session panes and accepts --session-id whitespace", () => {
	assert.ok(SESSION_ARG.test("pi --session-id abc-123"));
	assert.deepEqual(parsePane("42 /repo pi --session-id abc-123"), { pid: 42, cwd: "/repo", sessionId: "abc-123", name: "abc-123" });
	assert.equal(parsePane("43 /repo /bin/zsh"), undefined, "shells are not holders");
});
test("holder excludes the current pid and session id", () => {
	const rows = [{ pid: 2, cwd: "/repo", sessionId: "same", name: "one" }, { pid: 3, cwd: "/repo", sessionId: "other", name: "tools" }];
	assert.equal(holderOf(rows, "/repo", { pid: 2, sessionId: "same" })?.name, "tools");
	assert.equal(holderOf(rows.slice(0, 1), "/repo", { pid: 2, sessionId: "same" }), undefined);
});
test("startup gate checks only a fresh startup, never reload resume or release flips", () => {
	assert.equal(shouldCheckStartup({ reason: "startup", fresh: true }), true);
	for (const e of [{ reason: "reload", fresh: true }, { reason: "resume", fresh: true }, { reason: "startup", fresh: false }, { reason: "startup", fresh: true, restarting: true }]) assert.equal(shouldCheckStartup(e), false);
});
test("keyForCwd canonicalizes a repo, worktree, symlink and subfolder, but not a non-git folder", async () => {
	const root = mkdtempSync(join(tmpdir(), "repo-hold-key-")), repo = join(root, "repo"), worktree = join(root, "worktree"), link = join(root, "link"), outside = join(root, "outside");
	mkdirSync(repo); mkdirSync(outside); writeFileSync(join(repo, "file"), "x");
	execFileSync("git", ["-C", repo, "init", "-q"]); execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]); execFileSync("git", ["-C", repo, "config", "user.name", "test"]); execFileSync("git", ["-C", repo, "add", "."]); execFileSync("git", ["-C", repo, "commit", "-qm", "init"]);
	execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "hold-worktree", worktree]); symlinkSync(repo, link);
	const subfolder = join(repo, "subfolder"); mkdirSync(subfolder);
	const key = await keyForCwd(repo);
	assert.equal(key, await keyForCwd(subfolder));
	assert.equal(key, await keyForCwd(worktree));
	assert.equal(key, await keyForCwd(link));
	assert.notEqual(key, await keyForCwd(outside));
});
