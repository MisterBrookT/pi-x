// @area health @speed commit
// tools 2026-12-25 (shell-split milestone 5): "proof is features working without phi, not only loading." Before, the report
// named a local package by its path in plain Pi: the readable name was lent by the Phi app.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { exportHtml, setBrowserOpener } from "../../plugins/context/index.ts";

test("plain Pi: the context report names each tool's package", async t => {
	const cwd = await mkdtemp(join(tmpdir(), "context-plain-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	setBrowserOpener(async () => true);
	const tool = (name, sourceInfo) => ({ name, description: name, parameters: {}, sourceInfo });
	const tools = [tool("read", { source: "builtin" }), tool("local", { source: "../../work/my-tools", baseDir: "/work/my-tools" }), tool("published", { source: "npm:@someone/pi-things" })];
	const pi = { getAllTools: () => tools, getActiveTools: () => tools.map(x => x.name), events: { emit() {} } };
	const html = await readFile(await exportHtml(pi, { cwd, sessionManager: SessionManager.inMemory(), model: { contextWindow: 200_000 }, getSystemPrompt: () => "s" }), "utf8");
	assert.match(html, /pi-things/);
	assert.match(html, /my-tools/);
	assert.doesNotMatch(html, /\.\.\/work\/my-tools|npm:@someone/);
});
