// @area 4u @speed pr
// brook 2026-12-01: "CLI: people add --name "Rook" [--alias ...] [--background ...], people update <name> --background ...,
// people rm <name>, people find <text>, people show <name>, people list. Install it on PATH like the other CLIs."
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../../plugins/foryou/people-cli.ts", import.meta.url).pathname;
const sandbox = () => { const dir = mkdtempSync(join(tmpdir(), "people-cli-")); return (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, PHI_PROACTIVE_DIR: dir } }); };

test("add, update, find, show, list, rm", () => {
	const run = sandbox();
	assert.equal(run("add", "--name", "Rook", "--alias", "司马青云", "--alias", "ou_0123456789abcdef0123456789abcdef", "--background", "Orion teammate.").stdout, "Saved Rook.\n");
	assert.equal(run("update", "司马青云", "--background", "Builds the News Copilot.", "--alias", "Sima").stdout, "Updated Rook.\n");
	assert.match(run("find", "copilot").stdout, /^Rook \(司马青云, Sima\)\n  Builds the News Copilot\.\n$/);
	const show = run("show", "Rook").stdout;
	assert.match(show, /aliases: +司马青云, Sima$/m); assert.match(show, /background: Builds the News Copilot\./);
	assert.equal(JSON.parse(run("list", "--json").stdout)[0].name, "Rook");
	assert.equal(run("rm", "Rook").stdout, "Removed Rook.\n");
	assert.equal(run("list").stdout, "(none)\n");
	const bad = run("rm", "Rook"); assert.equal(bad.status, 2); assert.match(bad.stderr, /no person Rook/);
	assert.equal(run("add").status, 2);
	assert.equal(run("nope").status, 2);
});

// brook 2026-12-02: "people list/find/show shows Feishu/WeChat ids (ou_..., oc_..., wxid_..., WeChat talker ids) next to
// names; hide id-like aliases in human output (keep them stored for matching; --ids shows them)."
test("ids: hidden in list/find/show, still matched and in --json, shown with --ids", () => {
	const run = sandbox();
	run("add", "--name", "阿虎", "--alias", "Long", "--alias", "ou_0123456789abcdef0123456789abcdef", "--alias", "oc_1234abcd5678ef90", "--alias", "wxid_testfriend01", "--alias", "48977291234@chatroom");
	for (const out of [run("list").stdout, run("find", "Long").stdout, run("show", "阿虎").stdout]) {
		assert.match(out, /Long/); assert.doesNotMatch(out, /ou_|oc_|wxid_|@chatroom/);
	}
	assert.match(run("show", "wxid_testfriend01").stdout, /^阿虎\n/);
	assert.equal(JSON.parse(run("list", "--json").stdout)[0].aliases.length, 5);
	assert.match(run("list", "--ids").stdout, /^阿虎 \(Long, ou_0123\w+, oc_1234abcd5678ef90, wxid_testfriend01, 48977291234@chatroom\)\n$/);
});

test("import: the old people.md once; a second run adds nothing", () => {
	const run = sandbox(), md = new URL("../fixtures/people-md-old.md", import.meta.url).pathname;
	assert.equal(run("import", md).stdout, "Imported 9 new, 0 already there.\n");
	assert.equal(run("import", md).stdout, "Imported 0 new, 9 already there.\n");
	assert.match(run("show", "wxid_testfriend01").stdout, /^阿虎\n/);
});

test("installed on PATH like the hub CLIs: npm run people:install links ~/.local/bin/people to the live release", () => {
	const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
	assert.match(pkg.scripts["people:install"], /ln -sf .*plugins\/foryou\/people-cli\.ts .*\.local\/bin\/people/);
	assert.match(readFileSync(cli, "utf8"), /^#!\/usr\/bin\/env node\n/);
});
