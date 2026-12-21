// @area foryou @speed commit
// brook 2026-12-18 (inspector split): "phi-personal's plugin defaults add only its own parts (Feed tab, the 4u section in
// Info), not a repeat of inspector.tabs." With 4u installed the defaults are the base's Info, Board, Files plus 4u's parts.
import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.PHI_PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { configDefaults } = await import("../../plugins/core/config.ts");
const { config: part } = await import("../../plugins/foryou/config.ts");

test("4u declares only its own inspector parts", () => {
	assert.deepEqual(part.defaults.inspector.tabs.map(t => [t.name, t.sections]), [["Info", ["foryou"]], ["Feed", ["feed"]]]);
});

test("with 4u: Info gains foryou, Feed comes after Info, Board, Files; nothing repeats", () => {
	assert.deepEqual(configDefaults().inspector.tabs.map(t => [t.name, t.sections]),
		[["Info", ["info", "helpers", "cron", "todo", "outputs", "foryou"]], ["Board", ["board"]], ["Files", ["files"]], ["Feed", ["feed"]]]);
});
