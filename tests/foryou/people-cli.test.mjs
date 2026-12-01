// @area 4u @speed fast
// brook 2026-12-01: "CLI: people add --name "Noel" [--alias ...] [--background ...], people update <name> --background ...,
// people rm <name>, people find <text>, people show <name>, people list. Install it on PATH like the other CLIs."
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../../plugins/foryou/people-cli.ts", import.meta.url).pathname;
const sandbox = () => { const dir = mkdtempSync(join(tmpdir(), "people-cli-")); return (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, PIX_PROACTIVE_DIR: dir } }); };

test("add, update, find, show, list, rm", () => {
	const run = sandbox();
	assert.equal(run("add", "--name", "Noel", "--alias", "徐涛", "--alias", "ou_00000000000000000000000000000001", "--background", "Kestrel teammate.").stdout, "Saved Noel.\n");
	assert.equal(run("update", "徐涛", "--background", "Builds the News Copilot.", "--alias", "Ouyang").stdout, "Updated Noel.\n");
	assert.match(run("find", "copilot").stdout, /^Noel \(徐涛, ou_00000000000000000000000000000001, Ouyang\)\n  Builds the News Copilot\.\n$/);
	const show = run("show", "Noel").stdout;
	assert.match(show, /aliases: +徐涛, ou_af0f.*, Ouyang/); assert.match(show, /background: Builds the News Copilot\./);
	assert.equal(JSON.parse(run("list", "--json").stdout)[0].name, "Noel");
	assert.equal(run("rm", "Noel").stdout, "Removed Noel.\n");
	assert.equal(run("list").stdout, "(none)\n");
	const bad = run("rm", "Noel"); assert.equal(bad.status, 2); assert.match(bad.stderr, /no person Noel/);
	assert.equal(run("add").status, 2);
	assert.equal(run("nope").status, 2);
});

test("import: the old people.md once; a second run adds nothing", () => {
	const run = sandbox(), md = new URL("../fixtures/people-md-old.md", import.meta.url).pathname;
	assert.equal(run("import", md).stdout, "Imported 9 new, 0 already there.\n");
	assert.equal(run("import", md).stdout, "Imported 0 new, 9 already there.\n");
	assert.match(run("show", "wxid_person26").stdout, /^刘洋53\n/);
});

test("installed on PATH like the hub CLIs: npm run people:install links ~/.local/bin/people to the live release", () => {
	const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
	assert.match(pkg.scripts["people:install"], /ln -sf .*plugins\/foryou\/people-cli\.ts .*\.local\/bin\/people/);
	assert.match(readFileSync(cli, "utf8"), /^#!\/usr\/bin\/env node\n/);
});
