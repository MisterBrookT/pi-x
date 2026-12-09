// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10: all behaviour text lives in plugins/foryou/4u-prompt.md, short, each rule said once. Code only joins
// 4u-prompt.md + 4u.md (hub); people are in the about-me skill (brook 11-18). No live items, lines or card state in the prompt (read with foryou list).
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coordinatorContext } from "../../plugins/foryou/proactive-store.ts";
import { addItem } from "../../plugins/foryou/items.ts";

const md = readFileSync(new URL("../../plugins/foryou/4u-prompt.md", import.meta.url), "utf8");

test("4u-prompt.md carries the outbound rules and points to foryou list", () => {
	assert.match(md, /never .*send/i);
	assert.match(md, /Feishu/); assert.match(md, /WeChat.*read-only/i); assert.match(md, /Gmail.*exact text/i);
	assert.match(md, /foryou list/);
});

test("the prompt starts with 4u-prompt.md and has no live item, line or card text", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-pr-")); 	addItem({ text: "ZEBRA-LIVE-ITEM-7731", source: "WeChat: ZEBRA" }, d);
	writeFileSync(join(d, "lines.json"), JSON.stringify([{ id: "ln", name: "QUOKKA-LINE", state: "s", updated: "x" }]));
	const p = coordinatorContext(d);
	assert.ok(p.startsWith(md.trim().slice(0, 200)), "4u-prompt.md first");
	assert.doesNotMatch(p, /ZEBRA|QUOKKA/);
});

test("no rule appears twice across 4u-prompt.md and the foryou code", () => {
	const sentences = t => t.split(/(?<=[.!?])\s+|\n/).map(s => s.replace(/^[-#*\s\d.]+/, "").replace(/[`"'*]/g, "").trim().toLowerCase()).filter(s => s.split(/\s+/).length >= 6);
	const seen = new Map(), dup = [];
	for (const s of sentences(md)) { if (seen.has(s)) dup.push(`md twice: ${s}`); seen.set(s, "md"); }
	const code = new URL("../../plugins/foryou/", import.meta.url);
	for (const f of readdirSync(code).filter(f => f.endsWith(".ts"))) for (const s of sentences(readFileSync(new URL(f, code), "utf8"))) if (seen.get(s) === "md") dup.push(`${f}: ${s}`);
	assert.deepEqual(dup, []);
});
