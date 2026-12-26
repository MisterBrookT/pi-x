// @area tools @speed commit
// 2026-12-26: three sessions ran out of memory. A session with a running job reloads in place, and Node keeps every module it loaded,
// by path, until the process ends: a node_modules per version left 22 MB behind at each reload. Here one process loads the real
// subagents plugin from version after version, as Pi does at a reload, and what stays in memory is measured.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { constants, cpSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url)), RELOADS = 5, BOUND_MB = 20;
/** What the subagents plugin loads; the full install is 190 MB per version. */
const PACKAGES = ["pi-subagents", "@js-temporal/polyfill", "jsbi", "acorn", "jiti", "undici", "yaml", "typebox", "@narumitw/pi-lsp"];
const child = `
import { execFileSync } from "node:child_process"; import { constants, cpSync, writeFileSync } from "node:fs"; import { join } from "node:path";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
const [repo, home, root] = process.argv.slice(1), { update } = await import(join(root, "scripts/update.mjs"));
const install = dir => { for (const p of ${JSON.stringify(PACKAGES)}) cpSync(join(root, "node_modules", p), join(dir, "node_modules", p), { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE }); };
const version = async n => { writeFileSync(join(repo, "v.txt"), String(n)); execFileSync("git", ["-C", repo, "add", "."]); execFileSync("git", ["-C", repo, "commit", "-qm", "v" + n]); await update(home, undefined, { repo, install, check: async () => {}, restartDaemon: () => undefined }); };
await version(0);
const loader = new DefaultResourceLoader({ cwd: home, agentDir: home, settingsManager: SettingsManager.inMemory(), noExtensions: true, additionalExtensionPaths: [join(home, "live/plugins/subagents/index.ts")] });
const heap = async () => { await loader.reload(); const { errors, extensions } = loader.getExtensions(); if (errors.length || extensions.length !== 1) throw new Error(JSON.stringify(errors)); for (let i = 0; i < 4; i++) { gc(); await new Promise(r => setTimeout(r, 20)); } return process.memoryUsage().heapUsed / 1e6; };
const log = console.log; console.log = () => {}; const all = [await heap()];
for (let n = 1; n <= ${RELOADS}; n++) { await version(n); all.push(await heap()); }
log(JSON.stringify(all.map(Math.round))); process.exit(0);
`;

test(`${RELOADS} new versions loaded in one process leave less than ${BOUND_MB} MB behind`, t => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "deps-heap-"))), repo = join(base, "repo"), home = join(base, "pix");
	mkdirSync(repo); mkdirSync(home); execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
	for (const f of ["plugins", "package.json", "package-lock.json"]) cpSync(join(root, f), join(repo, f), { recursive: true, mode: constants.COPYFILE_FICLONE });
	const r = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", child, repo, home, root], { cwd: root, encoding: "utf8", timeout: 120_000 });
	assert.equal(r.status, 0, r.stderr);
	const mb = JSON.parse(r.stdout.trim().split("\n").at(-1)); t.diagnostic(`heap MB after each load: ${mb.join(" ")}`);
	assert.ok(mb.at(-1) - mb[0] < BOUND_MB, `heap MB after each load: ${mb.join(" ")}`);
});
