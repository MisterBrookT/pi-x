// @area health @speed commit
// brook 2026-12-10: "Add a usage counter so we can later cut unused features with evidence: count each slash command run
// and each phone UI action ... Store it in phi.db as one table usage(name, day, count) ... Add /time usage to show the
// 30-day counts." Slash commands are counted on Enter in the TUI (pi runs extension commands before any input hook);
// phone actions POST /api/usage {name} from runAction. Names are short [\w:/.-] strings, prefixed "/" or "phone:".
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countUse, renderUsage, usageRows, watchSlashCommands } from "../../plugins/health/usage-counts.ts";

const home = mkdtempSync(join(tmpdir(), "usage-"));
const day = (d) => new Date(2026, 11, d, 12).getTime();

test("counts per name per day, sums the last 30 days, drops bad names", () => {
	countUse("/time", day(10), home); countUse("/time", day(10), home); countUse("phone:new", day(9), home);
	countUse("/old", day(1) - 40 * 86400_000, home);
	assert.equal(countUse("bad name!", day(10), home), false);
	assert.deepEqual(usageRows(30, day(10), home), [{ name: "/time", count: 2 }, { name: "phone:new", count: 1 }]);
	assert.match(renderUsage(usageRows(30, day(10), home)), /\/time\s+2/);
});

test("reading before anything was counted gives nothing and makes no table", () => {
	assert.deepEqual(usageRows(30, Date.now(), mkdtempSync(join(tmpdir(), "usage-"))), []);
});

test("Enter on a registered slash command in the TUI counts it; other input does not", () => {
	const h = mkdtempSync(join(tmpdir(), "usage-"));
	let text = "", on;
	watchSlashCommands({ getCommands: () => [{ name: "time" }, { name: "skill:code" }] }, { mode: "tui", ui: { onTerminalInput: f => { on = f; }, getEditorText: () => text } }, h);
	for (const t of ["/time usage", "/skill:code x", "/nope", "hello /time"]) { text = t; on("\r"); }
	text = "/time"; on("x");
	assert.deepEqual(usageRows(1, Date.now(), h).map(r => r.name).sort(), ["/skill:code", "/time"]);
});
