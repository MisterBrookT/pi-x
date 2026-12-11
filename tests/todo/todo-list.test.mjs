// @area background/subagents @speed commit
// brook 11-08: the todo widget is "1 text", no "#", no "›"/"○" clutter; one mark: "> " active, "✓ " done, none pending.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderTodoList } from "../../plugins/todo/todo-list.ts";
import { todoPart } from "../../plugins/core/screen-state.ts";

const t = (id, text, status = "pending", extra = {}) => ({ id, text, status, ...extra });

// brook 11-10 (update_plan): no nesting; steps are numbered in plan order.
test("plain rows: id then text, one status mark", () => {
	// brook 11-17 step 5: "(after …)" is built once in todoPart; the widget draws it as given.
	const lines = renderTodoList(todoPart([t("1", "Inspect", "done"), t("2", "Build", "active"), t("3", "Ship", "pending", { dependsOn: ["2"] })]).items, 80);
	assert.deepEqual(lines, ["✓ 1 Inspect", "> 2 Build", "3 Ship (after 2)"]);
	for (const l of lines) assert.doesNotMatch(l, /#|›|○|◌|◐|│|─/);
});

test("nothing open: no widget; long plans keep open rows and say +N more", () => {
	assert.deepEqual(renderTodoList([t("1", "a", "done")], 80), []);
	const many = Array.from({ length: 12 }, (_, i) => t(String(i + 1), "x" + i, i < 2 ? "done" : "pending"));
	const v = renderTodoList(many, 80);
	assert.equal(v.length, 9);
	assert.equal(v[0], "3 x2", "done rows drop first");
	assert.equal(v.at(-1), "+2 more, /todo");
});

test("phone todo list uses the same plain marks (no ○ or ◐)", async () => {
	const { remoteAppHtml: web } = await import("../../plugins/remote/web/build.ts");
	assert.doesNotMatch(web, /todo-list li[^{]*::before\{content:"[○◐]"/);
	assert.match(web, /todo-list li\.active::before\{content:">"/);
	assert.match(web, /class="td-n">'\+esc\(t\.id\)/);
});
