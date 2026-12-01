// @area 4u @group commit
// brook 11-01: ↓ on an empty input opens 4u, but while a picker/question/dialog is open the arrows belong to it.
import assert from "node:assert/strict";
import test from "node:test";
import { TuiMainScreen as TUI, SelectList } from "@earendil-works/pi-tui";
import smartEditor from "../../plugins/editor/index.ts";
import { editorHasKeyboard } from "../../plugins/core/editor-focus.ts";

test("editor focus is shared: a picker taking focus (real TUI setFocus) turns ↓-for-For-you off; closing it turns it back on", () => {
	let factory;
	const pi = { on: (e, f) => { if (e === "session_start") f({}, { mode: "tui", cwd: "/tmp", sessionManager: { getBranch: () => [], getEntries: () => [] }, ui: { setEditorComponent: (fn) => { factory = fn; }, notify() {}, setStatus() {} } }); }, registerShortcut() {}, registerCommand() {}, registerTool() {}, events: { on() {}, emit() {} } };
	try { smartEditor(pi); } catch {}
	assert.ok(factory, "editor plugin installs its editor");
	const term = { write() {}, columns: 80, rows: 24, start() {}, stop() {}, hideCursor() {}, showCursor() {}, on() {}, kittyProtocolActive: false, setTitle() {} };
	const tui = new TUI(term);
	const theme = { borderColor: s => s, selectList: { selectedPrefix: s => s, selectedText: s => s, description: s => s, scrollInfo: s => s, noMatch: s => s } };
	const editor = factory(tui, theme, undefined);
	tui.setFocus(editor);
	assert.equal(editorHasKeyboard(), true, "plain editor: ↓ may open 4u");
	const picker = new SelectList([{ value: "a", label: "A" }, { value: "b", label: "B" }], 5, theme.selectList);
	tui.setFocus(picker);
	assert.equal(editorHasKeyboard(), false, "picker open: arrows are the picker's");
	tui.setFocus(editor);
	assert.equal(editorHasKeyboard(), true, "picker closed: back to normal");
});
