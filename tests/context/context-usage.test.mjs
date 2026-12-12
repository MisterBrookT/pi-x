// @area health @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { bar, buildReport, estimateTokens, sizeOf } from "../../plugins/context/context-usage.ts";

const msg = (role, content, toolName) => ({ type: "message", message: { role, content, toolName } });
const text = (n) => [{ type: "text", text: "x".repeat(n) }];

test("tool results are attributed to the tool that produced them", () => {
	// A flat 'messages' total cannot answer which tool filled the window.
	const { slices } = buildReport({
		entries: [
			msg("toolResult", text(40_000), "read"),
			msg("toolResult", text(1_000), "bash"),
			msg("assistant", text(500)),
		],
	});
	assert.deepEqual(slices.map((slice) => slice.label), ["read (tool results)", "bash (tool results)", "assistant messages"]);
	assert.ok(slices[0].percent > 90, "the dominant tool is unmistakable");
});

test("percentages are shares of the counted context and sum to 100", () => {
	const { slices } = buildReport({ entries: [msg("user", text(1000)), msg("assistant", text(3000))] });
	const total = slices.reduce((sum, slice) => sum + slice.percent, 0);
	assert.ok(Math.abs(total - 100) < 0.01);
	assert.ok(Math.abs(slices[0].percent - 75) < 1);
});

test("the fixed prefix is counted, since it is resent every request", () => {
	const { slices } = buildReport({
		entries: [msg("user", text(100))],
		systemPrompt: "s".repeat(3700),
		toolSchemaChars: 7400,
		toolCount: 5,
	});
	const byLabel = Object.fromEntries(slices.map((slice) => [slice.label, slice]));
	assert.equal(byLabel["system prompt"].tokens, 1000);
	assert.equal(byLabel["tool schemas"].tokens, 2000);
	assert.equal(byLabel["tool schemas"].count, 5, "the tool count is carried for display");
});

test("window usage is reported when the model's window is known", () => {
	// Content is JSON-wrapped, so sizes are close to but not exactly the text length.
	const report = buildReport({ entries: [msg("user", text(37_000))], windowTokens: 200_000 });
	assert.ok(Math.abs(report.usedTokens - 10_000) < 50);
	assert.ok(Math.abs(report.percentUsed - 5) < 0.1);
	assert.equal(buildReport({ entries: [] }).percentUsed, undefined, "no window means no false precision");
});

test("compaction and branch summaries are counted, not skipped", () => {
	// After compaction the summary is what is actually sent; ignoring it would
	// under-report a long session.
	const { slices } = buildReport({
		entries: [
			{ type: "compaction", compactionSummary: "c".repeat(3700) },
			{ type: "branch_summary", branchSummary: "b".repeat(370) },
			{ type: "custom", customType: "phi-todo", data: { huge: "x".repeat(100_000) } },
		],
	});
	const labels = slices.map((slice) => slice.label);
	assert.ok(labels.includes("compaction summary"));
	assert.ok(labels.includes("branch summary"));
	assert.ok(!labels.some((label) => /custom/.test(label)), "custom entries never reach the model");
});

test("messages are counted but non-message entries are not", () => {
	const report = buildReport({
		entries: [msg("user", text(10)), msg("assistant", text(10)), { type: "compaction", compactionSummary: "x" }],
	});
	assert.equal(report.messageCount, 2);
});

test("sizing survives unserializable content instead of aborting the report", () => {
	const cyclic = {};
	cyclic.self = cyclic;
	assert.equal(sizeOf(cyclic), 0);
	assert.equal(sizeOf(undefined), 0);
	assert.equal(sizeOf("abcd"), 4);
	assert.doesNotThrow(() => buildReport({ entries: [msg("user", cyclic)] }));
});

test("the bar is proportional and clamped", () => {
	assert.equal(bar(0, 10), "░".repeat(10));
	assert.equal(bar(100, 10), "█".repeat(10));
	assert.equal(bar(50, 10), `${"█".repeat(5)}${"░".repeat(5)}`);
	assert.equal(bar(999, 10).length, 10, "an out-of-range value cannot overflow the row");
});

test("token estimates are proportional", () => {
	assert.equal(estimateTokens(3700), 1000);
});

// 11-15 (learn session): /context showed prompt/agents-md = 3 tok and prompt/talking-to-brook = 913 tok for a ~100-word
// section, because Pi's own blocks after AGENTS.md (<skills>, <cwd>) were counted under its last heading.
// learn 11-15: a screenshot read was counted as base64 text (145k vs the footer's 24k) and printed into the page.
test("image reads cost w*h/750 tokens (capped), never their base64 length, and pages show a one-line label", async () => {
	const { deflateSync } = await import("node:zlib");
	const { imageSize, imageTokens } = await import("../../plugins/context/image-tokens.ts");
	const { renderContextHtml } = await import("../../plugins/context/context-html.ts");
	const png = (w, h) => { const crc = () => Buffer.alloc(4), chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); return Buffer.concat([l, Buffer.from(t), d, crc()]); };
		const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
		const raw = Buffer.alloc((w * 3 + 1) * h, 7); // noisy enough to stay big
		for (let i = 0; i < raw.length; i += 1) raw[i] = Math.floor(Math.random() * 256);
		return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64"); };
	const big = png(1920, 1080), small = png(300, 200);
	assert.ok(big.length > 200_000, "a real-size screenshot payload");
	assert.deepEqual(imageSize(big), { w: 1920, h: 1080 });
	assert.equal(imageTokens({ data: big }), 1600, "capped");
	assert.equal(imageTokens({ data: small }), 80, "300*200/750");
	const entries = [{ type: "message", message: { role: "toolResult", toolName: "read", content: [{ type: "text", text: "Read image file [image/png]" }, { type: "image", data: big, mimeType: "image/png" }] } }];
	const r = buildReport({ entries, windowTokens: 220000 });
	const read = r.slices.find(s => s.label === "read (tool results)");
	assert.ok(read.tokens > 1600 && read.tokens < 1700, `about one image, got ${read.tokens}`);
	const html = renderContextHtml({ report: r, entries, tools: [], measured: { tokens: 24000, contextWindow: 220000 } });
	assert.ok(!html.includes(big.slice(0, 200)), "no base64 in the page");
	assert.match(html, /\[image 1920x1080, ~1600 tok\]/);
	assert.match(html, /<h1>24k \/ 220k tokens, 10\.9% \(estimated from text: 1\.\dk\)<\/h1>/, "head = measured; estimate shown when >20% off");
});
