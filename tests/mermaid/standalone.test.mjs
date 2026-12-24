// @area tools @speed commit
// tools 2026-12-25 (shell-split milestone 5): "proof is features working without phi, not only loading." Before, a wide diagram
// stayed raw source in plain Pi: refitting it was lent by the Phi app.
import assert from "node:assert/strict";
import test from "node:test";
import register from "../../plugins/mermaid/index.ts";

function transformer() {
	let run;
	register({ on() {}, events: { on() {}, emit() {} }, registerMarkdownTransformer: fn => { run = fn; } });
	return (src, width) => run(`\`\`\`mermaid\n${src}\n\`\`\`\n`, { messageType: "assistant", isStreaming: false, availableWidth: width }).replace(/\x1b\[[0-9;]*m/g, "");
}

test("plain Pi: a diagram wider than the pane is laid out again to fit", () => {
	const steps = Array.from({ length: 9 }, (_, i) => `s${i}[step number ${i}]`).join(" --> "), out = transformer()(`flowchart LR\n${steps}`, 60);
	assert.doesNotMatch(out, /```mermaid/);
	assert.match(out, /step number 8/);
	assert.ok(Math.max(...out.split("\n").map(l => [...l].length)) <= 60);
});

test("plain Pi: an HTML entity in a label does not break the diagram", () => {
	const out = transformer()('flowchart TD\nA["R&amp;D"] --> B[Done]', 80);
	assert.match(out, /R&D/);
	assert.match(out, /Done/);
});
