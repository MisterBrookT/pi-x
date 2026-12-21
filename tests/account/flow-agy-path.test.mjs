// @area models @speed commit
// brook 2026-12-19: "agy path: one path. Homebrew owns agy at /opt/homebrew/bin/agy (no ~/.local/bin/agy). agyBinary(): use
// exactly one: resolve `agy` on PATH, else /opt/homebrew/bin/agy; the same path is used in loginCommand and in the README."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "agy-path-"));
process.env.HOME = T; process.env.PHI_HOME = T;
delete process.env.PHI_AGY;
const K = await import("../../plugins/account/accounts.ts");
const brew = "/opt/homebrew/bin/agy";

test("agy on PATH wins, and the login names that same binary", () => {
	const bin = join(T, "bin dir"); mkdirSync(bin);
	writeFileSync(join(bin, "agy"), "#!/bin/sh\n"); chmodSync(join(bin, "agy"), 0o700);
	const old = process.env.PATH; process.env.PATH = `${bin}:/usr/bin:/bin`;
	try {
		assert.equal(K.agyBinary(), join(bin, "agy"));
		assert.equal(K.loginCommand({ provider: "google" }), `'${join(bin, "agy")}' login`);
		assert.equal(K.signinScript({ provider: "google" }).split(";")[0], `'${join(bin, "agy")}' login --no-browser`);
	} finally { process.env.PATH = old; }
});

test("no agy on PATH: Homebrew's path when it is there, else no Google row; never ~/.local/bin", () => {
	const old = process.env.PATH; process.env.PATH = "/usr/bin:/bin";
	mkdirSync(join(T, ".local/bin"), { recursive: true }); writeFileSync(join(T, ".local/bin/agy"), "#!/bin/sh\n"); chmodSync(join(T, ".local/bin/agy"), 0o700);
	try {
		assert.equal(K.agyBinary(), existsSync(brew) ? brew : undefined);
		if (existsSync(brew)) assert.equal(K.loginCommand({ provider: "google" }), `${brew} login`);
	} finally { process.env.PATH = old; }
});

test("README names the one path", () => {
	const readme = readFileSync(new URL("../../plugins/account/README.md", import.meta.url), "utf8");
	assert.match(readme, /`agy` on PATH, else `\/opt\/homebrew\/bin\/agy`/);
});
