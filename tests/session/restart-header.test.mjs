// Request (2026-12-21): "session restart must find a session's file by its header id when no file NAME carries the id."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "restart-header-"));
process.env.HOME = root;
const { findSessionFile } = await import("../../plugins/session/restart.ts");
const dir = join(root, "sessions"), sub = join(dir, "--cwd--");
mkdirSync(sub, { recursive: true });
const write = (name, id) => { const f = join(sub, name); writeFileSync(f, JSON.stringify({ type: "session", id, cwd: root }) + "\n{}\n"); return f; };
const byHeader = write("2026-12-09_01a259db.jsonl", "01a25e7d");
const named = write("2026-12-10_abc.jsonl", "other");
write("2026-12-11_zzz.jsonl", "abc");

test("finds file by header id when no name matches", async () => assert.equal(await findSessionFile("01a25e7d", dir), byHeader));
test("a name match wins over a header match", async () => assert.equal(await findSessionFile("abc", dir), named));
test("none found returns undefined", async () => assert.equal(await findSessionFile("nope", dir), undefined));
