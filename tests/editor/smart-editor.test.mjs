// @area ui-mac @speed commit
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	continuedListMarker,
	createImageLabel,
	expandSmartMarkers,
	pastedImagePath,
	readImageDimensions,
} from "../../plugins/editor/smart-editor.ts";

test("continues ordered and bullet lists", () => {
	assert.equal(continuedListMarker("1. first"), "2. ");
	assert.equal(continuedListMarker("1) "), "2) ");
	assert.equal(continuedListMarker("  9) nested"), "  10) ");
	assert.equal(continuedListMarker("- item"), "- ");
	assert.equal(continuedListMarker("  * item"), "  * ");
	assert.equal(continuedListMarker("plain text"), undefined);
});

test("detects pasted images without relying on a terminal filename", async () => {
	const dir = await mkdtemp(join(tmpdir(), "phi-smart-editor-"));
	const path = join(dir, "anything.png");
	await writeFile(path, "image");
	assert.equal(pastedImagePath(` ${path}\n`), path);
	assert.equal(pastedImagePath(join(dir, "missing.png")), undefined);
	assert.equal(pastedImagePath(path.replace(/\.png$/, ".txt")), undefined);
});

test("renders and expands the compact image row", async () => {
	const dir = await mkdtemp(join(tmpdir(), "phi-smart-editor-"));
	const path = join(dir, "arbitrary-name.png");
	const pngHeader = Buffer.alloc(24);
	pngHeader.write("\x89PNG\r\n\x1a\n", 0, "binary");
	pngHeader.writeUInt32BE(294, 16);
	pngHeader.writeUInt32BE(490, 20);
	await writeFile(path, pngHeader);

	assert.deepEqual(readImageDimensions(path), { width: 294, height: 490 });
	const imageLabel = createImageLabel(1, path);
	assert.equal(imageLabel, "▣ image 1  294×490");
	assert.equal(
		expandSmartMarkers(
			`see ${imageLabel}`,
			new Map([[1, { id: 1, path, label: imageLabel }]]),
		),
		`see ${path}`,
	);
});

// Pi 1.9.1's editor folds a large paste into [paste #N +M lines] itself; the plugin hands every non-image paste to it.
test("a large paste becomes Pi's own [paste #N] marker and expands on submit", async () => {
	const { default: smartEditor } = await import("../../plugins/editor/index.ts");
	const { TuiMainScreen: TUI } = await import("@earendil-works/pi-tui");
	let factory;
	smartEditor({ on: (e, f) => { if (e === "session_start") f({}, { mode: "tui", ui: { setEditorComponent: (fn) => { factory = fn; } } }); } });
	const term = { write() {}, columns: 80, rows: 24, start() {}, stop() {}, hideCursor() {}, showCursor() {}, on() {}, kittyProtocolActive: false, setTitle() {} };
	const theme = { borderColor: s => s, selectList: { selectedPrefix: s => s, selectedText: s => s, description: s => s, scrollInfo: s => s, noMatch: s => s } };
	const editor = factory(new TUI(term), theme, { matches: () => false });
	const big = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
	editor.handleInput(`\x1b[200~${big}\x1b[201~`);
	assert.equal(editor.getText(), "[paste #1 +30 lines]");
	assert.equal(editor.getExpandedText(), big);
	editor.handleInput("\x1b[200~short\x1b[201~");
	assert.equal(editor.getText(), "[paste #1 +30 lines]short", "a short paste stays inline");
});

// OVER-TESTS.md row 10 (2026-12-25): was regexes over the editor's source in tests/flow-package.test.mjs.
test("the rest of a word is drawn after the cursor in the editor theme's own colour; Tab takes it", async () => {
	const { default: smartEditor } = await import("../../plugins/editor/index.ts");
	const { CURSOR_MARKER, TuiMainScreen: TUI } = await import("@earendil-works/pi-tui");
	let factory;
	const ui = { setEditorComponent: fn => { factory = fn; }, theme: { fg: () => assert.fail("not the UI theme") } };
	smartEditor({ on: (e, f) => { if (e === "session_start") f({}, { mode: "tui", ui }); } });
	const term = { write() {}, columns: 80, rows: 24, start() {}, stop() {}, hideCursor() {}, showCursor() {}, on() {}, kittyProtocolActive: false, setTitle() {} };
	const theme = { borderColor: s => s, selectList: { selectedPrefix: s => s, selectedText: s => s, description: s => `<dim>${s}</dim>`, scrollInfo: s => s, noMatch: s => s } };
	const editor = factory(new TUI(term), theme, { matches: () => false });
	editor.wordCompletion.lookup = async prefix => `${prefix}letion`; // no real dictionary
	editor.focused = true;
	for (const c of "comp") editor.handleInput(c);
	editor.render(40); await new Promise(r => setImmediate(r));
	const lines = editor.render(40);
	assert.ok(lines.some(l => l.includes(`comp${CURSOR_MARKER}<dim>letion</dim>`)), lines.join("\n"));
	editor.handleInput("\t");
	assert.equal(editor.getText(), "completion");
});
